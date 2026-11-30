// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DB, openDB } from '../db';
import { createIndependentUserRemap } from '../independentUserRemap';
import { ContextBuilder } from '../context';
import { safeFetchJson } from '../safeApi';
import { VOYAGE_INVITE_PREFIX, type TravelInvitation, type TripDraft } from './letter';
import { listInvitations, saveApprovedPlan, writeLetter } from './invitations';
import { makeConnection, plannerHash, plannerRequestId, rememberConnection, type PlannerRequest } from './planner';
import { askForPlannerReview, checkPlannerInbox, rememberPlannerRow, startPlannerInbox } from './planningInbox';
import { readVoyageReviewSnapshot } from './reviewHistory';
import type { VoyageReviewer } from './characterReview';

vi.mock('../context',() => ({ContextBuilder:{buildCharacterRequest:vi.fn(async (_args,history) => history)}}));
vi.mock('../memoryPalace/pipeline',() => ({injectMemoryPalace:vi.fn()}));
vi.mock('../safeApi',async original => ({ ...await original<typeof import('../safeApi')>(),safeFetchJson:vi.fn() }));
const reviewer:VoyageReviewer = {actor:{id:'walker',name:'旅人',avatar:'',description:'',systemPrompt:'',memories:[]},
    user:{name:'收信人',avatar:'',bio:''},config:{baseUrl:'https://model.example.org/v1',apiKey:'fixture',model:'fixture'}};
const letter:TravelInvitation = {id:'harbor-letter',charId:reviewer.actor.id,note:'去散步',sentAt:1,occasion:'gift',
    reply:{decision:'accept',text:'我想去',at:2}};
const connection = makeConnection('https://planner.example.org','f'.repeat(43));
const signal = () => new AbortController().signal;
const find = (id:string) => id === reviewer.actor.id ? reviewer : undefined;
const draft:TripDraft = {version:1,digest:'e'.repeat(64),content:{destination:'海港',outline:'散步',weather:'有风',alternatives:'进馆',
    sources:['https://example.org/harbor'],itinerary:{timeZone:'Asia/Tokyo',stops:[{day:1,startLocal:'09:30',durationMinutes:45,place:'码头',
        route:'步行',cost:'免费',weatherPlan:'下雨进馆',placeNotes:'历史展牌',scene:'码头上的橘色救生圈',choices:['看船','休息'],sourceNumbers:[1]}]}}};
let row:PlannerRequest;
let hash:string;
const reviewReply = {choices:[{message:{content:JSON.stringify({decision:'later',feedback:'我想先问问假期。'})}}]};

