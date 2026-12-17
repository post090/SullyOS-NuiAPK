import { expect, it } from 'vitest';
import { buildHomeIntuition, homeInventoryPage, homeToday, preserveHomeRecords } from './homeDaily';
import { DB } from './db';
import { applyHomeLifeEvent, recordHomeLifeEvent, replaceHome, restoreRemovedItem } from './homeOps';
import { replaceVoyageRegistrations } from './voyage/lifeClock';
import { classifyLLMOutput } from '../worker/amsg/src/classifier';
import type { CharHomeProfile, CharacterProfile } from '../types';

const now = Date.parse('2026-12-01T10:00:00+08:00');
const later = Date.parse('2026-12-13T23:00:00+08:00');
const char = {id:'a',customTimezoneEnabled:true,customTimezone:'Asia/Shanghai'} as CharacterProfile;
const home: CharHomeProfile = {charId:'a',generatedAt:now,rooms:[],supplies:[{id:'paper',name:'抽纸',level:'ok'}]};
it('相关名称与稀缺补给优先，按页查完所有物品，摘要不外带备注或整表',()=>{
    const items = Array.from({length:50},(_,i)=>({name:'物品'+i+'号',id:String(i),note:'本机备注'}));
    const inventory = {...home, rooms:[{id:'k',name:'厨房',items}],supplies:[{...home.supplies[0],level:'low' as const}]};
    const summary = buildHomeIntuition(inventory);
    expect(summary).toContain('抽纸快没了');
    expect(summary).not.toContain('物品49号');
    const focused = buildHomeIntuition(inventory,undefined,'物品49号还在吗');
    expect(focused).toContain('物品49号（厨房）');
    expect(focused).not.toMatch(/本机备注|物品0号/);
    const all = Array.from({length:5},(_,page)=>homeInventoryPage(inventory,undefined,'厨房',page).items).flat();
    expect(all.map(item=>item.id)).toEqual(items.map(item=>item.id));
});
it('旧档不倒扣，明确补货后按常住地日历估算，在家12天预计偏少，旅行五天只计七天', () => {
    expect(homeToday(home,char,later).estimates.size).toBe(0);
    const next = applyHomeLifeEvent(home,{type:'restock',name:'抽纸'},{source:'manual',now}).profile;
    const state = homeToday(next,char,later);
    expect(state.estimates.get('paper')).toEqual({days:12,low:true});
    expect(state.daysUntil('2026-12-13')).toBe(0);
    expect(homeToday(next,{...char,timeAwarenessEnabled:false},later).estimates.size).toBe(0);
    expect(next.supplies[0].level).toBe('plenty');
    const trip = {charId:'a',approvedPlan:{travelDates:{timeZone:'Asia/Shanghai',startDate:'2026-12-03',endDate:'2026-12-07'}}};
    try {
        replaceVoyageRegistrations([trip as any]);
        expect(homeToday(next,char,later).estimates.get('paper')?.days).toBe(12);
        replaceVoyageRegistrations([{...trip,journey:{registeredAt:now,status:'completed',completedAt:later}} as any]);
        expect(homeToday(next,char,later).estimates.get('paper')).toEqual({days:7,low:false});
    } finally { replaceVoyageRegistrations([]); }
});
it('同名物品需选定，明确用完直接清零，旧事件重放不重复处理', () => {
    const rooms = ['甲','乙'].map(id => ({id,name:id,items:[{id,name:'果汁',kind:'consumable' as const}]}));
    const input = {type:'consume' as const, name:'果汁'};
    expect(applyHomeLifeEvent({...home,rooms},input,{source:'chat'}).changed).toBe(false);
    const selected = applyHomeLifeEvent({...home,rooms},input,{source:'manual',targetId:'乙'}).profile;
    expect(selected.rooms.map(r=>r.items.length)).toEqual([1,0]);
    let next = applyHomeLifeEvent(home,{type:'consume',name:'抽纸'},{source:'chat',eventId:'first'}).profile;
    expect(next.supplies[0].level).toBe('out');
    for (let i=0;i<24;i++) next=applyHomeLifeEvent(next,{type:'restock',name:'抽纸'},{source:'chat',eventId:String(i)}).profile;
    expect(applyHomeLifeEvent(next,{type:'consume',name:'抽纸'},{source:'chat',eventId:'first'}).changed).toBe(false);
});
it('重置保留纪念品，后台只含动作时也保留', () => {
    const next = applyHomeLifeEvent(home,{type:'buy',name:'挂件'},{source:'voyage',eventId:'voyage/one'}).profile;
    expect(preserveHomeRecords(home,next).rooms[0].items[0].id).toBe('voyage/one');
    const result = classifyLLMOutput('[[ACTION:HOME:CONSUME|抽纸]]');
    expect('directives' in result && result.directives).toContainEqual({type:'home_event',action:'CONSUME',fields:'抽纸'});
});

it('重置时新到的纪念品会阻止旧快照覆盖，重新读取后重置仍保留',async () => {
    const start = {...home,charId:'reroll'};
    await DB.saveHomeProfile(start);
    await recordHomeLifeEvent(start.charId,{type:'buy',name:'冰箱贴'},{source:'voyage',eventId:'voyage/gift',now:later});
    const fresh = {...start,generatedAt:later+1};
    await expect(replaceHome(start,fresh)).rejects.toThrow('重新读取');
    const latest = await DB.getHomeProfile(start.charId);
    await replaceHome(latest!,fresh);
    const restored = await DB.getHomeProfile(start.charId);
    expect(restored?.rooms.flatMap(r => r.items).map(i => i.id)).toEqual(['voyage/gift']);
    expect(restored?.generatedAt).toBe(later+1);
});

it('手动添置、核对和补货跨重置保留，同名生成项让位，撤销只恢复一次',async () => {
    const charId='home-reset';
    await DB.saveHomeProfile({...home,charId});
    await recordHomeLifeEvent(charId,{type:'buy',name:'灯',roomName:'卧室'},{source:'manual',now});
    await recordHomeLifeEvent(charId,{type:'restock',name:'抽纸'},{source:'manual',level:'low',cycleDays:7,now});
    const saved = (await DB.getHomeProfile(charId))!;
    await replaceHome(saved,{...home,charId,generatedAt:later,rooms:[{id:'new',name:'卧室',items:[{id:'fake',name:'灯'}]}]});
    const fresh = (await DB.getHomeProfile(charId))!;
    expect(fresh.supplies).toEqual(saved.supplies);
    expect(fresh.rooms[0].items).toEqual(saved.rooms[0].items);
    expect(fresh.recentEvents).toEqual(saved.recentEvents);
    const removed = await recordHomeLifeEvent(charId,{type:'discard',name:'灯'},{source:'manual',now:later+1,eventId:'remove'});
    expect(removed!.profile.rooms[0].items).toHaveLength(0);
    const late = await recordHomeLifeEvent(charId,{type:'buy',name:'灯',roomName:'卧室'},{source:'chat',now:later});
    expect(late!.changed).toBe(false);
    await restoreRemovedItem(charId,'remove');
    expect((await DB.getHomeProfile(charId))?.recordedIds).toEqual(expect.arrayContaining(['remove','restore/remove']));
    await expect(restoreRemovedItem(charId,'remove')).rejects.toThrow();
    expect((await DB.getHomeProfile(charId))!.rooms[0].items.map(i=>i.id)).toEqual([saved.rooms[0].items[0].id]);
});
