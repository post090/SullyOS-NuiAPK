import {createHash,webcrypto} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {CharacterProfile} from '../../types';
import {arrangeAmendment,assertAmendmentReady} from './changeover';
import {prepareJourney,cancelJourney,registerJourney} from './cloudJourney';
import * as invitations from './invitations';
import type {TravelInvitation,TripDraft} from './letter';
import * as recovery from './catchUp';
import {ActiveMsgClient} from '../activeMsgClient';
import {DB} from '../db';

vi.mock('./cloudJourney',()=>({prepareJourney:vi.fn(),cancelJourney:vi.fn(),registerJourney:vi.fn()}));
const actor:CharacterProfile = {id:'traveler',name:'旅人',description:'',systemPrompt:'',avatar:'',memories:[]};
const user = {name:'寄信人',avatar:'',bio:''}, config={model:'test',baseUrl:'https://example.org',apiKey:'example'};
function plan(startLocal:string):TripDraft {
    const content = {destination:'河岸',outline:'散步',weather:'留意预报',alternatives:'阅读',sources:[],itinerary:{timeZone:'Asia/Tokyo',stops:[
        {day:1,startLocal,durationMinutes:30,place:'码头',route:'步行',cost:'免费',weatherPlan:'室内',placeNotes:'',scene:'码头飘来烤栗子香',choices:['走走','歇歇'],sourceNumbers:[]},
    ]}};
    return {version:1,digest:createHash('sha256').update(JSON.stringify(content)).digest('hex'),content,
        travelDates:{startDate:'2080-12-02',endDate:'2080-12-03',timeZone:'Asia/Tokyo'}};
}
let parent:TravelInvitation, child:TravelInvitation;
beforeEach(()=>{
    vi.stubGlobal('crypto',webcrypto);
    vi.spyOn(ActiveMsgClient,'readClientStateEntries').mockResolvedValue([]);
    parent={id:'original',charId:actor.id,sentAt:1,occasion:'gift',note:'',reply:{at:2,decision:'accept',text:'好'},approvedPlan:plan('08:00'),
        journey:{jobId:'oldjob',registeredAt:1,status:'traveling',experiences:[{id:'first',stopIndex:0,scheduledAt:5,timestamp:6,place:'码头',
            localDate:'2080-12-02',action:'stay',reply:'还有一幅画想看看',changeRequest:'想看展览'}]}};
    child={id:'continuation',charId:actor.id,sentAt:5,occasion:'gift',note:'想看展览',reply:{at:6,decision:'accept',text:'想去'},approvedPlan:plan('12:00'),
        amendmentOrigin:{id:parent.id,digest:parent.approvedPlan!.digest,stopIndex:0}};
    vi.spyOn(invitations,'listInvitations').mockImplementation(async()=>[parent,child]);
    vi.spyOn(invitations,'writeLetter').mockImplementation(async (id,_charId,change)=>{
        if (id===child.id) { child=change(child)?.letter ?? child;return child; }
        if(id !== parent.id) throw Error('unexpected write');
        parent=change(parent)?.letter ?? parent; return parent;
    });
    vi.mocked(cancelJourney).mockImplementation(async()=> {
        parent={...parent,journey:{...parent.journey!,status:'cancelled'}}; return parent;
    });
    vi.mocked(registerJourney).mockImplementation(async saved=> {assertAmendmentReady(saved,[parent,child]);return saved;});
});
afterEach(()=>{vi.restoreAllMocks();vi.clearAllMocks();vi.unstubAllGlobals();});

