import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatParser } from '../chatParser';
import type { CharWalletProfile } from '../../types';
import { DB, openDB } from '../db';
import { settleCharExpense } from '../walletOps';
import { beginSelfFundedJourney, finishCancelledJourney, planSelfFunding, quoteVoyageOffer } from './finance';
import { proposeSelfFundedTravel } from './invitations';
import { applyVoyageResult, readJournalLetter } from './journal';
import { refreshVoyageLives } from './life';
import type { TravelInvitation } from './letter';
import { VOYAGE_INVITE_PREFIX } from './letter';
import { openTravelWish } from './wishes';
import * as planner from './planner';
import { receiveVoyageSouvenirs } from './souvenirs';
import type { VoyageOffer, VoyageStop } from './itinerary';

const actor = 'voyage-finance-test', id = 'travel-finance', jobId = 'e'.repeat(64), digest = 'a'.repeat(64);
const offer: VoyageOffer = {currency:'JPY',amount:600,kind:'souvenir',label:'馆藏明信片'};
const stop: VoyageStop = {day:1,startLocal:'12:00',durationMinutes:60,place:'市立美术馆',route:'步行',
    cost:'600 JPY',weatherPlan:'室内',placeNotes:'版画展',scene:'拱形天窗下放着一排木凳。',choices:['休息'],sourceNumbers:[1],offers:[offer]};
const profile = (cash:number): CharWalletProfile => ({charId:actor,generatedAt:1,accounts:[{id:'cash',type:'cash',name:'现金',balance:cash}],
    properties:[],loans:[],valuables:[],visibility:'full'});
const letter = ():TravelInvitation => ({ id,charId:actor,occasion:'gift',note:'我想看看版画展。',sentAt:1,reply:{decision:'accept',at:1,text:'想去看看。'},
    proposal:{budget:100,currency:'CNY'},approvedPlan:{version:1,digest,travelDates:{timeZone:'Asia/Tokyo',startDate:'2026-12-01',endDate:'2026-12-02'},
        content:{destination:'东京',outline:'看展',weather:'多云',alternatives:'阅读',sources:['https://example.org/quote'],
            itinerary:{timeZone:'Asia/Tokyo',estimatedBudget:{amount:60,currency:'CNY'},
                exchangeRates:[{from:'JPY',to:'CNY',rate:0.05,asOf:'2026-11-29',sourceNumber:1}],stops:[stop,{...stop,day:2}]}}}});
const save = (l:TravelInvitation) => DB.saveAsset(VOYAGE_INVITE_PREFIX + id,JSON.stringify(l));
const next = () => readJournalLetter(id);
const cash = async () => (await DB.getWalletProfile(actor))!.accounts.find(a=>a.type==='cash')!.balance;
const holds = async () => (await DB.getWalletProfile(actor))!.accounts.filter(a=>a.id.startsWith('voyage-reserve/'));
const receipt = (i:number,purchase?:VoyageOffer) => ({ v:1, resultKind:'voyage-experience',jobId,letterId:id,charId:actor,planDigest:digest,
    experienceId:jobId + ':' + i,stopIndex:i,scheduledAt:Date.UTC(2026,11,1,3) + i * 86400_000,
    timestamp:Date.UTC(2026,11,1,3) + i * 86400_000,action:i===2?'return':'visit',reply:'把窗子的轮廓记下来了。',...(purchase&&{purchase}) });

beforeEach(async()=>{
    vi.spyOn(Date,'now').mockReturnValue(Date.UTC(2026,10,30,8));
    const db=await openDB();
    await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(['characters','assets','char_wallets','char_homes','wallet_transactions','messages'],'readwrite');
        for (const k of ['assets','char_wallets','char_homes','wallet_transactions','messages']) tx.objectStore(k).clear();
        tx.objectStore('characters').put({id:actor,name:'旅行者',memories:[]});
        tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
    });
    await DB.saveWalletProfile(profile(100));
    await save(letter());
});
afterEach(()=>vi.restoreAllMocks());

