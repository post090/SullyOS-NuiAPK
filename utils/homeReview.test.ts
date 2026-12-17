import { describe, expect, it } from 'vitest';
import type { CharacterProfile, CharHomeProfile, Message } from '../types';
import { DB } from './db';
import { homeReviewForMessage, readHomeReviews } from './homeReview';
import { buildHomeIntuition, homeEventTime, homeToday } from './homeDaily';
import { applyHomeLifeEvent, dismissHomeReview, linkHomeTurn, recordHomeLifeEvent } from './homeOps';
import { normalizeHomeExpiryDate } from './assetGen';
import { replaceVoyageRegistrations } from './voyage/lifeClock';

const at = Date.parse('2026-12-15T16:30:00Z');
const profile: CharHomeProfile = {
    charId:'review-home',generatedAt:at-86400000,rooms:[],
    supplies:[{id:'paper',name:'纸巾',level:'ok'},{id:'milk',name:'牛奶',level:'low'}],
};
const note: Message = {id:17,charId:profile.charId,role:'assistant',type:'text',timestamp:at,content:'我刚把家里的纸巾用完了。'};
describe('只从自己说过、尚未入账的事实提议补记',()=>{
    it.each(['你的纸巾用完了','我没有用完纸巾','纸巾快用完了','如果纸巾用完了','纸巾用完了吗','我想买纸巾','咖啡喝完了','纸巾今天用完了？','纸巾还够%%BILINGUAL%%纸巾用完了'])('%s',content=>{
        expect(homeReviewForMessage(profile,{...note,content})).toEqual([]);
    });
    it('不读他人、系统、线下、撤回、截断的消息和旅行中的购物',()=>{
        for (const fields of [{charId:'other'},{role:'user' as const},{role:'system' as const},{groupId:'g'},
            {metadata:{source:'home'}},{metadata:{source:'call'}},{metadata:{recalled:true}},{metadata:{outputLimitTruncated:true}}]){
            expect(homeReviewForMessage(profile,{...note,...fields})).toEqual([]);
        }
        try {
            replaceVoyageRegistrations([{charId:profile.charId,journey:{registeredAt:at-500,status:'traveling'},
                approvedPlan:{travelDates:{timeZone:'Asia/Shanghai',startDate:'2026-12-16',endDate:'2026-12-17'}}} as any]);
            expect(homeReviewForMessage(profile,note)).toEqual([]);
        } finally { replaceVoyageRegistrations([]); }
    });
    it('提议不扣库存，同一条消息只核对一次，忽略不会变成生活记录',async()=>{
        await DB.saveHomeProfile(profile);
        const {id: _id, ...input} = note;
        const id = await DB.saveMessage(input);
        const [proposal] = await readHomeReviews(profile);
        expect(proposal).toMatchObject({messageId:id,name:'纸巾',action:'consume'});
        expect(profile.supplies[0].level).toBe('ok');
        await dismissHomeReview(profile.charId,proposal.id);
        const next = (await DB.getHomeProfile(profile.charId))!;
        expect(await readHomeReviews(next)).toEqual([]);
        expect(next.recentEvents).toBeUndefined();
        expect(next.supplies).toEqual(profile.supplies);
    });
    it('只留最近六十条中的候选，不把同一物品旧消息反复展示', async () => {
        const home = {...profile,charId:'bounded'};
        const add = (content:string)=>DB.saveMessage({charId:home.charId,role:'assistant',type:'text',timestamp:at,content});
        await add('牛奶喝完了');
        for (let i=0;i<58;i++) await add('普通对话');
        await add('纸巾用完了');
        const messageId = await add('纸巾补好了');
        const results = await readHomeReviews(home);
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({messageId, name:'纸巾', action:'restock'});
    });
    it('按物品关联同一轮里的原话，后续重放不改关联，不复制正文',async()=>{
        const charId='link-home';
        await DB.saveHomeProfile({...profile,charId});
        await recordHomeLifeEvent(charId,{type:'restock',name:'纸巾'},{source:'chat',now:at,eventId:'tag'});
        const turn={at,events:[{id:'tag',name:'纸巾'}]};
        await linkHomeTurn(charId,turn,[{id:15,content:'今天下雨了'},{id:16,content:'我把纸巾补好了。'}]);
        await linkHomeTurn(charId,turn,[{id:25,content:'第二次回放'}]);
        const saved=(await DB.getHomeProfile(charId))!;
        expect(saved.recentEvents?.[0].messageId).toBe(16);
        expect(JSON.stringify(saved)).not.toContain('今天下雨');
        expect(homeReviewForMessage(saved,{...note,charId,id:16,timestamp:at+3000,content:'纸巾补好了'})).toEqual([]);
    });
});
describe('住所按常住地结算',()=>{
    const zone = 'Asia/Tokyo';
    const char = {id:profile.charId,customTimezoneEnabled:true,customTimezone:zone} as CharacterProfile;
    it('补货从实际发生日估算，不覆盖后来核对，拒绝未来和不存在的日期',()=>{
        expect(homeEventTime('2026-12-16',zone,at)).toBe(at);
        expect(()=>homeEventTime('2026-12-17',zone,at)).toThrow();
        expect(()=>homeEventTime('2026-02-29',zone,at)).toThrow();
        const restocked = applyHomeLifeEvent(profile,{type:'restock',name:'纸巾'},{
            source:'manual', now:homeEventTime('2026-12-10',zone,at),occurredOn:'2026-12-10',zone,
        }).profile;
        expect(homeToday(restocked,char,at).estimates.get('paper')?.days).toBe(6);
        expect(applyHomeLifeEvent(restocked,{type:'consume',name:'纸巾'},{
            source:'manual',now:homeEventTime('2026-12-09',zone,at),occurredOn:'2026-12-09',zone,
        }).changed).toBe(false);
    });
    it('页面和聊天里的今天、到期与过期一致，关闭时间感知不发送时效',()=>{
        expect(normalizeHomeExpiryDate('2026-12-15',at,zone)).toBeNull();
        expect(normalizeHomeExpiryDate('2026-12-15',at,'America/New_York')).toBe('2026-12-15');
        const next = applyHomeLifeEvent(profile,{type:'buy',name:'酸奶',expiryDate:'2026-12-16'},{source:'manual',now:at,zone}).profile;
        expect(buildHomeIntuition(next, homeToday(next,char,at))).toContain('酸奶今天到期');
        expect(buildHomeIntuition(next, homeToday(next,char,at+86400000))).toContain('酸奶好像已经过期了');
        expect(buildHomeIntuition(next)).not.toMatch(/过期|到期/);
    });
});
