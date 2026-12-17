import { afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import type { CharacterProfile } from '../../types';
import { ContextBuilder } from '../context';
import { safeFetchJson } from '../safeApi';
import { deliverCharacterReview, itineraryForCharacter, reconcileCharacterReceipt } from './characterReview';
import * as invitations from './invitations';
import { saveVoyageReviewEvent } from './reviewHistory';
import type { TravelInvitation, TripDraft } from './letter';
import { makeConnection, plannerHash, plannerRequestId, readCharacterDecision, readPlan, type PlannerRequest } from './planner';

vi.mock('../context', () => ({ContextBuilder:{buildCharacterRequest:vi.fn(async (_input, history) => history)}}));
vi.mock('../memoryPalace/pipeline', () => ({injectMemoryPalace:vi.fn()}));
vi.mock('./reviewHistory', () => ({saveVoyageReviewEvent:vi.fn()}));
vi.mock('../safeApi', async origin => ({...await origin<typeof import('../safeApi')>(), safeFetchJson:vi.fn()}));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const actor: CharacterProfile = {id:'traveler', name:'旅客', avatar:'', description:'', memories:[], systemPrompt:'',
    customTimezoneEnabled:true, customTimezone:'America/Los_Angeles'};
const invitation: TravelInvitation = {id:'example-letter', charId:actor.id, note:'慢慢走', occasion:'gift', companion:'offer',
    sentAt:1, reply:{decision:'accept', text:'我想散步', at:2}};
const draft: TripDraft = {version:1, digest:'4'.repeat(64), content:{destination:'东京', outline:'我们沿海边走一段吧。\n\n晚一些，还来得及听潮。', weather:'天气预报',
    alternatives:'秘密备选', sources:['https://example.com/guide'], itinerary:{timeZone:'Asia/Tokyo',stops:[
        {day:1,startLocal:'23:40',place:'海边',durationMinutes:45,effort:'gentle',flexibleMinutes:20,availableOn:['2096-11-30','2096-12-01'],route:'秘密路线',cost:'未知',weatherPlan:'雨天留在室内',placeNotes:'地点资料',
            scene:'店主在门口煎饼',choices:['第一项','第二项'],sourceNumbers:[1]}
    ]}}};
const reviewer = { actor, user:{name:'收件人', bio:'', avatar:''}, config:{baseUrl:'https://model.example.org/v1', model:'fixture', apiKey:'example'} };
const c = makeConnection('https://planner.example.org', 'w'.repeat(43));
const signal = () => new AbortController().signal;
const approval = {decision:'approve',feedback:'想留两个晚上。',startDate:'2096-11-30',endDate:'2096-12-02'};

it('delivers the exact authored letter and keeps date, funding and companion decisions outside it', () => {
    const {prompt,context,todayAtDestination} = itineraryForCharacter(invitation,draft,actor,new Date('2026-11-30T06:30:00Z'));
    expect(todayAtDestination).toBe('2026-11-30');
    expect(prompt).toBe(draft.content.outline);
    for (const visible of ['2 个当地日历日','2026-11-29','2026-11-30','我想散步','想与收件人同行','2096-11-30、2096-12-01']) expect(context).toContain(visible);
    for (const hidden of ['45 分钟','强度轻松','20 分钟','23:40','店主','秘密','example.com','第一项','地点资料','天气预报']) expect(prompt+context).not.toContain(hidden);
    expect(draft.content.itinerary?.stops[0]).toMatchObject({durationMinutes:45,effort:'gentle',flexibleMinutes:20});
});

it('accepts explicit calendar dates only if they cover every stop, including a stop ending the next day', () => {
    expect(readCharacterDecision(approval,draft)).toMatchObject(approval);
    for (const dates of [{startDate:'2026-11-31',endDate:'2026-12-05'},{startDate:'12月1日'},{startDate:'2026-11-30',endDate:'2026-11-30'},
        {startDate:'2026-12-01',endDate:'2026-11-30'}, {startDate:undefined,endDate:undefined}])
        expect(() => readCharacterDecision({...approval,...dates},draft)).toThrow(/日期/);
    expect(readCharacterDecision({...approval, decision:'return'},draft)).toEqual({version:draft.version,digest:draft.digest,decision:'return',feedback:approval.feedback});
});

it('keeps an owner-approved draft pending without dates, and refuses a final receipt for different dates', async () => {
    const id = 'example';
    const row = {id,brief:'简报',state:'character_review',draft,approvedDraft:null,requireCharacterReview:true};
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(row))
        .mockResolvedValueOnce(Response.json({...row,state:'approved',approvedDraft:draft}))
        .mockResolvedValueOnce(Response.json({...row,state:'approved',characterReview:{version:1,...approval},approvedDraft:{...draft,travelDates:{
            startDate:'2096-12-01',endDate:'2096-12-03',timeZone:'Asia/Tokyo'}}}));
    vi.stubGlobal('fetch',fetcher);
    expect((await readPlan(c,id,signal()))?.approvedDraft).toBeNull();
    await expect(readPlan(c,id,signal())).rejects.toThrow(/日期/);
    await expect(readPlan(c,id,signal())).rejects.toThrow(/日期/);
});