describe('self-funded journeys settle in the actual wallet',()=>{
    it('查到策划进度前关闭自动寄送，旧请求不能发信或把开关打开',async()=>{
        await beginSelfFundedJourney(letter(),jobId);
        await applyVoyageResult({...receipt(0,offer),changeRequest:'再找一家美术馆。'});
        const parent={...(await next())!,sendTravelWishes:true};
        await save(parent);
        vi.spyOn(planner,'readConnection').mockReturnValue({origin:'https://example.org',token:'device'});
        vi.spyOn(planner,'readPlan').mockImplementation(async()=>{
            await save({...parent,sendTravelWishes:false});
            return null;
        });
        const post=vi.spyOn(planner,'postTravelWish');
        await expect(openTravelWish(parent,parent.journey!.experiences[0])).rejects.toThrow('未寄出');
        expect(post).not.toHaveBeenCalled();
        expect((await next())?.sendTravelWishes).toBe(false);
    });
    it('quotes only spendable money when opening a wish and rechecks the frozen original ledger when departing',async()=>{
        await beginSelfFundedJourney(letter(),jobId);
        await applyVoyageResult({...receipt(0,offer),changeRequest:'再找一家美术馆。'});
        vi.spyOn(planner,'readConnection').mockReturnValue({origin:'https://example.org',token:'device'});
        vi.spyOn(planner,'readPlan').mockResolvedValue(null);
        const parent=(await next())!, entry=parent.journey!.experiences[0];
        const origin={id:parent.id,digest,stopIndex:0};
        const newId=await planner.plannerHash(JSON.stringify(['voyage-wish',actor,origin]));
        const post=vi.spyOn(planner,'postTravelWish').mockResolvedValue(await planner.plannerRequestId({id:newId,charId:actor,amendmentOrigin:origin}));
        const child=await openTravelWish(parent,entry);
        expect(post.mock.calls[0][4]).toEqual({budget:70,currency:'CNY'});
        expect(child.proposal).toEqual({budget:70,currency:'CNY'});
        const updated={...child,approvedPlan:letter().approvedPlan!};
        await DB.saveAsset(VOYAGE_INVITE_PREFIX+child.id,JSON.stringify(updated));
        const continuing={...parent,continuedBy:{letterId:child.id,digest,approvedAt:Date.now()}};
        await save(continuing);
        const childJob='c'.repeat(64);
        // The parent still holds 30. A parallel departure cannot spend it twice.
        await expect(beginSelfFundedJourney(updated,childJob)).rejects.toThrow('可用 40 CNY');
        await applyVoyageResult(receipt(1,offer));
        await finishCancelledJourney((await next())!);
        await settleCharExpense({charId:actor,kind:'income',amount:100,note:'稿费'});
        // The wallet has 140 cash, but the original 100 budget has only 40 left.
        await expect(beginSelfFundedJourney(updated,childJob)).rejects.toThrow('可用 40 CNY');
        expect(await holds()).toHaveLength(0);
        const itinerary=updated.approvedPlan.content.itinerary!;
        itinerary.stops=[stop];itinerary.estimatedBudget={amount:35,currency:'CNY'};
        await DB.saveAsset(VOYAGE_INVITE_PREFIX+child.id,JSON.stringify(updated));
        await settleCharExpense({charId:actor,kind:'spend',amount:109,note:'生活费'});
        await expect(beginSelfFundedJourney(updated,childJob)).rejects.toThrow('可用 31 CNY');
        await settleCharExpense({charId:actor,kind:'income',amount:4,note:'稿费'});
        await beginSelfFundedJourney(updated,childJob);
        expect(await cash()).toBe(0); expect((await holds())[0].balance).toBe(35);
    });
    it('stores each souvenir once when the home exists or is first created, keeping meals out of inventory',async()=>{
        const gift=letter();delete gift.proposal;
        const lunch = {...offer,kind:'consumable' as const,label:'午餐'};
        gift.approvedPlan!.content.itinerary!.stops.push({...stop,offers:[lunch]});
        gift.journey={jobId,registeredAt:1,status:'traveling',experiences:[]};
        await save(gift);
        await applyVoyageResult(receipt(0,offer));
        const first=(await next())!.journey!.experiences[0];
        expect(first.purchase).toMatchObject({storage:'luggage',charged:0});
        expect(await DB.getHomeProfile(actor)).toBeNull();
        await expect(receiveVoyageSouvenirs(actor,{letterId:id,experienceId:first.id})).rejects.toThrow('建立栖居档案');
        const freshHome={charId:actor,generatedAt:1,rooms:[],supplies:[]};
        await Promise.all([receiveVoyageSouvenirs(actor,{newHome:freshHome}),receiveVoyageSouvenirs(actor,{newHome:freshHome})]);
        expect((await next())!.journey!.experiences[0].purchase?.storage).toBe('home');
        await applyVoyageResult(receipt(1,offer));
        await applyVoyageResult(receipt(1,offer));
        await applyVoyageResult({...receipt(2,lunch),action:'visit'});
        await receiveVoyageSouvenirs(actor,{letterId:id,experienceId:first.id});
        const items=(await DB.getHomeProfile(actor))!.rooms.flatMap(room=>room.items);
        expect(items.map(item=>item.id)).toEqual(['voyage/'+jobId+':0','voyage/'+jobId+':1']);
        expect(await cash()).toBe(100);
    });
    it('reserves once and records the historical rate; a return delivered first cannot release in-flight spending money',async()=>{
        const l=letter();
        await Promise.all([beginSelfFundedJourney(l,jobId),beginSelfFundedJourney(l,jobId)]);
        expect(await cash()).toBe(40);
        expect((await holds()).map(a=>a.balance)).toEqual([60]);
        expect(await DB.getWalletTransactions(actor)).toHaveLength(0);
        await settleCharExpense({charId:actor,kind:'income',amount:5,note:'稿费'});
        expect(await applyVoyageResult(receipt(2))).toBe(true);
        expect(await holds()).toHaveLength(1);
        await Promise.all([applyVoyageResult(receipt(0,offer)),applyVoyageResult(receipt(0,offer))]);
        expect((await holds())[0].balance).toBe(30);
        await applyVoyageResult(receipt(1));
        expect(await holds()).toHaveLength(0);
        expect(await cash()).toBe(75);
        expect((await DB.getWalletTransactions(actor)).filter(t=>t.category==='voyage').map(t=>t.amount)).toEqual([-30]);
        expect((await next())!.journey!.experiences[0].purchase).toMatchObject({amount:600,currency:'JPY',charged:30,walletCurrency:'CNY',
            exchangeRate:0.05,rateDate:'2026-11-29',rateSource:'https://example.org/quote'});
    });
    it('keeps cash and ledger intact when a proposal is unaffordable, and leaves unquoted currencies off the shopping list',async()=>{
        const l=letter();l.proposal!.budget=40;
        expect(()=>planSelfFunding(l)).toThrow('预算');
        l.proposal!.budget=100; l.approvedPlan!.content.itinerary!.exchangeRates=[];
        expect(quoteVoyageOffer(l,offer,'CNY')).toBeUndefined();
        expect(planSelfFunding(l).stops[0].offers).toEqual([]);
        await DB.saveWalletProfile(profile(20));
        await save(l);
        await expect(beginSelfFundedJourney(l,jobId)).rejects.toThrow('零钱不足');
        expect(await cash()).toBe(20);
        expect((await next())?.journey).toBeUndefined();
    });
    it('登记准备期间撤回授权不会重新扣留旅费',async()=>{
        const pending={...letter(),journeyConsent:true};
        await save({...pending,journeyConsent:false});
        await expect(beginSelfFundedJourney(pending,jobId)).rejects.toThrow('已更新');
        expect(await holds()).toHaveLength(0);
        expect((await next())?.journey).toBeUndefined();
    });
    it('a cancelled journey refunds its remaining hold once, after receipts have been applied',async()=>{
        await beginSelfFundedJourney(letter(),jobId);
        await applyVoyageResult(receipt(0,offer));
        await finishCancelledJourney((await next())!);
        await finishCancelledJourney((await next())!);
        expect(await cash()).toBe(70);
        expect(await holds()).toHaveLength(0);
        expect((await next())?.journey?.status).toBe('cancelled');
        expect((await DB.getMessagesByCharId(actor)).filter(m=>m.metadata?.voyageEvent?.kind==='purchase')).toHaveLength(1);
    });
    it('role proposals reuse their source identity and do not create a wallet or spend an estimate',async()=>{
        const a = await proposeSelfFundedTravel(actor,80,'想去赶集。','chat-round',1);
        const b = await proposeSelfFundedTravel(actor,80,'想去赶集。','chat-round',2);
        expect(a).toEqual(b);
        expect(a.proposal).toEqual({budget:80,currency:'CNY'});
        expect(await cash()).toBe(100);
        expect((await DB.getMessagesByCharId(actor,true)).filter(m=>m.metadata?.voyageFunding==='self')).toHaveLength(1);
        await expect(proposeSelfFundedTravel('missing-wallet',80,'想去赶集。','chat-round',1)).rejects.toThrow('钱包档案');
    });
    it('handles a delayed chat spending tag at the time it was sent while preserving independent household charges',async()=>{
        const gift=letter();delete gift.proposal;
        gift.journey={jobId,status:'completed',registeredAt:Date.UTC(2026,10,30),completedAt:Date.UTC(2026,11,3),experiences:[]};
        await save(gift);
        await refreshVoyageLives();
        const send=(raw:string,when:number)=>ChatParser.parseAndExecuteActions(raw,actor,'旅行者',()=>{},undefined,undefined,undefined,when);
        await send('我买了纪念品。[[ACTION:SPEND:30|纸品]]',Date.UTC(2026,11,1,4));
        expect(await cash()).toBe(100);
        await send('续了家里用的服务。[[ACTION:SPEND:8|日常:宽带]]',Date.UTC(2026,11,1,4));
        await send('买了杯茶。[[ACTION:SPEND:10|茶]]',Date.UTC(2026,11,4));
        expect(await cash()).toBe(82);
        expect(await send('想给自己一个周末。[[ACTION:VOYAGE_PROPOSE|50|逛旧书店]]',Date.UTC(2026,11,4))).toBe('想给自己一个周末。');
        expect((await DB.getMessagesByCharId(actor,true)).some(m=>m.metadata?.voyageFunding==='self')).toBe(true);
    });
});
