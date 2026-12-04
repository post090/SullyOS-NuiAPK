// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VoyageJournal } from '../../components/voyage/VoyageJournal';
import VoyagePhotoAlbum from '../../components/voyage/VoyagePhotoAlbum';
import { JourneyPhoto } from '../../components/voyage/JourneyPhoto';
import ChatMessage from '../../components/chat/MessageItem';
import type { CharacterProfile, ChatTheme, Message } from '../../types';
import * as invitations from './invitations';
import type { TravelInvitation } from './letter';
import type { VoyageExperience, VoyageShareCard } from './journalTypes';
import type { VoyagePhoto } from './photos';
import * as blobs from '../blobRef';

vi.mock('../../context/OSContext', () => ({ useOS: () => ({}) }));
const actor: CharacterProfile = { id:'traveler', name:'旅人', avatar:'', systemPrompt:'', description:'', memories:[] };
const makePhoto = (label: string): VoyagePhoto => ({
    imageUrl:'https://example.org/img/' + label + '.jpg', sourceUrl:'https://example.org/photographer/' + label,
    caption:label, credit:'作者', license:'CC BY', licenseUrl:'https://creativecommons.org/licenses/by/4.0/',
});
const bridge = makePhoto('Bridge'), market = makePhoto('Market'), unused = makePhoto('Unused');
const start = Date.UTC(2026, 11, 1, 0, 40);
const entry: VoyageExperience = { id:'stop-0', stopIndex:0, scheduledAt:start, timestamp:start + 10000, localDate:'2026-12-01',
    action:'stay', delayMinutes:15, place:'河岸', reply:'我把今天的河声留在这一页。', share:{ kind:'photo',caption:'桥给你看。' },
    photo:bridge, photos:[{ photo:market },{ photo:bridge }], purchase:{ name:'纸书签',currency:'JPY',amount:120,charged:0,souvenir:true } };
const skip: VoyageExperience = { ...entry, id:'stop-1', stopIndex:1, place:'回廊', action:'skip',reply:'回廊留给下次。', delayMinutes:undefined,
    photo:undefined, photos:undefined, share:undefined, purchase:undefined };
const stop = { day:1,startLocal:'08:40',durationMinutes:45,place:'河岸',route:'步行',cost:'免费',weatherPlan:'遇雨去室内',placeNotes:'桥边阅读',
    scene:'风掀起河岸的一页纸。',choices:['停留','继续走'],sourceNumbers:[1],visuals:{photos:[bridge,market,unused]} };
const letter: TravelInvitation = {
    id:'trip',charId:actor.id,occasion:'gift',note:'',sentAt:start-1000,
    approvedPlan:{ version:1,digest:'a'.repeat(64),travelDates:{startDate:'2026-12-01',endDate:'2026-12-01',timeZone:'Asia/Tokyo'},
        content:{destination:'河港',outline:'散步',weather:'晴',alternatives:'阅读',sources:['https://example.org/river'],
            itinerary:{timeZone:'Asia/Tokyo',stops:[stop,{...stop,startLocal:'11:00',place:'回廊',scene:'未进入的现场。'}]} }},
    journey:{ jobId:'journey', registeredAt:start - 500, status:'completed',completedAt:start + 100000, experiences:[entry,skip],returnReply:'想念河面的光。' },
};
let host: HTMLDivElement, root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

it('keeps every stop reply in its own entry including unshared choices and keeps the return note', async () => {
    const album = vi.fn();
    await act(async () => root.render(React.createElement(VoyageJournal, { letter, actor, experienceId:skip.id, onAlbum:album })));
    expect(Array.from(host.querySelectorAll('blockquote'), e => e.textContent)).toEqual([entry.reply,skip.reply]);
    expect(host.querySelector('[data-current] h3')?.textContent).toBe(skip.place);
    expect(host.textContent).toContain('风掀起河岸的一页纸。');
    expect(host.textContent).not.toContain('未进入的现场。');
    expect(host.querySelector('.voyage-mail-copy p')?.textContent).toBe(entry.share?.caption);
    expect(host.querySelector('.voyage-receipt')?.textContent).toContain('0（赠礼减免）');
    expect(host.querySelector('.voyage-return-note p')?.textContent).toBe(letter.journey?.returnReply);
    expect(host.textContent).toContain('已归来');
    expect(host.querySelector('img[alt="Unused"]')).toBeNull();
    await act(async () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === '旅行相册')!.click());
    expect(album).toHaveBeenCalledOnce();
});

