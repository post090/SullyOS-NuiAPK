import {webcrypto} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DB} from '../db';
import {ActiveMsgClient} from '../activeMsgClient';
import {recoverJourney} from './catchUp';
import {updateVoyageStopAdjustment} from './invitations';
import {voyageRunNamespace} from './execution';
import {checkRevision,remainingStops} from './revisionStops';
import {VOYAGE_INVITE_PREFIX,type TravelInvitation} from './letter';
import {projectVoyageDay} from './life';
import {applyVoyageResult,readJournalLetter} from './journal';
import {planSelfFunding} from './prices';
import {beginSelfFundedJourney} from './finance';
import {receiveHandoff} from './receiveHandoff';
import {continuationIds} from './handoff';
import {readItinerary} from './itinerary';
import {plannerHash,plannerRequestId} from './planner';
import {itineraryForCharacter} from './characterReview';

const charId='route-test', id='route-letter', jobId='a'.repeat(64);
const station=(place:string,startLocal:string,amount:number)=>({day:1,startLocal,durationMinutes:30,place,
    reviewLabel:'自由活动',scene:'厨房里藏着蛋糕。',route:'坐电车抵达',cost:'按标价',weatherPlan:'查风力',placeNotes:'公共休息处',
    choices:['坐坐','继续走'],sourceNumbers:[1],offers:[{label:place+'票',amount,currency:'CNY',kind:'consumable'}]});
const route=readItinerary({timeZone:'UTC',estimatedBudget:{amount:20,currency:'CNY'},
    stops:[station('画廊','09:00',4),station('原港口','11:00',16),station('车站','18:00',5)],
    branches:[{atStop:0,rejoinAt:2,defaultLabel:'搭早班',defaultCondition:'适宜乘船',options:[{
        id:'later',label:'晚些动身',condition:'午班有位',impact:'推迟午餐',rejoinRoute:'换乘回程电车',stops:[station('南岸','13:00',21)]}]}]},1);