beforeEach(async () => {
    vi.stubGlobal('crypto',webcrypto);
    hash = await plannerHash(connection.origin);
    row = {id:await plannerRequestId(letter),state:'character_review',brief:'散步',referenceText:'',draft,approvedDraft:null,
        reviewMode:'chat',requireCharacterReview:true,characterReview:null,feedback:null};
    const db = await openDB();
    await new Promise<void>((resolve,reject) => {
        const tx = db.transaction(['characters','assets','messages'],'readwrite');
        tx.objectStore('characters').put(reviewer.actor);
        tx.objectStore('assets').clear(); tx.objectStore('messages').clear();
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    await writeLetter(letter.id,letter.charId,()=>({letter}));
    rememberConnection(connection);
    vi.stubGlobal('fetch',vi.fn(async (_url:string,options:RequestInit) => {
        if (options.method === 'POST') row = {...row,state:'character_later',characterReview:JSON.parse(String(options.body))};
        return Response.json(row);
    }));
});
afterEach(() => {rememberConnection(null);vi.restoreAllMocks();vi.clearAllMocks();vi.unstubAllGlobals();});

it.each(['applied','missed_connection'] as const)('retries a durable %s handoff with the child request id and exact edition',async kind=>{
    const transfer={version:draft.version,digest:draft.digest,kind};
    const amended={...letter,amendmentOrigin:{id:'parent',digest:'a'.repeat(64),stopIndex:1},planningServiceHash:hash,
        amendmentTransfer:transfer,...(kind==='applied' && {approvedPlan:draft,journey:{jobId:'c'.repeat(64),status:'scheduled' as const,registeredAt:1,experiences:[]}})};
    await writeLetter(amended.id,amended.charId,()=>({letter:amended}));
    const id=await plannerRequestId(amended);
    const nextDraft={...draft,version:2,digest:'d'.repeat(64)};
    if (kind==='missed_connection') {
        // A concurrent GET of the former approval must not schedule it again.
        expect((await saveApprovedPlan(letter.id,letter.charId,draft)).approvedPlan).toBeUndefined();
    }
    const posts:unknown[]=[];
    vi.stubGlobal('fetch',vi.fn(async(url:string,opts:RequestInit)=>{
        if (opts.method==='POST') {
            expect(url).toBe(connection.origin+'/device/requests/'+id+'/transfer');
            posts.push(JSON.parse(String(opts.body)));
            if (posts.length===1) throw new TypeError('offline');
        }
        return Response.json({...row,id,requireCharacterReview:false,draft:kind==='applied'?draft:nextDraft,
            state:kind==='applied'?'approved':'returned',approvedDraft:kind==='applied'?draft:null});
    }));
    expect(await checkPlannerInbox(find,signal())).toBe(true);
    expect((await listInvitations())[0].amendmentTransfer?.delivered).toBeUndefined();
    await checkPlannerInbox(find,signal());
    await checkPlannerInbox(find,signal());
    expect(posts).toEqual(Array(2).fill(kind==='applied'
        ? {applied:{version:1,digest:draft.digest}} : {unavailable:{kind,version:1,digest:draft.digest}}));
    expect((await listInvitations())[0].amendmentTransfer?.delivered).toBe(true);
    if (kind==='missed_connection') expect((await saveApprovedPlan(letter.id,letter.charId,nextDraft)).approvedPlan?.version).toBe(2);
    expect(safeFetchJson).not.toHaveBeenCalled();
});

it('delivers the human-approved version outside Voyage, leaves one consistent receipt in chat and stops after later', async () => {
    await rememberPlannerRow(letter,hash,row);
    vi.mocked(safeFetchJson).mockResolvedValue(reviewReply);
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    const [saved] = await listInvitations();
    expect(saved.reviewHistory?.map(e=>e.kind)).toEqual(['received','later']);
    const snapshot = await readVoyageReviewSnapshot(letter.id,letter.charId,1,draft.digest);
    expect(snapshot?.roleText).toBe(draft.content.outline);
    expect(snapshot?.draft.content.itinerary?.stops[0].durationMinutes).toBe(45);
    expect(snapshot?.roleText).not.toContain('约 45 分钟');
    expect(snapshot?.roleText).not.toContain(draft.content.itinerary!.stops[0].scene);
    const messages = await DB.getMessagesByCharId(letter.charId);
    expect(messages.map(m=>m.content)).toEqual(saved.reviewHistory?.map(e=>e.text));
    expect(messages.map(m=>m.metadata?.voyageReviewCard)).toEqual(['received','later'].map(kind=>({kind,letterId:letter.id,version:1,digest:draft.digest})));
    vi.mocked(fetch).mockClear();
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    expect(fetch).not.toHaveBeenCalled(); expect(ContextBuilder.buildCharacterRequest).toHaveBeenCalledTimes(1);
});

it('claims a failed version once across the planning page and inbox and lets an explicit retry deliver it',async () => {
    await rememberPlannerRow(letter,hash,row);
    vi.mocked(safeFetchJson).mockRejectedValueOnce(new Error('模型暂不可用')).mockResolvedValueOnce(reviewReply);
    await Promise.allSettled([checkPlannerInbox(find,signal()),askForPlannerReview(connection,hash,row,letter,reviewer,signal(),false)]);
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    await checkPlannerInbox(find,signal());
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    await askForPlannerReview(connection,hash,row,letter,reviewer,signal(),true);
    expect(safeFetchJson).toHaveBeenCalledTimes(2);
    expect((await listInvitations())[0].reviewHistory?.map(event=>event.kind)).toEqual(['received','later']);
});

it('keeps the reply on the way after leaving the page but stops it on disconnect',async () => {
    await rememberPlannerRow(letter,hash,row);
    const page = new AbortController();
    let modelSignal:AbortSignal | undefined;
    let release!:()=>void;
    const waiting = new Promise<void>(resolve => {release=resolve;});
    vi.mocked(safeFetchJson).mockImplementationOnce(async (_url,opts) => {
        modelSignal = opts?.signal ?? undefined;
        await waiting;
        modelSignal?.throwIfAborted();
        return reviewReply;
    });
    const result = askForPlannerReview(connection,hash,row,letter,reviewer,page.signal,false);
    await vi.waitFor(() => expect(modelSignal).toBeDefined());
    page.abort();
    expect(modelSignal!.aborted).toBe(false);
    rememberConnection(null);
    expect(modelSignal!.aborted).toBe(true);
    release();
    await expect(result).rejects.toThrow();
    expect((await listInvitations())[0].reviewHistory).toBeUndefined();
});

it.each([false,true])('resends only a saved reply after a dropped submission, including an explicitly reconsidered plan (%s)',async reconsider => {
    if (reconsider) row = {...row,state:'character_later',characterReview:{version:1,decision:'later',feedback:'等排班后再决定。'}};
    await rememberPlannerRow(letter,hash,row);
    const posts:string[] = [];
    vi.stubGlobal('fetch',vi.fn(async (_url:string,options:RequestInit) => {
        if (options.method === 'POST') {
            posts.push(String(options.body));
            if (posts.length === 1) throw new Error('连接中断');
            row = {...row,state:'character_later',characterReview:JSON.parse(posts[1])};
        }
        return Response.json(row);
    }));
    vi.mocked(safeFetchJson).mockResolvedValue(reviewReply);
    if (reconsider) await expect(askForPlannerReview(connection,hash,row,letter,reviewer,signal(),true)).rejects.toThrow();
    else expect(await checkPlannerInbox(find,signal())).toBe(true);
    expect((await listInvitations())[0].pendingCharacterReview?.feedback).toBe('我想先问问假期。');
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    expect(posts).toHaveLength(2); expect(posts[0]).toBe(posts[1]); expect(safeFetchJson).toHaveBeenCalledTimes(1);
    const [saved] = await listInvitations();
    expect(saved.pendingCharacterReview).toBeUndefined(); expect(saved.reviewHistory?.map(event=>event.kind)).toEqual(['received','later']);
    expect(await checkPlannerInbox(find,signal())).toBe(false); expect(posts).toHaveLength(2);
});

it('leaves the network and timers idle without a matching pending applicant and clears the binding on independent import',async () => {
    const timers = vi.spyOn(globalThis,'setTimeout');
    const stop = startPlannerInbox(find);
    try {
        expect(await checkPlannerInbox(find,signal())).toBe(false);
        expect(timers.mock.calls.some(([,delay])=>delay === 90000)).toBe(false);
        expect(fetch).not.toHaveBeenCalled();
    } finally {stop();}
    await rememberPlannerRow(letter,hash,row);
    vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
    vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    vi.spyOn(navigator,'onLine','get').mockReturnValue(true);
    rememberConnection(makeConnection('https://other.example.org',connection.token));
    expect(await checkPlannerInbox(find,signal())).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    const [saved] = await listInvitations();
    const remap = createIndependentUserRemap(new Map());
    remap.noteCharacter(letter.charId); remap.finish();
    const imported = JSON.parse(remap.row('assets',{id:VOYAGE_INVITE_PREFIX+letter.id,data:JSON.stringify(saved)}).data);
    expect(imported.planningServiceHash).toBeUndefined(); expect(imported.charId).not.toBe(letter.charId);
});