it('opens only the recipient’s saved photos, credits the work and returns to the actual stop', async () => {
    const open = vi.fn(), choose = vi.fn(), other = { ...letter, id:'other-trip',charId:'unrelated' };
    vi.spyOn(invitations,'listInvitations').mockResolvedValue([other,letter]);
    const render = (tripId?: string, photoKey?: string) => act(async () => root.render(React.createElement(VoyagePhotoAlbum, {
        characterId:actor.id, tripId, photoKey, onTrip:choose, onPhoto:choose, onJournal:open })));
    await render();
    const trip = host.querySelector<HTMLButtonElement>('.voyage-album-trips button')!;
    expect(host.querySelectorAll('.voyage-album-trips button')).toHaveLength(1);
    expect(trip.textContent).toContain('2 张'); trip.click();
    expect(choose).toHaveBeenCalledWith(letter.id);
    await render(letter.id);
    expect(host.querySelector('h3')?.textContent).toBe('2026-12-01');
    expect(Array.from(host.querySelectorAll('img'), img => img.alt)).toEqual(['Market','Bridge']);
    host.querySelector<HTMLButtonElement>('button[aria-label="查看照片 Bridge"]')!.click();
    const key: string = choose.mock.lastCall![0];
    await render(letter.id,key);
    const info = host.querySelector<HTMLDetailsElement>('figcaption details')!;
    expect(info.open).toBe(false);
    info.querySelector('summary')!.click();
    expect(info.open).toBe(true);
    expect(Array.from(info.querySelectorAll('a'), a => a.getAttribute('href'))).toEqual([bridge.sourceUrl,bridge.licenseUrl]);
    host.querySelector<HTMLButtonElement>('figcaption button')!.click();
    expect(open).toHaveBeenCalledWith(letter.id,entry.id);
    await render(other.id); expect(host.querySelector('img')).toBeNull();
});

it('renders assistant mail as a scalloped postcard or a corner-mounted photo and opens its exact entry', async () => {
    const open = vi.fn();
    const bubble = { textColor:'#222222',backgroundColor:'#ffffff',borderRadius:16,opacity:1 };
    const theme: ChatTheme = { id:'paper',name:'测试',type:'preset',user:bubble,ai:bubble };
    const card: VoyageShareCard = { letterId:letter.id, experienceId:entry.id, place:entry.place, localDate:entry.localDate, kind:'postcard' };
    function render(share: VoyageShareCard, role: Message['role'] = 'assistant', selecting = false) {
        const msg: Message = { id:5,charId:actor.id,role,type:'text',content:'从码头给你寄来一封信。',timestamp:start,metadata:{voyageShare:share} };
        return act(async () => root.render(React.createElement(ChatMessage, { msg, isFirstInGroup:true, isLastInGroup:true, activeTheme:theme,
            charAvatar:'', charName:actor.name, userAvatar:'', onLongPress:vi.fn(), onReply:vi.fn(), selectionMode:selecting, isSelected:false,
            onToggleSelect:vi.fn(), onOpenVoyageInvitation:open })));
    }
    await render(card);
    const find = () => host.querySelector<HTMLButtonElement>('button.voyage-share');
    expect(find()?.dataset.kind).toBe('postcard'); expect(find()?.querySelector('.voyage-share-stamp')).not.toBeNull();
    find()!.click(); expect(open).toHaveBeenCalledWith(letter.id,actor.id,entry.id,5);
    await render({ ...card, kind:'photo', photo:bridge });
    expect(find()?.querySelector('img')?.getAttribute('src')).toBe(bridge.imageUrl);
    expect(find()?.textContent).not.toContain(bridge.credit);
    expect(find()?.textContent).not.toContain(bridge.license);
    await act(async () => find()!.querySelector('img')!.dispatchEvent(new Event('error')));
    expect(find()?.textContent).toContain('图片暂不可用'); expect(find()?.textContent).toContain('从码头给你寄来一封信。');
    expect(find()?.textContent).not.toContain(entry.reply);
    await render(card,'assistant',true); expect(find()?.disabled).toBe(true); find()!.click(); expect(open).toHaveBeenCalledOnce();
    await render(card,'user'); expect(find()).toBeNull();
});

it('prefers the saved photo while offline and falls back to the credited URL after a text-only restore', async () => {
    const bytes = new Blob(['test photo'], {type:'image/jpeg'});
    const read = vi.spyOn(blobs,'getBlobForRef').mockResolvedValueOnce(bytes).mockResolvedValue(null);
    const release = vi.fn();
    class TestURL extends URL {
        static createObjectURL = vi.fn(() => 'blob:https://sully.local/cached-photo');
        static revokeObjectURL = release;
    }
    vi.stubGlobal('URL', TestURL);
    const show = (ref: string) => act(async () => root.render(React.createElement(JourneyPhoto, { photo:bridge, photoRef:ref })));
    await show('blobref:one'); expect(read).toHaveBeenCalledWith('blobref:one');
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:https://sully.local/cached-photo');
    await show('blobref:missing'); expect(release).toHaveBeenCalledWith('blob:https://sully.local/cached-photo');
    expect(host.querySelector('img')?.getAttribute('src')).toBe(bridge.imageUrl);
});