it('requires explicit confirmation to free the original dates, retaining the original page across a failed second registration',async()=>{
    await expect(arrangeAmendment(child,actor,user,config,false)).rejects.toThrow('等待确认');
    expect(()=>assertAmendmentReady(child,[parent,child])).toThrow(); expect(cancelJourney).not.toHaveBeenCalled();
    vi.mocked(registerJourney).mockRejectedValueOnce(Error('网络中断'));
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('网络中断');
    expect(parent.journey?.experiences[0].reply).toBe('还有一幅画想看看');
    expect(parent.continuedBy?.letterId).toBe(child.id); expect(cancelJourney).toHaveBeenCalledOnce();
    await arrangeAmendment(child,actor,user,config,false);
    expect(registerJourney).toHaveBeenCalledTimes(2); expect(cancelJourney).toHaveBeenCalledOnce();
});
it.each(['closing','closed'])('主动收起原行程后不再接续已批准的改稿 %s',async state=>{
    if (state==='closing') parent.journey!.cancellationRequested=true;
    else parent.journey!.status='cancelled';
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('已收起');
    expect(parent.continuedBy).toBeUndefined();
    expect(prepareJourney).not.toHaveBeenCalled();
    expect(registerJourney).not.toHaveBeenCalled();
});
it('rejects past starts, a stale original and a wrong traveler before cancelling any remaining stops',async()=>{
    const old = child.approvedPlan!, dates=old.travelDates!;
    child.approvedPlan={...old,travelDates:{...dates,startDate:'2000-12-02',endDate:'2000-12-03'}};
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('第一站');
    child.approvedPlan=old;
    await expect(arrangeAmendment(child,{...actor,id:'other'},user,config,true)).rejects.toThrow();
    child.amendmentOrigin={...child.amendmentOrigin!,digest:'wrong'};
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('不符');
    expect(cancelJourney).not.toHaveBeenCalled(); expect(registerJourney).not.toHaveBeenCalled();
});

it('recovers offline purchases before cancelling the original route for an unaffordable replacement',async()=>{
    child.planningServiceHash='a'.repeat(64);
    parent.proposal={budget:100,currency:'CNY'}; child.proposal={...parent.proposal};
    const plan=child.approvedPlan!;
    plan.content.itinerary!.estimatedBudget={currency:'CNY',amount:80};
    plan.digest=createHash('sha256').update(JSON.stringify(plan.content)).digest('hex');
    vi.spyOn(DB,'getWalletProfile').mockResolvedValue({charId:actor.id,generatedAt:1,accounts:[{id:'cash',name:'零钱',type:'cash',balance:120}],
        properties:[],loans:[],valuables:[],visibility:'full'});
    vi.spyOn(recovery,'recoverJourney').mockImplementation(async()=>{
        parent.journey!.experiences[0].purchase={name:'车票',currency:'CNY',amount:35,charged:35};
    });
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('可用 65 CNY');
    expect(recovery.recoverJourney).toHaveBeenCalledOnce();
    expect(parent.continuedBy).toBeUndefined();
    expect(child.approvedPlan).toBeUndefined();
    expect(child.amendmentTransfer).toEqual({kind:'insufficient_budget',version:plan.version,digest:plan.digest,funding:{budget:65,currency:'CNY'}});
    expect(cancelJourney).not.toHaveBeenCalled();
    expect(registerJourney).not.toHaveBeenCalled();
});

it('records the missed connection once beside the signed receipt while keeping the source route active',async()=>{
    child.planningServiceHash='a'.repeat(64);
    const plan=child.approvedPlan!;
    plan.travelDates={timeZone:'Asia/Tokyo',startDate:'2000-01-01',endDate:'2000-01-02'};
    const event={kind:'approve' as const,version:plan.version,digest:plan.digest,at:1,text:'这个时间我可以。'};
    child.reviewHistory=[event];
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('第一站');
    expect(child.amendmentTransfer).toEqual({kind:'missed_connection',version:plan.version,digest:plan.digest});
    expect(child.approvedPlan).toBeUndefined();
    expect(child.reviewHistory).toEqual([event]);
    expect(parent.continuedBy).toBeUndefined();
    expect(parent.journey?.status).toBe('traveling');
    expect(cancelJourney).not.toHaveBeenCalled();
});

