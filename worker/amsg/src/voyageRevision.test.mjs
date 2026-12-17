// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { fixture } from '../../voyage/testDatabase.mjs';
import { createRequest, getRequest, review, reviewCharacter, submitDraft } from '../../voyage/plans.mjs';
import { issueWishPass } from '../../voyage/wishes.mjs';
import voyageWorker from '../../voyage/index.mjs';
import { voyageBookingHandler } from './voyageBookings';
import { voyageRevisionHandler } from './voyageRevision';
import { voyageHandler } from './voyageFire';
import { unpackStateValue } from '../../../utils/amsgFirePack';
import { voyageRegistrationStops, voyageRunNamespace } from '../../../utils/voyage/execution';

const owner='test-owner', parentId='test-trip', charId='traveler', jobId='b'.repeat(64);
const date='2026-12-01';
const approved={decision:'approve',feedback:'我想试试这条路。',startDate:date,endDate:date};
const stop={day:1,startLocal:'09:00',durationMinutes:40,effort:'gentle',flexibleMinutes:10,place:'海边展厅',
    route:'从码头步行五分钟',cost:'免费',weatherPlan:'风太大可改走长廊',placeNotes:'导览手册记载了长廊的历史。',
    scene:'展柜里放着一枚老船票。',choices:['看船票','在窗口坐一会'],sourceNumbers:[1],
    visuals:{photos:[],unavailableReason:'授权未明确'}};
const initial={destination:'沿海小城',outline:'看展和散步',weather:'出发前核对',alternatives:'长廊休息',
    sources:['https://example.org/port'],itinerary:{timeZone:'Asia/Shanghai',stops:[stop,{...stop,startLocal:'10:00',place:'旧灯塔'}]}};
const amended={...initial,destination:'山间小镇',outline:'下午搭车去图书馆吧。\n\n窗边的位子，可以慢慢坐。',revisionBrief:'下午巴士换到图书馆，午后可以留在阅览室。',
    itinerary:{...initial.itinerary,stops:[{...stop,startLocal:'14:00',place:'山间图书馆'}]}};
const stationMeta=(i)=>({amsgKind:'voyage-stop',amsgJobId:jobId,voyageStopIndex:i});
const revisionMeta=(attempt=0)=>({amsgKind:'voyage-revision',amsgJobId:jobId,voyageStopIndex:0,attempt});

async function trip(self=false,predeparture=false,source=initial) {
    const endDate=source===initial?date:"2026-12-03";
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-12-01T09:00:00+08:00'));
    const env=fixture(), db=env.DB;
    await createRequest(db,owner,parentId,'想去海边看展。','',null,true);
    const version=await submitDraft(db,owner,parentId,0,source);
    await review(db,owner,parentId,{...version,decision:'approve'});
    await reviewCharacter(db,owner,parentId,{...version,...approved,endDate});
    const pass=await issueWishPass(env,owner,parentId,version.digest);
    const ns=voyageRunNamespace(charId,jobId);
    const states=new Map([[ns,new Map([['plan',JSON.stringify({v:1,charId,jobId,letterId:'letter',planDigest:version.digest,
        destination:source.destination,startDate:date,endDate,...source.itinerary,identityContext:'我喜欢慢慢走。',
        changeDesk:{origin:'https://travel.example.workers.dev',pass},
        ...(self && {funding:{mode:'self',currency:'CNY',budget:40,offerPrices:[[],[]]}})})]])]]);
    const booking=vi.fn();
    const jobs=new Map(), sent=[], network=[];
    const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
        const req=new Request(url,init);
        // The installed Workers runtime may only support manual and follow.
        expect(req.redirect).toBe('manual');
        expect(req.headers.get('authorization')).toBe('Bearer '+pass);
        expect(new URL(req.url).origin).toBe('https://travel.example.workers.dev');
        const body=await req.clone().json();
        network.push(body);
        const pending=[];
        const res=await voyageWorker.fetch(req,env,{waitUntil(p){pending.push(p);}});
        await Promise.all(pending);
        return res;
    });
    async function fire(handler,meta) {
        let bookings=0;
        const ctx={
            now:new Date(),task:{metadata:meta},scratch:{},
            readState:async(ns,query)=>[...(states.get(ns)??[])].filter(([key])=>!query||key===query.key).map(([key,value])=>({key,value})),
            writeState:async(ns,rows)=>{
                if(!states.has(ns)) states.set(ns,new Map());
                for(const row of rows) states.get(ns).set(row.key,row.value);
                return {upserted:rows.length,skipped:0,deleted:0};
            },
            scheduleTask:async(task)=>{
                expect(++bookings).toBeLessThanOrEqual(2);
                if(task.metadata.amsgKind==="voyage-bookings") booking();
                const created=!jobs.has(task.uuid);
                jobs.set(task.uuid,task);
                return {created};
            },
            emitResult:async(row)=>{sent.push(row);return {messageId:row.messageId,pushed:false};},
        };
        const result=await handler.beforeFire({ctx,charId,taskMeta:meta});
        return {...result,async reply(value) {
            return handler.llmOutput({state:result.state,ctx:{...ctx,llmOutputText:JSON.stringify(value)}});
        }};
    }
    const parent=states.get(ns);
    const index=predeparture?-1:0;
    const check=(attempt)=>fire(voyageRevisionHandler,{...revisionMeta(attempt),voyageStopIndex:index});
    if (predeparture) {
        vi.setSystemTime(new Date('2026-12-01T07:30:00+08:00'));
        expect((await check()).skip).toBe(true);
        parent.set('wish-note:-1',JSON.stringify({text:'出发前想把车次换到下午。',at:Date.now()}));
        await check();
    } else {
        const atMuseum=await fire(voyageHandler,stationMeta(0));
        await atMuseum.reply({action:'visit',reply:'想坐晚一些的车。',changeRequest:'想换到下午，去一处图书馆。'});
    }
    const id=parent.get('wish:'+index);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    const propose=(draft,base=0)=>submitDraft(db,owner,id,base,draft);
    const get=()=>getRequest(db,owner,id);
    return {booking,db,states,jobs,sent,network,fetch,parent,id,fire,propose,get,check};
}
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

