import { afterEach, describe, expect, it, vi } from 'vitest';
import { amsgHooks, amsgStaleSkip, amsgFireSettled } from './index';
import { resolveSullyCloudOwnership } from './cloudDataOwnership';
import { amsgStateNamespace, packStateValue } from '../../../utils/amsgFirePack';
import { readCloudJourney } from './voyageFire';
import {
    parseVoyageExperience, voyageRunNamespace, voyageStopAt, voyageReturnAt, voyageTaskUuid,
    type VoyageExecutionJob,
} from '../../../utils/voyage/execution';

const stop = {day:1,startLocal:'09:30',durationMinutes:90,flexibleMinutes:30,place:'旧码头',scene:'石阶旁，一艘木船刚刚靠岸。',
    route:'沿步道走十分钟',cost:'饮料另付',weatherPlan:'雨天可在廊下避雨',placeNotes:'石阶通向旧渡口。',
    choices:['看船','去廊下休息'],sourceNumbers:[1],offers:[{label:'渡口版画',currency:'CNY',amount:12,kind:'souvenir' as const}]};
const job:VoyageExecutionJob={v:1,jobId:'c'.repeat(64),planDigest:'a'.repeat(64),letterId:'letter',charId:'traveller',
    destination:'湖城',timeZone:'Asia/Shanghai',startDate:'2026-12-01',endDate:'2026-12-01',identityContext:'我是喜欢水声的人。',
    stops:[stop,{...stop,startLocal:'11:00',place:'午后展厅',scene:'一盏玻璃灯映着红墙。'}]};
async function rig() {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(voyageStopAt(job,0));
    const table=new Map<string,Map<string,string>>();
    const ns=voyageRunNamespace(job.charId,job.jobId);
    table.set(ns,new Map([['plan',await packStateValue(JSON.stringify(job))]]));
    const readState=vi.fn(async(namespace:string, options?:{key:string})=>Array.from(table.get(namespace)??[])
        .filter(([key])=>!options || key===options.key).map(([key,value])=>({key,value})));
    const writeState=vi.fn(async(namespace:string,entries:Array<{key:string;value:string|null}>)=>{
        const rows=table.get(namespace)??new Map<string,string>();
        for (const entry of entries) { if (entry.value===null) rows.delete(entry.key); else rows.set(entry.key,entry.value); }
        table.set(namespace,rows);
        return {upserted:entries.length,skipped:0,deleted:0};
    });
    const scheduleTask=vi.fn(async()=>({created:true as const,uuid:'mock',id:1,nextSendAt:'mock'}));
    const emitResult=vi.fn(async(payload:Record<string,unknown>)=>({messageId:String(payload.messageId),pushed:!!payload.notification}));
    const taskMeta=(i:number)=>({charId:job.charId,amsgKind:'voyage-stop',amsgJobId:job.jobId,voyageStopIndex:i});
    const ctx={userId:'owner',now:new Date(voyageStopAt(job,0)),task:{uuid:voyageTaskUuid(job.jobId,0),metadata:taskMeta(0)},scratch:{},
        readState,writeState,scheduleTask,emitResult};
    const start=(i=0,at=voyageStopAt(job,i))=>{
        ctx.task={metadata:taskMeta(i),uuid:voyageTaskUuid(job.jobId,i)};ctx.now=new Date(at);ctx.scratch={};
        return amsgHooks.onBeforeFire(ctx);
    };
    const reply=(value:unknown)=>amsgHooks.onLLMOutput({...ctx,sessionId:'session',llmResponse:{},llmOutputText:JSON.stringify(value),
        contactName:'旅人',metadata:ctx.task.metadata,taskId:1,taskUuid:ctx.task.uuid,occurrenceMs:ctx.now.getTime()});
    return {rows:table.get(ns)!,table,ctx,start,reply,taskMeta,emitResult,scheduleTask};
}