it('新登记资料准备失败保留原路线', async()=>{
    vi.mocked(prepareJourney).mockRejectedValueOnce(new Error('旅行服务不支持'));
    await expect(arrangeAmendment(child,actor,user,config,true)).rejects.toThrow('不支持');
    expect(parent.continuedBy).toBeUndefined();
    expect(cancelJourney).not.toHaveBeenCalled();
});

it('补收不把批准稿当成交接确认，旧指针缺确认时间也不能停原旅程',async()=>{
    await recovery.catchUpJourneys([actor],user,config);
    expect(parent.continuedBy).toBeUndefined();
    parent.continuedBy={letterId:child.id,digest:child.approvedPlan!.digest,approvedAt:0};
    await recovery.catchUpJourneys([actor],user,config);
    expect(prepareJourney).not.toHaveBeenCalled();
    expect(cancelJourney).not.toHaveBeenCalled();
    expect(registerJourney).not.toHaveBeenCalled();
});

it('同号交接重试仍按实际余程核对，不能用一站覆盖两站',async()=>{
    const source=parent.approvedPlan!, stops=source.content.itinerary!.stops;
    stops.push({...stops[0],place:'渡口',startLocal:'12:00'},{...stops[0],place:'花园',startLocal:'15:00'});
    source.digest=createHash('sha256').update(JSON.stringify(source.content)).digest('hex');
    child.amendmentOrigin!.digest=source.digest;
    parent.continuedBy={letterId:child.id,digest:child.approvedPlan!.digest,approvedAt:1};
    await expect(arrangeAmendment(child,actor,user,config,false)).rejects.toThrow('遗漏');
    expect(prepareJourney).not.toHaveBeenCalled();
    expect(cancelJourney).not.toHaveBeenCalled();
    expect(registerJourney).not.toHaveBeenCalled();
});

it('重试中先确认能登记，若云端已完成同一交接就不再排期',async()=>{
    parent.continuedBy={letterId:child.id,digest:child.approvedPlan!.digest,approvedAt:1};
    vi.mocked(prepareJourney).mockRejectedValueOnce(Error('暂时离线'));
    await expect(arrangeAmendment(child,actor,user,config,false)).rejects.toThrow('暂时离线');
    expect(cancelJourney).not.toHaveBeenCalled();
    vi.spyOn(recovery,'recoverJourney').mockImplementationOnce(async()=>{
        parent={...parent,journey:{...parent.journey!,status:'cancelled'}};
        child={...child,journey:{jobId:'cloud',registeredAt:2,status:'scheduled',experiences:[]}};
    });
    await arrangeAmendment(child,actor,user,config,false);
    expect(cancelJourney).not.toHaveBeenCalled();
    expect(registerJourney).not.toHaveBeenCalled();
});

it('原线已停时补收按原确认重试，最后补到的回执不撤销交接，已登记后不重排',async()=>{
    const draft=child.approvedPlan!;
    draft.content.revisionStops=[{stopIndex:1,to:0}];
    draft.digest=createHash('sha256').update(JSON.stringify(draft.content)).digest('hex');
    parent.continuedBy={letterId:child.id,digest:draft.digest,approvedAt:1};
    parent.journey!.status='cancelled';
    parent.journey!.experiences.push({...parent.journey!.experiences[0],id:'second',stopIndex:1});
    vi.mocked(registerJourney).mockRejectedValueOnce(Error('网络中断')).mockImplementationOnce(async saved=>{
        assertAmendmentReady(saved,[parent,child]);
        child={...saved,journey:{jobId:'same-job',registeredAt:2,status:'scheduled',experiences:[]}};
        return child;
    });
    await recovery.catchUpJourneys([actor],user,config);
    await recovery.catchUpJourneys([actor],user,config);
    await recovery.catchUpJourneys([actor],user,config);
    expect(child.journey?.jobId).toBe('same-job');
    expect(registerJourney).toHaveBeenCalledTimes(2);
    expect(cancelJourney).not.toHaveBeenCalled();
});