const dates={startDate:'2080-12-02',endDate:'2080-12-02',timeZone:'UTC'};
let letter:TravelInvitation;
beforeEach(async()=>{
    vi.stubGlobal('crypto',webcrypto);
    const content={destination:'海湾',outline:'游览',weather:'多云',alternatives:'休息',sources:['https://example.org/guide'],itinerary:route};
    letter={id,charId,occasion:'gift',note:'',sentAt:1,proposal:{budget:90,currency:'CNY'},reply:{decision:'accept',text:'好',at:1},
        approvedPlan:{content,digest:await plannerHash(JSON.stringify(content)),version:1,travelDates:dates}};
    await DB.saveCharacter({id:charId,name:'旅行者',description:'',systemPrompt:'',memories:[],avatar:''});
    await DB.saveWalletProfile({charId,visibility:'full',generatedAt:0,accounts:[{id:'cash',type:'cash',balance:100,name:'现金'}],
        properties:[],loans:[],valuables:[]});
    await DB.saveAsset(VOYAGE_INVITE_PREFIX+id,JSON.stringify(letter));
    await beginSelfFundedJourney(letter,jobId);
    letter=(await readJournalLetter(id))!;
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
function receipt(index:number,fields:Record<string,unknown>={}) {
    return {v:1,resultKind:'voyage-experience',charId,letterId:id,jobId,planDigest:letter.approvedPlan!.digest,stopIndex:index,
        experienceId:jobId+':'+index,scheduledAt:Date.parse(dates.startDate+'T09:00Z')+index*3600000,timestamp:Date.parse(dates.startDate+'T09:01Z')+index*3600000,
        action:'visit',reply:'想慢慢走。',...fields};
}

it('选晚班后只按实际路线结算，未选地点、纪念品和惊喜不进入日程或账本',async()=>{
    expect(planSelfFunding(letter).required).toBe(30);
    const actor=(await DB.getCharacter(charId))!;
    expect(itineraryForCharacter(letter,letter.approvedPlan!,actor).prompt).not.toMatch(/蛋糕|原港口|南岸/);
    const purchase=route.branches![0].options[0].stops[0].offers![0];
    expect(await applyVoyageResult(receipt(3,{purchase}))).toBe(false);
    expect(await applyVoyageResult(receipt(0,{branchChoice:'later'}))).toBe(true);
    expect(await applyVoyageResult(receipt(1,{purchase:route.stops[1].offers![0]}))).toBe(false);
    expect(await applyVoyageResult(receipt(3,{purchase}))).toBe(true);
    expect(await applyVoyageResult(receipt(3,{purchase}))).toBe(true);
    const fresh=(await readJournalLetter(id))!;
    expect(fresh.journey?.experiences.map(e=>e.place)).toEqual(['画廊','南岸']);
    expect(JSON.stringify(projectVoyageDay(fresh,new Date(dates.startDate+'T16:00Z')))).not.toMatch(/原港口|蛋糕/);
    await applyVoyageResult(receipt(4,{action:'return'}));
    await applyVoyageResult(receipt(2));
    expect((await DB.getWalletProfile(charId))?.accounts).toEqual([{id:'cash',type:'cash',balance:79,name:'现金'}]);
});

it('回到手机时保留旧回信和账目，把剩余预留款交给角色选定的新行程，重复收件无副作用',async()=>{
    await applyVoyageResult(receipt(0,{purchase:route.stops[0].offers![0],changeRequest:'明天改去灯塔。'}));
    const previous=(await readJournalLetter(id))!;
    const itinerary=readItinerary({timeZone:'UTC',estimatedBudget:{amount:18,currency:'CNY'},stops:[station('灯塔','12:00',15)]},1);
    const content={destination:'另一处海岸',outline:'看灯塔',weather:'多云',alternatives:'休息',revisionBrief:'午间电车可到。',
        sources:['https://example.org/guide'],itinerary};
    const digest=await plannerHash(JSON.stringify(content));
    const ids=await continuationIds(charId,id,jobId,previous.approvedPlan!.digest,0,digest);
    const requestId=await plannerRequestId({id:ids.letterId,charId,amendmentOrigin:{id,stopIndex:0,digest:previous.approvedPlan!.digest}});
    const handoff=JSON.stringify({...ids,at:Date.now(),requestId,stopIndex:0,roleText:'午间电车可到。',feedback:'可以，就坐这班车。',
        funding:{budget:18,currency:'CNY'},draft:{version:2,content,digest,travelDates:{...dates,startDate:'2080-12-03',endDate:'2080-12-03'}}});
    await expect(receiveHandoff(previous,handoff,jobId)).rejects.toThrow('编号不匹配');
    expect((await readJournalLetter(id))?.continuedBy).toBeUndefined();
    expect(await readJournalLetter(ids.letterId)).toBeUndefined();
    expect((await DB.getWalletProfile(charId))?.accounts.map(a=>a.balance)).toEqual([70,26]);
    const first=await receiveHandoff(previous,handoff,ids.jobId);
    await receiveHandoff(previous,handoff,ids.jobId);
    expect((await readJournalLetter(id))?.journey?.experiences).toEqual(previous.journey?.experiences);
    expect((await readJournalLetter(id))?.continuedBy?.letterId).toBe(first.id);
    expect((await readJournalLetter(first.id))?.journey?.jobId).toBe(ids.jobId);
    expect((await DB.getWalletProfile(charId))?.accounts.map(a=>a.balance)).toEqual([78,18]);
});

it('首日下午改道后补收交接，重新读库仍保留次日同名站、第三天和顺延时间',async()=>{
    const travelDates={...dates,endDate:'2080-12-04'};
    const tomorrow={...station('码头','09:00',2),day:2,reviewLabel:'早班船',flexibleMinutes:30};
    const last={...station('花园','11:00',2),day:3,reviewLabel:'花园'};
    const original=readItinerary({timeZone:'UTC',stops:[station('画廊','09:00',4),station('码头','14:00',2),tomorrow,last]},1);
    const source={...letter.approvedPlan!.content,itinerary:original};
    const planDigest=await plannerHash(JSON.stringify(source));
    const parentId='three-days',parentJob='b'.repeat(64);
    const parent:TravelInvitation={...letter,id:parentId,proposal:undefined,
        approvedPlan:{version:1,content:source,digest:planDigest,travelDates},
        journey:{jobId:parentJob,registeredAt:1,status:'scheduled',registrationPending:true,experiences:[]}};
    await DB.saveAsset(VOYAGE_INVITE_PREFIX+parentId,JSON.stringify(parent));
    const arrival={...receipt(0),letterId:parentId,jobId:parentJob,experienceId:parentJob+':0',planDigest,changeRequest:'下午去灯塔。'};
    const remaining=remainingStops(original,0,[arrival]);
    const itinerary=readItinerary({timeZone:'UTC',stops:[station('灯塔','14:00',2),tomorrow,last]},1);
    expect(checkRevision(remaining,itinerary.stops)).toContain('第2天 09:00 早班船 → 第2天 09:00 早班船');
    expect(()=>checkRevision(remaining,itinerary.stops.slice(1))).toThrow('遗漏');
    expect(checkRevision(remaining,itinerary.stops.slice(1),[{stopIndex:1,to:null,reason:'停航'}])).toContain('取消，停航');
    const content={destination:'海湾',outline:'下午去灯塔',weather:'晴',alternatives:'休息',revisionBrief:'改乘电车',sources:source.sources,itinerary};
    const digest=await plannerHash(JSON.stringify(content));
    const ids=await continuationIds(charId,parentId,parentJob,planDigest,0,digest);
    const requestId=await plannerRequestId({id:ids.letterId,charId,amendmentOrigin:{id:parentId,stopIndex:0,digest:planDigest}});
    const handoff=JSON.stringify({...ids,requestId,stopIndex:0,at:arrival.timestamp+1,feedback:'好',roleText:content.outline,
        draft:{version:2,digest,content,travelDates}});
    const entries=[{key:'experience:0',value:JSON.stringify(arrival)},{key:'handoff:1',value:handoff}];
    const scheduledAt=Date.parse('2080-12-03T09:30Z');
    vi.spyOn(ActiveMsgClient,'readClientStateEntries').mockImplementation(async ns=>
        ns===voyageRunNamespace(charId,parentJob) ? entries : [{key:'adjust:1',value:JSON.stringify({planDigest:digest,scheduledAt})}]);
    const queue=vi.spyOn(ActiveMsgClient,'queueAdjustedVoyageStop').mockResolvedValue(undefined);
    await expect(recoverJourney(parent)).rejects.toThrow('等待策划确认');
    expect((await readJournalLetter(parentId))?.continuedBy).toBeUndefined();
    const sent={key:'handoff-sent',value:parentJob};
    entries.push(sent);
    await expect(recoverJourney(parent)).rejects.toThrow('编号不匹配');
    expect((await readJournalLetter(parentId))?.continuedBy).toBeUndefined();
    expect(await readJournalLetter(ids.letterId)).toBeUndefined();
    expect(queue).not.toHaveBeenCalled();
    sent.value=ids.jobId;
    await recoverJourney((await readJournalLetter(parentId))!);
    await recoverJourney(parent);
    const previous=(await readJournalLetter(parentId))!;
    expect(previous.journey?.experiences).toHaveLength(1);
    const resumed=(await readJournalLetter(previous.continuedBy!.letterId))!;
    expect(resumed.approvedPlan?.content.itinerary?.stops.map(s=>s.place)).toEqual(['灯塔','码头','花园']);
    expect(projectVoyageDay(resumed,new Date('2080-12-03T08:00Z'))?.slots[1]).toMatchObject({location:'早班船',startTime:'09:30'});
    expect(projectVoyageDay(resumed,new Date('2080-12-04T08:00Z'))?.slots[1].location).toBe('花园');
    expect(queue).toHaveBeenCalledOnce();
    const cards=(await DB.getMessagesByCharId(charId)).map(m=>m.metadata?.voyageEvent);
    expect(cards.filter(e=>e?.letterId===parentId).map(e=>e.kind).sort()).toEqual(['arrival','departure']);
    expect(cards.filter(e=>e?.letterId===resumed.id).map(e=>e.kind).sort()).toEqual(['adjustment','departure','revision','wish']);
    await updateVoyageStopAdjustment(resumed.id,charId,ids.jobId,1,{skip:true});
    await updateVoyageStopAdjustment(resumed.id,charId,ids.jobId,1,{scheduledAt});
    expect((await readJournalLetter(resumed.id))?.journey?.adjustments?.[1]).toEqual({skip:true});
});
