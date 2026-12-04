import { afterEach, describe, expect, it, vi } from 'vitest';
import { amsgHooks, amsgStaleSkip, amsgFireSettled } from './index';
import { resolveSullyCloudOwnership } from './cloudDataOwnership';
import { amsgStateNamespace, packStateValue } from '../../../utils/amsgFirePack';
import { readCloudJourney } from './voyageFire';
import { AMSG_GLOBAL_NAMESPACE, AMSG_TOOL_CONFIG_KEY } from '../../../utils/amsgToolPack';
import { AMSG_WEATHER_SNAPSHOT_KEY } from './realtimeWorld';
import {
    parseVoyageExperience, voyageRegistrationStops, voyageRunNamespace, voyageStopAt, voyageReturnAt, voyageTaskUuid,
    type VoyageExecutionJob,
} from '../../../utils/voyage/execution';

const stop = {day:1,startLocal:'09:30',durationMinutes:90,flexibleMinutes:30,place:'旧码头',scene:'石阶旁，一艘木船刚刚靠岸。',
    route:'沿步道走十分钟',cost:'饮料另付',weatherPlan:'雨天可在廊下避雨',placeNotes:'石阶通向旧渡口。',
    choices:['看船','去廊下休息'],sourceNumbers:[1],offers:[{label:'渡口版画',currency:'CNY',amount:12,kind:'souvenir' as const}]};
const job:VoyageExecutionJob={v:1,jobId:'c'.repeat(64),planDigest:'a'.repeat(64),letterId:'letter',charId:'traveller',
    destination:'湖城',timeZone:'Asia/Shanghai',startDate:'2026-12-01',endDate:'2026-12-01',identityContext:'我是喜欢水声的人。',
    stops:[stop,{...stop,startLocal:'11:00',place:'午后展厅',scene:'一盏玻璃灯映着红墙。'}]};
const branched: VoyageExecutionJob = {...job,endDate:'2026-12-02',stops:[
    {...stop,reviewLabel:'看画'}, {...stop,startLocal:'13:00',place:'岩岸',reviewLabel:'逛海边',scene:'白沙上搁着一个铃。'},
    {...stop,day:2,startLocal:'12:00',reviewLabel:'午餐',route:'从原码头坐渡船到午餐地点'}
],branches:[{atStop:0,rejoinAt:2,defaultLabel:'今天去海边',defaultCondition:'风浪合适时',
    options:[{id:'tomorrow',label:'明早再走',condition:'次晨可出行',impact:'下午自由休息，另留半天去海边',
        rejoinRoute:'北岸步行十分钟回到午餐地点',stops:[
            {...stop,startLocal:'13:00',scene:'桌上有一封秘密礼物。',place:'馆内阅览室',route:'向右走到馆内二层'},
            {...stop,day:2,startLocal:'09:00',scene:'蓝白色浪花拍在岩石上。',place:'北岸',route:'次晨乘海边巴士'}
        ]},{id:'festival',label:'去节庆会场',condition:'仅官宣节庆日',impact:'略过海岸',rejoinRoute:'节庆巴士到午餐地点',
            stops:[{...stop,startLocal:'14:00',availableOn:['2026-12-05']}]}]}]};
async function rig() {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(voyageStopAt(job,0));
    const table=new Map<string,Map<string,string>>();
    const ns=voyageRunNamespace(job.charId,job.jobId);
    table.set(ns,new Map([['plan',await packStateValue(JSON.stringify(job))]]));
    const readState=vi.fn(async(namespace:string, options?:{key?:string;keys?:string[]})=>Array.from(table.get(namespace)??[])
        .filter(([key])=>(!options?.key || key===options.key) && (!options?.keys || options.keys.includes(key))).map(([key,value])=>({key,value})));
    const writeState=vi.fn(async(namespace:string,entries:Array<{key:string;value:string|null}>)=>{
        const rows=table.get(namespace)??new Map<string,string>();
        for (const entry of entries) { if (entry.value===null) rows.delete(entry.key); else rows.set(entry.key,entry.value); }
        table.set(namespace,rows);
        return {upserted:entries.length,skipped:0,deleted:0};
    });
    const scheduleTask=vi.fn(async()=>({created:true as const,uuid:'mock',id:1,nextSendAt:'mock'}));
    const emitResult=vi.fn(async(payload:Record<string,unknown>)=>({messageId:String(payload.messageId),pushed:!!payload.notification}));
    const taskMeta=(i:number,wake?:number)=>({charId:job.charId,amsgKind:'voyage-stop',amsgJobId:job.jobId,voyageStopIndex:i,
        ...(wake && {voyageWakeAt:wake})});
    const ctx={userId:'owner',now:new Date(voyageStopAt(job,0)),task:{uuid:voyageTaskUuid(job.jobId,0),metadata:taskMeta(0)},scratch:{},
        readState,writeState,scheduleTask,emitResult};
    const start=(i=0,at=voyageStopAt(job,i),wake?:number)=>{
        ctx.task={metadata:taskMeta(i,wake),uuid:voyageTaskUuid(job.jobId,i)};ctx.now=new Date(at);ctx.scratch={};
        return amsgHooks.onBeforeFire(ctx);
    };
    const reply=(value:unknown)=>amsgHooks.onLLMOutput({...ctx,sessionId:'session',llmResponse:{},llmOutputText:JSON.stringify(value),
        contactName:'旅人',metadata:ctx.task.metadata,taskId:1,taskUuid:ctx.task.uuid,occurrenceMs:ctx.now.getTime()});
    return {rows:table.get(ns)!,table,ctx,start,reply,taskMeta,emitResult,scheduleTask};
}