describe('后台旅行',()=>{
    afterEach(()=>vi.useRealTimers());
    it('真实模型失败可独立记账；纯调度跳过不产生调用，补投同次失败保持同一编号',async()=>{
        const r=await rig();
        await r.start();
        const settled={...r.ctx,task:{retry_count:1},status:'failed',willRetry:true,error:{llmStatus:429,privateError:'secret detail'}};
        await amsgFireSettled({...settled,llmCalls:0});
        expect(r.emitResult).not.toHaveBeenCalled();
        await amsgFireSettled({...settled,llmCalls:1});
        await amsgFireSettled({...settled,llmCalls:1});
        const [first,second]=r.emitResult.mock.calls.map(([row])=>row);
        expect(second.messageId).toBe(first.messageId);
        expect(first).toMatchObject({resultKind:'voyage-api-call',experienceId:job.jobId+':0',notification:{show:false},
            apiAttempt:{call:{index:1,ok:false,status:429}}});
        expect(JSON.stringify(first)).not.toContain('secret detail');
        expect(r.rows.has('experience:0')).toBe(false);
        expect([...r.rows.keys()].filter(k=>k.startsWith('api:'))).toHaveLength(1);
        await r.start();
        await r.reply({action:'visit',reply:'在木船边等了一会。'});
        const receipt=parseVoyageExperience(r.rows.get('experience:0'));
        expect(receipt?.apiAttempt?.call.ok).toBe(true);
        expect(receipt?.apiAttempt?.key).not.toBe((first.apiAttempt as {key:string}).key);
        const before=r.emitResult.mock.calls.length;
        await amsgFireSettled({...r.ctx,task:{retry_count:2},llmCalls:1,status:'skipped'});
        expect(r.emitResult).toHaveBeenCalledTimes(before);
    });
    it('离线寄补查心愿时按已购商品的审批汇价计算可用旅费',async()=>{
        const r = await rig();
        const abroad = {...stop.offers[0],currency:'JPY',amount:300};
        const stops = job.stops.map(s=>({...s,offers:[abroad]}));
        r.rows.set('plan',await packStateValue(JSON.stringify({...job,stops,funding:{mode:'self',currency:'CNY',budget:50,offerPrices:[[12],[12]]},
            changeDesk:{origin:'https://example.account.workers.dev',pass:'test.signature'}})));
        const post=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({requestId:'d'.repeat(64)})));
        try {
            await r.start(); await r.reply({action:'visit',reply:'买了版画。',purchaseIndex:0});
            await r.start(1); await r.reply({action:'visit',reply:'收好第二幅。',purchaseIndex:0,changeRequest:'想去图书馆。'});
            const call=post.mock.calls.find(([url])=>String(url).endsWith('/travel-wish'));
            expect(JSON.parse(String(call?.[1]?.body))).toEqual({planDigest:job.planDigest,stopIndex:1,wish:'想去图书馆。',funding:{budget:26,currency:'CNY'}});
        } finally { post.mockRestore(); }
    });
    it('只到点揭示本站；私下回复持久化，主动明信片单独投递且重试不重复',async()=>{
        const r=await rig();
        const before=await r.start();
        expect(JSON.stringify(before)).toContain(stop.scene);
        expect(JSON.stringify(before)).not.toContain(job.stops[1].scene);
        expect(r.scheduleTask).toHaveBeenCalledTimes(1);
        await r.reply({action:'stay',reply:'我想再听一会儿水声。',extraMinutes:99,purchaseIndex:0,
            purchase:{amount:800},collectedPhotoIndexes:[0],share:{kind:'postcard',caption:'把码头的风寄给你。'}});
        const exp=parseVoyageExperience(r.rows.get('experience:0'));
        expect(exp).toMatchObject({reply:'我想再听一会儿水声。',action:'stay',extraMinutes:30,purchase:stop.offers[0],collectedPhotoIndexes:[]});
        expect(r.emitResult).toHaveBeenCalledTimes(2);
        const [privateReceipt,publicNotice]=r.emitResult.mock.calls.map(([p])=>p);
        expect(privateReceipt.notification).toEqual({show:false});
        expect(publicNotice).toMatchObject({resultKind:'voyage-share-ready',notification:{title:'旅途来信',body:'把码头的风寄给你。'}});
        expect(publicNotice).not.toHaveProperty('reply');
        expect(await r.start()).toMatchObject({skip:true});
        expect(r.emitResult).toHaveBeenCalledTimes(2);
        expect(readCloudJourney(r.table.get(amsgStateNamespace(job.charId))?.get('voyage:active'),exp!.timestamp)?.text).toContain('旧码头');
    });
    it('写出回信后断网，重试补投同一份结果；无图不冒充照片，无明确报价不成交',async()=>{
        const r=await rig();
        await r.start();
        r.emitResult.mockRejectedValueOnce(new Error('outbox offline'));
        await expect(r.reply({action:'visit',reply:'今天的水面很安静。',share:{kind:'photo',photoIndex:9,caption:'不存在'},
            purchase:{kind:'souvenir',label:'礼服',currency:'JPY',amount:9999}})).rejects.toThrow('outbox offline');
        const exp=parseVoyageExperience(r.rows.get('experience:0'));
        expect(exp?.share).toBeUndefined();
        expect(exp?.purchase).toBeUndefined();
        expect(await r.start()).toMatchObject({skip:true});
        expect(r.emitResult.mock.calls[1][0]).toMatchObject({reply:exp?.reply,messageId:'voyage-'+exp?.experienceId});
    });
    it('临时取消或换角色后不写体验，不发明信片',async()=>{
        const r=await rig(); await r.start();
        r.rows.set('cancelled',job.planDigest);
        await r.reply({action:'visit',reply:'现在到了。',share:{kind:'postcard',caption:'嗨！'}});
        expect(r.emitResult).not.toHaveBeenCalled();
        expect(r.rows.has('experience:0')).toBe(false);
        expect(await amsgHooks.onBeforeFire({...r.ctx,task:{metadata:{...r.taskMeta(0),charId:'other'}}})).toMatchObject({skip:true});
    });
    it('开启看图后只传审核过的本站参考照一次，文字后备保留图注。实时同行名册覆盖初稿',async()=>{
        const r=await rig(),picture={imageUrl:'https://images.example.org/dock.jpg',sourceUrl:'https://images.example.org/dock',
            caption:'码头的两级石阶',credit:'本地档案馆',license:'CC BY 4.0',licenseUrl:'https://creativecommons.org/licenses/by/4.0/'};
        r.rows.set('plan',JSON.stringify({...job,useVision:true,companions:'旧名单',funding:{mode:'self',budget:100,currency:'CNY'},
            changeDesk:{origin:'https://voyage.example.workers.dev',pass:'header.signature'},
            stops:[{...stop,visuals:{photos:[picture]}},job.stops[1]]}));
        r.rows.set('companions',JSON.stringify({planDigest:job.planDigest,names:['同行者甲']}));
        const first=JSON.stringify(await r.start());
        expect(first).toContain('image_url');
        expect(first).toContain(picture.imageUrl);
        expect(first).toContain('同行者甲');
        expect(first).not.toContain('旧名单');
        expect(first).toContain('已预留');
        expect(first).not.toContain('header.signature');
        const second=JSON.stringify(await r.start());
        expect(second).toContain(picture.caption);
        expect(second).not.toContain(picture.imageUrl);
        await r.reply({action:'visit',reply:'我在岸边站了一会。',collectedPhotoIndexes:[0,9],share:{kind:'photo',caption:'寄你水边的这张。',photoIndex:0}});
        expect(parseVoyageExperience(r.rows.get('experience:0'))).toMatchObject({collectedPhotoIndexes:[0],
            share:{kind:'photo',photoIndex:0,caption:'寄你水边的这张。'}});
    });
    it('推迟后的任务改约真实时间，主动跳过不会编造回复',async()=>{
        const r=await rig(),newDue=voyageStopAt(job,0)+30*60000;
        r.rows.set('adjust:0',JSON.stringify({planDigest:job.planDigest,scheduledAt:newDue}));
        expect(await r.start()).toMatchObject({skip:true});
        expect(r.scheduleTask).toHaveBeenCalledWith(expect.objectContaining({firstSendTime:new Date(newDue).toISOString(),
            metadata:expect.objectContaining({voyageStopIndex:0})}));
        r.rows.set('adjust:0',JSON.stringify({planDigest:job.planDigest,skip:true}));
        expect(await r.start(0,newDue)).toMatchObject({skip:true});
        expect(parseVoyageExperience(r.rows.get('experience:0'))).toMatchObject({action:'skip',reply:'',origin:'schedule'});
    });
    it('模型终态失败只记未经历，重试途中保留回复机会',async()=>{
        const r=await rig();
        await r.start();
        const settled={...r.ctx,task:{retry_count:2},status:'failed'};
        await amsgFireSettled({...settled,willRetry:true});
        expect(r.rows.has('experience:0')).toBe(false);
        await amsgFireSettled({...settled,willRetry:false});
        expect(parseVoyageExperience(r.rows.get('experience:0'))).toMatchObject({reason:'model-unavailable',action:'skip',origin:'schedule',reply:''});
        expect(r.emitResult.mock.calls.map(([p])=>p.notification)).toEqual([{show:false}]);
        expect(r.scheduleTask).toHaveBeenCalledWith(expect.objectContaining({metadata:expect.objectContaining({voyageStopIndex:1})}));
    });
    it('过期站点和无人体验的归程只记客观状态，归程回忆只看实际记录',async()=>{
        const r=await rig(); await r.start();
        await r.reply({action:'visit',reply:'我听见木船靠岸了。'});
        const stale=(i:number)=>amsgStaleSkip(null,{...r.ctx,action:'expired',reason:'stale',occurrenceMs:0,
            skippedCount:1,nextSendAt:null,metadata:r.taskMeta(i)});
        await stale(1);
        const ret=await r.start(2);
        expect(JSON.stringify(ret)).toContain('我听见木船靠岸了。');
        expect(JSON.stringify(ret)).not.toContain(job.stops[1].scene);
        await r.reply({action:'return',reply:'回来以后，我还记得那艘小船。'});
        await stale(2);
        expect(parseVoyageExperience(r.rows.get('experience:2'))?.reply).toBe('回来以后，我还记得那艘小船。');
        const empty=await rig();
        expect(await empty.start(2)).toMatchObject({skip:true});
        expect(parseVoyageExperience(empty.rows.get('experience:2'))).toMatchObject({action:'return',origin:'schedule',reply:''});
    });
    it('身份归属可查，任务 ID 满足实际 POST 的 UUID 格式',async()=>{
        const ns=voyageRunNamespace(job.charId,job.jobId);
        expect(await resolveSullyCloudOwnership({type:'state',key:'delivered:0',namespace:ns})).toMatchObject({owner:{id:job.charId}});
        expect(voyageTaskUuid(job.jobId,0)).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
        expect(voyageTaskUuid(job.jobId,0)).not.toBe(voyageTaskUuid(job.jobId,1));
    });
    it('跨过夏令时空缺及重叠小时，使用目的地当地日期归程',()=>{
        const local=(date:string,startLocal:string)=>({...job,timeZone:'America/New_York',startDate:date,endDate:date,stops:[{...stop,startLocal}]});
        expect(new Date(voyageStopAt(local('2026-03-08','02:30'),0)).toISOString()).toBe('2026-03-08T07:30:00.000Z');
        expect(new Date(voyageStopAt(local('2026-11-01','01:30'),0)).toISOString()).toBe('2026-11-01T05:30:00.000Z');
        expect(new Date(voyageReturnAt(local('2026-11-01','01:30'))).toISOString()).toBe('2026-11-02T05:00:00.000Z');
    });
});