it('截断的审阅即使能解析出同意也不能形成回执或发给策划', async () => {
    vi.stubGlobal('crypto',webcrypto);
    const id = await plannerRequestId(invitation);
    const row: PlannerRequest = {id, brief:'简报', referenceText:'', state:'character_review', draft, approvedDraft:null,
        feedback:null, characterReview:null, requireCharacterReview:true, reviewMode:'chat'};
    vi.spyOn(invitations,'listInvitations').mockResolvedValue([invitation]);
    const remember = vi.spyOn(invitations,'rememberCharacterReview');
    vi.mocked(safeFetchJson).mockResolvedValueOnce({choices:[{finish_reason:'length',message:{content:JSON.stringify(approval)}}]});
    const network = vi.fn(async () => Response.json(row));
    vi.stubGlobal('fetch',network);
    await expect(deliverCharacterReview(c,row,invitation,reviewer,signal())).rejects.toThrow('回复被截断');
    expect(remember).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(vi.mocked(safeFetchJson).mock.calls[0][1].body)).max_tokens).toBe(8000);
});

it('uses the character model once across a failed write and sends only its saved review to the planner', async () => {
    vi.stubGlobal('crypto',webcrypto);
    const id = await plannerRequestId(invitation);
    const row: PlannerRequest = {id,brief:'简报',state:'character_review',draft,approvedDraft:null,referenceText:'Dot 的私有资料',previousCharacterFeedback:'请少走一点路',
        feedback:null,characterReview:null,requireCharacterReview:true,reviewMode:'chat'};
    let stored: TravelInvitation = {...invitation};
    vi.spyOn(invitations,'listInvitations').mockImplementation(async () => [stored]);
    vi.spyOn(invitations,'rememberCharacterReview').mockImplementation(async (_id,_charId,pending) => {
        stored = {...stored,pendingCharacterReview:pending};
        return stored;
    });
    vi.spyOn(invitations,'clearCharacterReview').mockImplementation(async () => {
        const {pendingCharacterReview:_receipt, ...remaining} = stored; stored = remaining; return stored;
    });
    vi.mocked(safeFetchJson).mockResolvedValue({choices:[{message:{content:JSON.stringify(approval)}}]});
    const submitted: unknown[] = [];
    vi.stubGlobal('fetch',vi.fn(async (_url:string,init:RequestInit) => {
        if (init.method === 'GET') return Response.json(row);
        submitted.push(JSON.parse(String(init.body)));
        if (submitted.length === 1) return new Response(null,{status:503});
        return Response.json({...row,state:'approved',characterReview:{version:draft.version,...approval},approvedDraft:{...draft,
            travelDates:{startDate:approval.startDate,endDate:approval.endDate,timeZone:'Asia/Tokyo'}}});
    }));
    await expect(deliverCharacterReview(c,row,invitation,reviewer,signal())).rejects.toThrow();
    expect(stored.pendingCharacterReview).toMatchObject({decision:'approve',requestId:id});
    const completed = await deliverCharacterReview(c,row,invitation,reviewer,signal());
    expect(completed.approvedDraft?.travelDates?.endDate).toBe(approval.endDate);
    expect(completed.approvedDraft?.characterFeedback).toBe(approval.feedback);
    expect(stored.pendingCharacterReview).toBeUndefined();
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    expect(ContextBuilder.buildCharacterRequest).toHaveBeenCalledTimes(1);
    const delivered = vi.mocked(ContextBuilder.buildCharacterRequest).mock.calls[0][1] as {content:string}[];
    expect(saveVoyageReviewEvent).toHaveBeenCalledWith(expect.anything(),expect.anything(),'received',expect.any(String),{roleText:delivered[0].content});
    expect(saveVoyageReviewEvent).toHaveBeenCalledWith(expect.anything(),expect.anything(),'approve',approval.feedback,expect.objectContaining(approval));
    expect(JSON.stringify(vi.mocked(ContextBuilder.buildCharacterRequest).mock.lastCall)).not.toContain(row.referenceText);
    expect(JSON.stringify(vi.mocked(ContextBuilder.buildCharacterRequest).mock.lastCall)).toContain('请少走一点路');
    const allowed = {version:draft.version,digest:draft.digest,...approval};
    expect(submitted).toEqual([allowed,allowed]);
});

it('clears an acknowledged offline receipt only for its original service and version on refresh', async () => {
    vi.stubGlobal('crypto',webcrypto);
    const id = await plannerRequestId(invitation);
    const receipt = {...readCharacterDecision(approval,draft), requestId:id, serviceHash:await plannerHash(c.origin)};
    const letter = {...invitation,pendingCharacterReview:receipt};
    const row: PlannerRequest = {id,brief:'简报',state:'approved',draft,approvedDraft:draft,referenceText:'',
        feedback:null,characterReview:receipt,requireCharacterReview:true,reviewMode:'chat'};
    const clear = vi.spyOn(invitations,'clearCharacterReview').mockResolvedValue(invitation);
    await reconcileCharacterReceipt({...c,origin:'https://other.example.org'},row,letter);
    await reconcileCharacterReceipt(c,{...row,id:'another-id'},letter);
    await reconcileCharacterReceipt(c,{...row,state:'character_review',approvedDraft:null},letter);
    expect(clear).not.toHaveBeenCalled();
    await reconcileCharacterReceipt(c,row,letter);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith(invitation.id,actor.id,receipt);
});