it('改稿服务返回跳转时保留原行程与待审稿，下一次直连能继续审阅',async()=>{
    const r=await trip(false,true);
    await r.propose({...amended,revisionStops:[{stopIndex:0,to:0},{stopIndex:1,to:null,reason:'取消灯塔'}]});
    const callsBefore=r.fetch.mock.calls.length;
    r.fetch.mockImplementationOnce(async(url,init)=>{
        const req=new Request(url,init);
        expect(req.redirect).toBe('manual');
        expect(new URL(req.url).pathname).toBe('/travel-wish/review');
        return Response.redirect('https://elsewhere.example/redirected',307);
    });
    await expect(r.check(1)).rejects.toThrow('307');
    expect(r.fetch.mock.calls.length).toBe(callsBefore+1);
    expect((await r.get()).state).toBe('character_review');
    expect(r.parent.has('handoff-sent')).toBe(false);
    const turn=await r.check(2);
    expect(turn.messages[1].content).toBe(amended.outline);
});

it('第一站前可按角色的新念头重排，交棒后没有凭空新增的车站经历',async()=>{
    const r=await trip(false,true);
    expect(r.parent.has('experience:-1')).toBe(false);
    expect(r.parent.has('experience:0')).toBe(false);
    expect([...r.jobs.keys()].every(k=>/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(k))).toBe(true);
    await r.propose({...amended,revisionStops:[{stopIndex:0,to:0},{stopIndex:1,to:null,reason:'旅行者要求取消灯塔'}]});
    const turn=await r.check(1);
    expect(turn.messages[0].content).toContain('出发前想把车次换到下午');
    expect(turn.messages[1].content).toBe(amended.outline);
    await turn.reply(approved);
    expect(r.parent.has('handoff:0')).toBe(true);
    expect(r.parent.get('handoff-sent')).toMatch(/^[a-f0-9]{64}$/);
    expect([...r.parent.keys()].some(key=>key.startsWith('experience:'))).toBe(false);
});