function rendered(plan:unknown) {
    if (!plan || typeof plan !== 'object' || !('messages' in plan)) throw new Error('Expected a station prompt: '+JSON.stringify(plan));
    return JSON.stringify(plan.messages);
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
            expect(JSON.parse(String(call?.[1]?.body))).toEqual({planDigest:job.planDigest,stopIndex:1,wish:'想去图书馆。',
                progress:[{stopIndex:0,action:'visit'},{stopIndex:1,action:'visit'}],funding:{budget:26,currency:'CNY'}});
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
    it('锁屏现场选择次晨去海边，共用时刻只触发所选接驳、保存真实回执并沿新路回接',async()=>{
        const r=await rig();
        r.rows.set('plan',JSON.stringify(branched));
        const when=(i:number)=>voyageStopAt(branched,i);
        const fallback=await r.start(1,when(1)); // stale/default task races the decision
        expect(fallback).toMatchObject({skip:true});
        expect(r.rows.has('experience:1')).toBe(false);
        const registration=voyageRegistrationStops(branched);
        expect(registration.filter(s=>s.firstSendTime===when(3))).toEqual([
            {uuid:voyageTaskUuid(job.jobId,1),stopIndex:1,firstSendTime:when(3),voyageWakeAt:when(3)}]);
        const prompt=rendered(await r.start(0,when(0),when(0)));
        expect(prompt).toContain('明早再走');
        expect(prompt).toContain('暂无已核实的目的地天气');
        for(const secret of ['秘密礼物','蓝白色浪花','节庆会场','北岸步行','白沙上搁着']) expect(prompt).not.toContain(secret);
        expect(r.scheduleTask).not.toHaveBeenCalled();
        await expect(r.reply({action:'visit',reply:'想明天再去。',branchChoice:'festival'})).rejects.toThrow();
        expect(r.rows.has('experience:0')).toBe(false);
        await r.reply({action:'visit',reply:'想明天再去。',branchChoice:'tomorrow'});
        expect(parseVoyageExperience(r.rows.get('experience:0'))?.branchChoice).toBe('tomorrow');
        await r.start(0,when(0)); // same branch replay, no second private message
        expect(r.emitResult).toHaveBeenCalledTimes(1);
        expect(await r.start(1,when(1))).toMatchObject({skip:true});
        expect(await r.start(5,when(5))).toMatchObject({skip:true});
        expect([...r.rows.keys()].filter(key=>/^experience:[15]$/.test(key))).toEqual([]);
        const afternoon=rendered(await r.start(1,when(1),when(1)));
        expect(afternoon).toContain('向右走到馆内二层');
        expect(afternoon).toContain('秘密礼物');
        expect(afternoon).not.toContain('蓝白色浪花');
        await r.reply({action:'rest',reply:'想在桌旁歇会儿。'});
        expect(rendered(await r.start(4,when(4),when(4)))).toContain('次晨乘海边巴士');
        await r.reply({action:'visit',reply:'浪声很好听。',purchaseIndex:0});
        const joined=rendered(await r.start(2,when(2),when(2)));
        expect(joined).toContain('北岸步行十分钟回到午餐地点');
        expect(joined).not.toContain('从原码头坐渡船');
        expect(joined).toContain('浪声很好听');
        await r.reply({action:'visit',reply:'吃午餐啦。'});
        const arrived=rendered(await r.start(6,when(6),when(6)));
        expect(arrived).toContain('吃午餐啦');
        expect(arrived).not.toContain('白沙上搁着');
    });
    it('分歧点复用目的地天气读数并保留时间，交棒后旧站不能预约或落账',async()=>{
        const r=await rig();
        r.rows.set('plan',JSON.stringify(branched));
        const fetchedAt=voyageStopAt(job,0)-1000;
        r.table.set(AMSG_GLOBAL_NAMESPACE,new Map([
            [AMSG_TOOL_CONFIG_KEY,JSON.stringify({v:1,proxyWorkerUrl:'',weatherEnabled:true,weatherCity:'别的城市',weatherFreeSource:'open-meteo'})],
            [AMSG_WEATHER_SNAPSHOT_KEY,JSON.stringify({city:job.destination,fetchedAt,
                data:{city:job.destination,description:'大风伴雨',temp:5,source:'open-meteo'}})],
        ]));
        const prompt=rendered(await r.start());
        expect(prompt).toContain('大风伴雨');
        expect(prompt).toContain(new Date(fetchedAt).toISOString());
        expect(prompt).not.toContain('别的城市');
        r.rows.set('handoff:0','approved');
        await r.reply({action:'visit',reply:'走主线',branchChoice:'default'});
        expect(r.rows.has('experience:0')).toBe(false);
        expect(r.scheduleTask).not.toHaveBeenCalled();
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
        for (const request of [first, second]) {
            expect(request).toContain(picture.caption);
            expect(request).not.toContain(picture.credit);
            expect(request).not.toContain(picture.license);
            expect(request).not.toMatch(/摄影者|资料图片|声称自己.{0,6}拍摄/);
        }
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
