import { describe, expect, it, vi } from 'vitest';
import type { CharacterProfile, CharHomeProfile, Message } from '../types';
import { DB } from './db';
import { homeReviewForMessage, readHomeReviews } from './homeReview';
import { buildHomeIntuition, homeEventTime, homeToday } from './homeDaily';
import { allowHomeSupplies, applyHomeLifeEvent, dismissHomeReview, linkHomeTurn, recordHomeLifeEvent, restoreRemovedItem, settleHomeSupplies } from './homeOps';
import { normalizeHomeExpiryDate } from './assetGen';
import { replaceVoyageRegistrations } from './voyage/lifeClock';

const at = Date.parse('2026-12-15T16:30:00Z');
const profile: CharHomeProfile = {
    charId:'review-home',generatedAt:at-86400000,rooms:[],
    supplies:[{id:'paper',name:'纸巾',level:'ok'},{id:'milk',name:'牛奶',level:'low'}],
};
const note: Message = {id:17,charId:profile.charId,role:'assistant',type:'text',timestamp:at,content:'我刚把家里的纸巾用完了。'};
describe('私聊补记按原话核对',()=>{
    it('只结算授权后 TA 明确说过的补给变化，重放、撤销和后来手改相互独立',async()=>{
        const charId='allowed-home';
        await DB.saveHomeProfile({...profile,charId});
        const save=(content:string,timestamp:number,role:'user'|'assistant'='assistant') =>
            DB.saveMessage({charId,content,timestamp,type:'text',role});
        const before=await save(note.content,at);
        expect((await settleHomeSupplies(charId,before))?.changed).toBe(false);
        await allowHomeSupplies(charId,true);
        expect((await settleHomeSupplies(charId,before))?.changed).toBe(false);
        const now=Date.now()+1;
        const own=await save(note.content,now,'user');
        expect((await settleHomeSupplies(charId,own))?.changed).toBe(false);
        for (const words of ['纸巾用完了吗？','我还没用完纸巾','她说纸巾用完了','我想买了纸巾','明天纸巾用完了再说','纸巾用完了，啊不对']) {
            expect((await settleHomeSupplies(charId,await save(words,now)))?.changed,words).toBe(false);
        }
        const id=await save(note.content,now);
        const results=await Promise.all([settleHomeSupplies(charId,id),settleHomeSupplies(charId,id)]);
        expect(results.filter(r=>r?.changed)).toHaveLength(1);
        const saved=await DB.getHomeProfile(charId);
        expect(saved!.supplies[0].level).toBe('out');
        expect(saved!.recentEvents).toMatchObject([{speaker:'assistant',messageId:id}]);
        const eventId=saved!.recentEvents![0].id;
        const undo=await restoreRemovedItem(charId,eventId);
        expect(undo!.profile.supplies[0].level).toBe('ok');
        expect((await settleHomeSupplies(charId,id))!.changed).toBe(false);
        await expect(restoreRemovedItem(charId,eventId)).rejects.toThrow('已经变化');
        const refill=await settleHomeSupplies(charId,await save('我把家里的牛奶补好了！',now+1000));
        expect(refill?.profile.supplies[1].level).toBe('plenty');
        await recordHomeLifeEvent(charId,{type:'consume',name:'牛奶'},{source:'manual',now:now+2000});
        await expect(restoreRemovedItem(charId,refill!.profile.recentEvents![0].id)).rejects.toThrow('已有新变化');
        await allowHomeSupplies(charId,false);
        expect((await settleHomeSupplies(charId,await save('牛奶补好了',now+3000)))!.changed).toBe(false);
    });

    it('同名、房间内的实物、其他角色与撤回不自动结算',async()=>{
        const charId='same-home';
        await DB.saveHomeProfile({...profile,charId,autoSupplySince:at-1,
            rooms:[{id:'k',name:'厨房',items:[{id:'one',name:'纸巾',kind:'consumable'},{id:'two',name:'红茶',kind:'consumable'}]}]});
        for (const fields of [{content:'纸巾用完了'},{content:'红茶喝完了'},{charId:'other'},{metadata:{recalled:true}},
            {metadata:{outputLimitTruncated:true}},{metadata:{source:'home' as const}}]) {
            const mid=await DB.saveMessage({charId,content:'牛奶喝完了',timestamp:at,role:'assistant',type:'text',...fields});
            expect((await settleHomeSupplies(charId,mid))!.changed).toBe(false);
        }
        expect((await DB.getHomeProfile(charId))!.recentEvents).toBeUndefined();
    });
    it.each(['我想买纸巾','咖啡喝完了','纸巾还够%%BILINGUAL%%纸巾用完了','装修把纸巾移到客厅'])('%s',content=>{
        expect(homeReviewForMessage(profile,{...note,content})).toEqual([]);
    });
    it.each(['你的纸巾用完了','我没有用完纸巾','纸巾快用完了','如果纸巾用完了','纸巾用完了吗','纸巾今天用完了？','他说“纸巾用完了”'])('存疑只列候选 %s',content=>{
        expect(homeReviewForMessage(profile,{...note,content})).toMatchObject([{uncertain:true,speaker:'assistant',name:'纸巾'}]);
    });
    it('保留说话人、长句、多种动作和未指定的对象',()=>{
        const rows = homeReviewForMessage(profile,{...note,role:'user',content:'今天'.repeat(200)+'纸巾用完了，牛奶补好了。'});
        expect(rows).toMatchObject([{speaker:'user',name:'纸巾',action:'consume'},{speaker:'user',name:'牛奶',action:'restock'}]);
        expect(homeReviewForMessage(profile,{...note,content:'我把它用完了'})).toMatchObject([{name:'',uncertain:true}]);
        expect(homeReviewForMessage(profile,{...note,content:'牛奶和纸巾都用完了'}).map(row=>row.name).sort()).toEqual(['牛奶','纸巾']);
        expect(homeReviewForMessage(profile,{...note,replyTo:{id:7,name:'某人',content:'牛奶喝完了'}})).toMatchObject([{uncertain:true,name:'纸巾'}]);
    });
    it('不读他人、系统、线下、撤回、截断的消息和旅行中的购物',()=>{
        for (const fields of [{charId:'other'},{role:'system' as const},{groupId:'g'},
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
    it('跨批次不漏旧消息，按主键增量，重读待办，历史回看能找回后编辑的旧消息', async () => {
        const home = {...profile,charId:'bounded'};
        await DB.saveHomeProfile(home);
        const add = (content:string)=>DB.saveMessage({charId:home.charId,role:'assistant',type:'text',timestamp:at,content});
        const milk = await add('牛奶喝完了');
        const edited = await add('普通对话');
        for (let i=0;i<128;i++) await add('普通对话');
        const paper = await add('纸巾用完了');
        const messageId = await add('纸巾补好了');
        const results = await readHomeReviews(home);
        expect(results.map(r=>r.messageId)).toEqual([messageId,paper,milk]);
        expect(await DB.getHomeProfile(home.charId)).toMatchObject({reviewProgress:{through:messageId,pending:[milk,paper,messageId]}});
        await DB.updateMessage(edited,'牛奶补好了');
        await DB.deleteMessage(paper);
        const latest = await add('牛奶补好了');
        expect((await readHomeReviews(home)).map(r=>r.messageId)).toEqual([latest,messageId,milk]);
        expect((await readHomeReviews(home,true)).map(r=>r.messageId)).toEqual([latest,messageId,edited,milk]);
    });
    it('扫描期间补入低编号消息，较早的扫描不能把它从下一轮核对里抹掉',async()=>{
        const home={...profile,charId:'late-review'};
        const add=(content:string)=>DB.saveMessage({charId:home.charId,role:'assistant',type:'text',timestamp:at,content});
        const delayed=await add('牛奶喝完了');
        const through=await add('普通对话');
        await DB.saveHomeProfile({...home,reviewProgress:{through,pending:[]}});
        const newest=await add('纸巾用完了');
        const get=DB.getHomeProfile.bind(DB);
        const read=vi.spyOn(DB,'getHomeProfile').mockImplementationOnce(async id=>{
            const before=await get(id);
            await DB.saveHomeProfile({...home,reviewProgress:{through,pending:[delayed]}});
            return before;
        });
        try {
            await readHomeReviews(home);
            expect((await readHomeReviews(home)).map(item=>item.messageId)).toEqual([newest,delayed]);
        } finally { read.mockRestore(); }
    });

    it('重名由使用者选择，撤回或已处理的提议不能扣库存', async()=>{
        const home = {...profile,charId:'review-target',rooms:[{id:'k',name:'厨房',items:[{id:'box',name:'纸巾',kind:'consumable' as const}]}]};
        await DB.saveHomeProfile(home);
        const messageId = await DB.saveMessage({charId:home.charId,role:'user',type:'text',timestamp:at,content:'纸巾用完了'});
        const [review] = await readHomeReviews(home);
        expect(review).toMatchObject({speaker:'user',uncertain:true});
        const input = {type:'consume' as const,name:'纸巾'};
        const options = {source:'manual' as const,review,eventId:review.id,messageId,now:at};
        expect((await recordHomeLifeEvent(home.charId,input,options))?.changed).toBe(false);
        const confirm = () => recordHomeLifeEvent(home.charId,input,{...options,targetId:'paper'});
        const saved = (await confirm())!.profile;
        expect(saved.recentEvents?.[0]).toMatchObject({speaker:'user',messageId});
        expect(saved.supplies[0].level).toBe('out');
        expect(saved.rooms[0].items).toHaveLength(1);
        await expect(confirm()).rejects.toThrow('重新读取');
        expect(await readHomeReviews(home,true)).toEqual([]);
        await DB.deleteMessage(messageId);
        await expect(confirm()).rejects.toThrow('重新读取');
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
        expect(saved.recordedIds).toContain('review/16/linked/纸巾');
        expect(saved.recordedIds).not.toContain('review/25/linked/纸巾');
        expect(JSON.stringify(saved)).not.toContain('今天下雨');
        expect(homeReviewForMessage(saved,{...note,charId,id:16,timestamp:at+3000,content:'纸巾补好了'})).toEqual([]);
    });
    it('同轮事件即使已滚出最近更新也会关联原话',async()=>{
        const charId = 'old-turn';
        await DB.saveHomeProfile({...profile,charId,recordedIds:['first'],recentEvents:[]});
        await linkHomeTurn(charId,{at,events:[{id:'first',name:'纸巾'}]},[{id:42,content:'纸巾用完了'}]);
        const saved = (await DB.getHomeProfile(charId))!;
        expect(homeReviewForMessage(saved,{...note,charId,id:42})).toEqual([]);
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