it('等待策划时原行程可休息，退回改稿再确认后自动去新目的地，排期可重试',async()=>{
    const r=await trip();
    expect((await r.check()).skip).toBe(true);
    vi.setSystemTime(new Date('2026-12-01T10:00:00+08:00'));
    const oldStation=await r.fire(voyageHandler,stationMeta(1));
    await oldStation.reply({action:'rest',reply:'在长廊休息。'});
    const oldReceipt=r.parent.get('experience:1');
    await r.propose(amended);
    const v1=await r.check(1);
    expect(v1.messages[0].content).toContain('在长廊休息');
    expect(v1.messages[1].content).toBe(amended.outline);
    expect(JSON.stringify(v1.messages)).not.toContain(stop.scene);
    expect([...r.parent.keys()].some(k=>k.startsWith('review-copy:'))).toBe(false);
    await v1.reply({decision:'return',feedback:'想坐更晚的一班。'});
    expect((await r.get()).state).toBe('returned');
    expect([...r.parent.keys()].some(k=>k.startsWith('handoff:'))).toBe(false);
    const later={...amended,outline:'那就多留一会儿，搭四点那班车。\n\n图书馆的傍晚也很安静。',revisionBrief:'改坐晚一班车。',itinerary:{...amended.itinerary,
        stops:amended.itinerary.stops.map(s=>({...s,startLocal:'16:00'}))}};
    await r.propose(later,1);
    const v2=await r.check(2);
    expect(v2.messages[1].content).toBe(later.outline);
    await v2.reply(approved);
    expect((await r.get()).state).toBe('approved');
    const childId=r.parent.get('handoff-sent');
    expect(childId).toMatch(/^[a-f0-9]{64}$/);
    const child=JSON.parse(await unpackStateValue(r.states.get(voyageRunNamespace(charId,childId)).get('plan')));
    expect(child.destination).toBe('山间小镇');
    expect(child.stops[0]).toMatchObject({place:'山间图书馆',startLocal:'16:00'});
    const handoff=JSON.parse(await unpackStateValue([...r.parent].find(([key])=>key.startsWith('handoff:'))[1]));
    expect(handoff.roleText).toBe(v2.messages[1].content);
    expect(r.parent.get('experience:1')).toEqual(oldReceipt);
    expect((await r.fire(voyageHandler,stationMeta(2))).skip).toBe(true);
    const count=r.jobs.size;
    expect((await r.check(3)).skip).toBe(true);
    expect(r.jobs.size).toBe(count);
    const booked=voyageRegistrationStops(child);
    for(let cursor=0;cursor<booked.length;cursor++) {
        const task=[...r.jobs.values()].find(j=>j.metadata.amsgKind==='voyage-bookings'&&j.metadata.cursor===cursor);
        expect(task).toBeDefined();
        expect((await r.fire(voyageBookingHandler,task.metadata)).skip).toBe(true);
        expect((await r.fire(voyageBookingHandler,task.metadata)).skip).toBe(true);
        expect(r.jobs.get(booked[cursor].uuid).metadata.voyageStopIndex).toBe(booked[cursor].stopIndex);
    }
    expect(r.network.filter(body=>body.applied)).toHaveLength(1);
});

it('坏模型答复对同一改稿最多询问两次，等待时仍保留原路线',async()=>{
    const r=await trip();
    await r.propose(amended);
    for(let i=0;i<2;i++) {
        const turn=await r.check(i);
        await expect(turn.reply({decision:'approve'})).rejects.toThrow();
    }
    expect((await r.check(2)).skip).toBe(true);
    expect((await r.get()).state).toBe('character_review');
    expect(r.parent.has('handoff-sent')).toBe(false);
});

it('同意后服务已保存而手机仍离线，下次只补交棒、不重复请角色审稿',async()=>{
    const r=await trip();
    await r.propose(amended);
    const turn=await r.check(0);
    const call=r.fetch.getMockImplementation();
    r.fetch.mockImplementationOnce(async(url,init)=>{
        const response=await call(url,init);
        expect(response.ok).toBe(true);
        throw new TypeError('lost after service committed the decision');
    });
    await expect(turn.reply(approved)).rejects.toThrow('lost after service committed');
    expect((await r.get()).state).toBe('approved');
    expect(r.parent.has('handoff-sent')).toBe(false);
    expect((await r.check(1)).skip).toBe(true);
    expect(r.parent.get('handoff-sent')).toMatch(/^[a-f0-9]{64}$/);
    expect(r.network.filter(x=>x.decision)).toHaveLength(1);
});

it.each(['到下一站','手动再问'])('角色想晚些决定，%s 之后才再次送阅且只自动送一次',async reason=>{
    const r=await trip();
    const draft=await r.propose(amended);
    const first=await r.check(1);
    await first.reply({decision:'later',feedback:'让我想一会。'});
    expect((await r.check(2)).skip).toBe(true);
    if(reason==='到下一站') {
        vi.setSystemTime(new Date('2026-12-01T10:00:00+08:00'));
        const station=await r.fire(voyageHandler,stationMeta(1));
        await station.reply({action:'visit',reply:'我去看了灯塔。'});
    } else {
        const suffix='0:'+draft.version+':'+draft.digest;
        r.parent.set('reread-wish:'+suffix,JSON.stringify({nonce:crypto.randomUUID(),feedback:'让我想一会。'}));
    }
    const next=await r.check(3);
    expect(next.messages[0].content).toContain('让我想一会');
    expect(next.messages[1].content).toBe(amended.outline);
    await next.reply({decision:'later',feedback:'我想继续原计划。'});
    expect((await r.get()).characterReview.feedback).toBe('我想继续原计划。');
    expect((await r.check(4)).skip).toBe(true);
    expect(r.parent.has('handoff-sent')).toBe(false);
    expect(r.network.filter(x=>x.decision)).toHaveLength(2);
});

it('明确婉拒新路线不会自动批准、取消或改写原行程',async()=>{
    const r=await trip();
    await r.propose(amended);
    const turn=await r.check(1);
    await turn.reply({decision:'decline',feedback:'还是想完成原来的行程。'});
    expect((await r.get()).state).toBe('declined');
    expect((await r.check(2)).skip).toBe(true);
    expect(r.parent.has('handoff-sent')).toBe(false);
    expect(r.parent.has('cancelled')).toBe(false);
});

