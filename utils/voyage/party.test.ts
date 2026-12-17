import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import type { CharacterProfile } from '../../types';
import { ContextBuilder } from '../context';
import { DB, openDB } from '../db';
import { createIndependentUserRemap } from '../independentUserRemap';
import { safeFetchJson } from '../safeApi';
import { listInvitations, writeLetter } from './invitations';
import { inviteVoyageCompanion, publicVoyageCompanions } from './party';
import {VOYAGE_INVITE_PREFIX, type TravelInvitation} from './letter';

vi.mock('../context',() => ({ ContextBuilder:{ buildCharacterRequest:vi.fn(async (_params,history) => history) } }));
vi.mock('../memoryPalace/pipeline',() => ({ injectMemoryPalace:vi.fn() }));
vi.mock('../safeApi',async origin => ({ ...await origin<typeof import('../safeApi')>(), safeFetchJson:vi.fn() }));

const host: CharacterProfile = { id:'party-host', name:'甲', description:'', memories:[], avatar:'',systemPrompt:'主人的角色资料' };
const guest: CharacterProfile = { ...host,id:'party-guest',name:'乙',systemPrompt:'受邀方独有资料' };
const day = '2080-10-21', digest = 'c'.repeat(64);
const source: TravelInvitation = { id:'party-test', charId:host.id, occasion:'birthday', note:'仅主邀请可见',sentAt:1,
    reply:{ at:2, decision:'accept', text:'这是原信的私人回信' }, approvedPlan:{ version:5, digest,
        characterFeedback:'只在原邀请里留下的审稿意见',travelDates:{ startDate:day,endDate:day,timeZone:'Asia/Tokyo' },
        content:{destination:'港湾',outline:'去散步',weather:'临近时查天气',alternatives:'室内',sources:[],
            itinerary:{ timeZone:'Asia/Tokyo',stops:[{ day:1,startLocal:'09:00', place:'旧港',durationMinutes:30,
                route:'步行',cost:'免费',placeNotes:'码头',weatherPlan:'室内',scene:'抵达时才看到的猫',choices:['站一会儿','离开'],sourceNumbers:[] }] } } } };
const api = {baseUrl:'https://example.org/api',model:'test',apiKey:'local-fixture'};
const user = { name:'寄信人',bio:'',avatar:'' };
const ask = () => inviteVoyageCompanion(source,host,guest,user,api,new AbortController().signal,{depart:false,vision:false});
const decision = (answer:'accept'|'later'|'decline',text:string) => ({choices:[{message:{content:JSON.stringify({decision:answer,text,...(answer === 'accept' && {startDate:day,endDate:day})})}}]});

beforeEach(async () => {
    vi.stubGlobal('crypto',webcrypto);
    const db = await openDB();
    await new Promise<void>((resolve,reject) => {
        const tx = db.transaction(['characters','messages','assets'],'readwrite');
        tx.objectStore('assets').clear(); tx.objectStore('messages').clear();
        tx.objectStore('characters').put(host); tx.objectStore('characters').put(guest);
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    await writeLetter(source.id,host.id, () => ({letter:source}));
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('confirms identical dates with both people using separate profiles and only publishes names',async () => {
    vi.mocked(safeFetchJson).mockResolvedValueOnce(decision('accept','我愿邀请对方')).mockResolvedValueOnce(decision('accept','这些日期都可以。'));
    expect(await ask()).toBe('accept'); expect(await ask()).toBe('accept'); expect(safeFetchJson).toHaveBeenCalledTimes(2);
    const requests = vi.mocked(ContextBuilder.buildCharacterRequest).mock.calls;
    expect(requests.map(call => call[0].char.id)).toEqual([host.id,guest.id]);
    for (const request of requests) {
        const prompt = JSON.stringify(request[1]);
        expect(request[0].instructions).toContain(day); expect(prompt).toContain('去散步');
        expect(prompt).not.toContain('旧港'); expect(prompt).not.toContain('30 分钟');
        expect(prompt).not.toContain('抵达时才看到的猫'); expect(prompt).not.toContain('私人回信');
    }
    const rows = await listInvitations(), parent = rows.find(row => row.id === source.id)!, child = rows.find(row => row.charId === guest.id)!;
    expect(child.approvedPlan?.digest).toBe(digest); expect(child.approvedPlan?.travelDates).toEqual(parent.approvedPlan?.travelDates);
    expect(child.approvedPlan?.characterFeedback).toBe('这些日期都可以。'); expect(child.journey).toBeUndefined();
    expect(publicVoyageCompanions(parent,rows)).toEqual([guest.name]); expect(publicVoyageCompanions(child,rows)).toEqual([host.name]);
    for (const recipient of [parent,child]) {
        const cards=(await DB.getMessagesByCharId(recipient.charId)).filter(m=>m.metadata?.voyageEvent?.kind==='party');
        expect(cards.map(m=>m.metadata?.voyageEvent?.letterId)).toEqual([recipient.id]);
    }
    expect(JSON.stringify(parent)).not.toContain('这些日期都可以。');
    const remap = createIndependentUserRemap(new Map());
    remap.noteCharacter(host.id); remap.noteCharacter(guest.id); remap.finish();
    const imported = rows.map(letter => JSON.parse(remap.row('assets',{
        id:VOYAGE_INVITE_PREFIX + letter.id,data:JSON.stringify(letter),
    }).data) as TravelInvitation);
    const importedHost = imported.find(r => r.charId === remap.newId(host.id))!;
    const importedGuest = imported.find(r => r.charId === remap.newId(guest.id))!;
    expect(importedHost.partyOffers).toHaveProperty(remap.newId(guest.id)!);
    expect(importedGuest.partyOrigin).toMatchObject({id:importedHost.id,charId:importedHost.charId});
    expect(publicVoyageCompanions(importedGuest,imported)).toEqual([host.name]);
});

it('stops at the host’s refusal without telling the other character',async () => {
    vi.mocked(safeFetchJson).mockResolvedValueOnce(decision('decline','这次想自己旅行。'));
    expect(await ask()).toBe('decline'); expect(await ask()).toBe('decline');
    expect(safeFetchJson).toHaveBeenCalledTimes(1); expect(await listInvitations()).toHaveLength(1);
});

it('does not promote an acceptance with different or missing dates',async () => {
    vi.mocked(safeFetchJson).mockResolvedValueOnce(decision('accept','想同行')).mockResolvedValueOnce({
        choices:[{message:{content:JSON.stringify({ decision:'accept',text:'好。',startDate:day,endDate:'2080-11-01' })}}],
    });
    await expect(ask()).rejects.toThrow('相同的起止日期');
    const target = (await listInvitations()).find(row => row.charId === guest.id)!;
    expect(target.reply).toBeUndefined(); expect(target.approvedPlan).toBeUndefined();
});

it('retains a delayed guest decision without granting it an itinerary or leaking private feedback to the host',async () => {
    vi.mocked(safeFetchJson).mockResolvedValueOnce(decision('accept','想问问对方')).mockResolvedValueOnce(decision('later','我还要看假期。'));
    expect(await ask()).toBe('later');
    const rows = await listInvitations(), child = rows.find(row => row.charId === guest.id)!;
    expect(child.reply?.decision).toBe('later'); expect(child.approvedPlan).toBeUndefined();
    expect(publicVoyageCompanions(source,rows)).toEqual([]);
    vi.mocked(safeFetchJson).mockResolvedValueOnce(decision('accept','已经排得开了。'));
    expect(await ask()).toBe('accept'); expect(safeFetchJson).toHaveBeenCalledTimes(3);
});