it.each(['交通','旅费'])('%s 条件发生变化时保留角色原话、交还策划并继续原线',async cause=>{
    const r=await trip(cause==='旅费');
    const draft=cause==='旅费'?{...amended,itinerary:{...amended.itinerary,estimatedBudget:{currency:'CNY',amount:100}}}:amended;
    await r.propose(draft);
    const turn=await r.check(1);
    if(cause==='交通') vi.setSystemTime(new Date('2026-12-01T14:10:00+08:00'));
    await turn.reply(approved);
    expect((await r.get()).state).toBe('returned');
    expect(r.network.find(body=>body.decision)?.decision).toMatchObject({decision:'approve',feedback:approved.feedback});
    expect(r.network.find(body=>body.unavailable)?.unavailable.kind).toBe(cause==='交通'?'missed_connection':'insufficient_budget');
    expect(r.parent.has('handoff-sent')).toBe(false);
});

const museum={...stop,place:'博物馆',day:2};
const park={...stop,place:'河畔公园',day:3};
const threeDays={...initial,itinerary:{...initial.itinerary,stops:[...initial.itinerary.stops,museum,park]}};
it.each([[],[park]])('漏站的补稿被退回，原路线仍然可走 %j',async(...tail)=>{
    const r=await trip(false,false,threeDays);
    await expect(r.propose({...amended,itinerary:{...amended.itinerary,stops:[...amended.itinerary.stops,...tail]}})).rejects.toThrow(/博物馆/);
    expect([...r.parent.keys()].some(k=>k.startsWith('handoff:'))).toBe(false);
    expect((await r.get()).version).toBe(0);
});
it('只换下一站时保留后两天，签收的路线有三站',async()=>{
    const r=await trip(false,false,threeDays);
    await r.propose({...amended,itinerary:{...amended.itinerary,stops:[...amended.itinerary.stops,museum,park]}});
    r.booking.mockImplementationOnce(()=>{throw new Error('登记时断网');});
    await expect((await r.check(1)).reply({...approved,endDate:'2026-12-03'})).rejects.toThrow('登记时断网');
    expect(r.parent.has('handoff-sent')).toBe(false);
    await r.check(2);
    expect((await r.check(3)).skip).toBe(true);
    const id=r.parent.get('handoff-sent');
    const child=JSON.parse(await unpackStateValue(r.states.get(voyageRunNamespace(charId,id)).get('plan')));
    expect(child.stops.map(s=>s.place)).toEqual(['山间图书馆','博物馆','河畔公园']);
    const booked=voyageRegistrationStops(child);
    const jobs=[...r.jobs.values()];
    expect(jobs.filter(j=>j.metadata.amsgKind==='voyage-bookings')).toHaveLength(1);
    for (const [cursor,station] of booked.entries()) {
        const task=[...r.jobs.values()].find(j=>j.metadata.amsgKind==='voyage-bookings' && j.metadata.cursor===cursor);
        await r.fire(voyageBookingHandler,task.metadata);
        await r.fire(voyageBookingHandler,task.metadata);
        expect(r.jobs.get(station.uuid).metadata.amsgJobId).toBe(id);
    }
    const state=r.states.get(voyageRunNamespace(charId,id));
    for (const [i,s] of child.stops.entries()) {
        vi.setSystemTime(new Date('2026-12-0'+s.day+'T'+s.startLocal+':00+08:00'));
        const meta=r.jobs.get(booked.find(x=>x.stopIndex===i).uuid).metadata;
        const turn=await r.fire(voyageHandler,meta);
        expect(JSON.stringify(turn.messages)).toContain(s.place);
        await turn.reply({action:'visit',reply:'我到了'+s.place});
        const first=state.get('experience:'+i);
        expect(first).toBeDefined();
        expect((await r.fire(voyageHandler,meta)).skip).toBe(true);
        expect(state.get('experience:'+i)).toBe(first);
    }
    expect(r.network.filter(body=>body.applied)).toHaveLength(1);
});
it('新排程登记失败不冻结原行程，再次收信只接续一次',async()=>{
    const r=await trip();
    await r.propose(amended);
    r.booking.mockImplementationOnce(()=>{throw new Error('排期失败');});
    await expect((await r.check(1)).reply(approved)).rejects.toThrow('排期失败');
    expect([...r.parent.keys()].some(k=>k.startsWith('handoff:'))).toBe(false);
    await r.check(2);
    expect(r.parent.get('handoff-sent')).toMatch(/^[a-f0-9]{64}$/);
    expect([...r.jobs.values()].filter(t=>t.metadata.amsgKind==='voyage-bookings')).toHaveLength(1);
});
