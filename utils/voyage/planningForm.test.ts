// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createHash, webcrypto } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import VoyagePlanning from '../../apps/VoyagePlanning';
import { VoyageCharacterSettings } from '../../apps/VoyageContextFields';
import { makeConnection, readConnection, rememberConnection } from './planner';
import { SESSION_SPACE_ID } from '../userSpaces';
import { DB, openDB } from '../db';
import { companionBrief, VOYAGE_CONTEXT_PREFIX, type TravelInvitation, type TripDraft } from './letter';
import type { CharacterProfile } from '../../types';
import * as invitations from './invitations';
import * as characterReview from './characterReview';
import * as cloudJourney from './cloudJourney';
import type { PlannerRequest } from './planner';

async function storeAcceptedLetter(letter:TravelInvitation) {
    const db = await openDB();
    await new Promise<void>((resolve,reject) => {
        const tx = db.transaction('characters','readwrite');
        tx.objectStore('characters').put({id:letter.charId});
        tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    await invitations.writeLetter(letter.id,letter.charId,() => ({letter}));
}

it('keeps a verified pairing through a cold session and a failed sync, and only asks again after an authentication rejection', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('crypto', webcrypto);
    const actor = { id:'pairing-reader',systemPrompt:'' };
    const letter:TravelInvitation = { id:'pairing-invite',charId:actor.id,occasion:'gift',note:'',sentAt:1,reply:{decision:'accept',text:'沿海散步',at:2} };
    const paired = makeConnection('https://planner.example.org','s'.repeat(44));
    rememberConnection(null);
    const legacyKey = 'voyage/planner/' + SESSION_SPACE_ID;
    sessionStorage.setItem(legacyKey,JSON.stringify(paired));
    expect(readConnection()).toEqual(paired);
    expect(sessionStorage.getItem(legacyKey)).toBeNull();
    sessionStorage.clear();
    expect(readConnection()).toEqual(paired);
    let status = 503, serviceRejection = false;
    const fetcher = vi.fn(async (url:string) => url.endsWith('/status')
        ? Response.json(status === 200 ? {subscriptions:1,requireCharacterReview:true} : {error:serviceRejection ? '设备配对码无效' : 'gateway unavailable'}, {status})
        : new Response(null,{status:503}));
    vi.stubGlobal('fetch',fetcher);
    const host = document.createElement('div'), root = createRoot(host);
    const refresh = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === '刷新')!;
    try {
        await act(async () => root.render(React.createElement(VoyagePlanning,{actor,letter})));
        await vi.waitFor(() => expect(host.querySelector('[role=alert]')).not.toBeNull());
        expect(host.querySelector('input[type=password]')).toBeNull();
        expect(readConnection()).toEqual(paired);
        status=200;
        await act(async () => refresh().click());
        expect(readConnection()).toEqual(paired);
        expect(host.querySelector('input[type=password]')).toBeNull();
        status=401;
        await act(async () => refresh().click());
        expect(readConnection()).toEqual(paired);
        expect(host.querySelector('input[type=password]')).toBeNull();
        serviceRejection=true;
        await act(async () => refresh().click());
        await vi.waitFor(() => expect(host.querySelector('input[type=password]')).not.toBeNull());
        expect(host.querySelector<HTMLInputElement>('input[type=url]')?.value).toBe(paired.origin);
        expect(readConnection()).toBeNull();
        expect(host.querySelector('[role=alert]')?.textContent).toContain('配对已失效');
    } finally { await act(async () => root.unmount()); rememberConnection(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it('keeps notes with their recipient and sends exactly the preview only on submission', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('crypto', webcrypto);
    const settings = new Map<string, string>();
    vi.spyOn(DB, 'getAsset').mockImplementation(async key => settings.get(key) ?? null);
    vi.spyOn(DB, 'saveAsset').mockImplementation(async (key, text) => { settings.set(key, text); });
    const connection = makeConnection('https://planner.example.org', 'd'.repeat(43));
    const submissions: string[] = [];
    const fetcher = vi.fn(async (url: string, options: RequestInit) => {
        if (url.endsWith('/status')) return Response.json({ subscriptions: 1, chatReviewAvailable: true, characterReference: true, requireCharacterReview: true });
        if (options.method === 'GET') return new Response(null, { status: 404 });
        const body = String(options.body);
        submissions.push(body);
        return Response.json({ ...JSON.parse(body), id: url.split('/').pop(), state: 'requested', draft: null, approvedDraft: null });
    });
    vi.stubGlobal('fetch', fetcher);
    const host = document.createElement('div');
    const root = createRoot(host);
    const attached = { id: 'book-a', title: '旅行背景', content: ' 世界书原文 ' };
    const other = { id: 'book-b', title: '旅行背景', content: '另一位的同名世界书' };
    const disabled = { id: 'book-hidden', title: '已停用条目', content: '停用原文', disable: true };
    const one: CharacterProfile = { id: 'notes-recipient', name: '甲', avatar: '', description: '', memories: [],
        systemPrompt: ' 第一位的原文\n保留换行。', mountedWorldbooks: [attached, disabled] };
    const two: CharacterProfile = { ...one, id: 'other-recipient', name: '乙', systemPrompt: '另一位的主提示词', mountedWorldbooks: [other] };
    let current = one;
    vi.spyOn(DB, 'getCharacter').mockImplementation(async id => id === one.id ? current : id === two.id ? two : undefined);
    settings.set(VOYAGE_CONTEXT_PREFIX + one.id, JSON.stringify({ mode: 'main', prompt: '', extraNote: '',
        worldbookIds: [other.id, disabled.id] }));
    const letter: TravelInvitation = { id:'letter-with-notes', charId:one.id, occasion:'gift', note:'私人邀请',sentAt:1,
        reply:{ at:2, decision:'accept', text:'去散步吧' } };
    await storeAcceptedLetter(letter);
    await storeAcceptedLetter({...letter,id:'next-letter'});
    const setting = (actor: CharacterProfile) => React.createElement(VoyageCharacterSettings, { key: actor.id, actor });
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(el => el.textContent === name);
    async function render(view: React.ReactElement) {
        await act(async () => root.render(view));
        await vi.waitFor(() => expect(host.querySelector('input[type=radio]:checked')).toBeTruthy());
    }
    async function editText(field: HTMLTextAreaElement, value: string) {
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }
    const note = ' 途中可以休息。\n也可以去海边。 ';
    const withoutBook = '【角色主提示词】\n' + one.systemPrompt + '\n\n【附加叮嘱】\n' + note;
    const preview = withoutBook + '\n\n【世界书《旅行背景》】\n' + attached.content;
    try {
        await render(setting(one));
        const mode = (value: string) => host.querySelector<HTMLInputElement>(`input[type=radio][value="${value}"]`)!;
        expect(mode('main').checked).toBe(true);
        const books = host.querySelector<HTMLDetailsElement>('.voyage-attachments details')!;
        expect(books.querySelector('summary')?.textContent).toContain('1 项可选');
        await act(async () => books.querySelector('summary')!.click());
        expect(books.open).toBe(true);
        expect(host.querySelectorAll('[role=checkbox]')).toHaveLength(1);
        expect(host.querySelector('[role=checkbox]')?.getAttribute('aria-checked')).toBe('false');
        await act(async()=>host.querySelector<HTMLButtonElement>('[role=checkbox]')!.click());
        await editText(host.querySelector('textarea')!, note);
        expect(host.querySelector('pre')?.textContent).toBe(preview);
        expect(books.querySelector('summary')?.textContent).toContain('已选 1 项');
        await act(async () => mode('custom').click());
        await editText(host.querySelector('textarea')!, '自定义的出行资料');
        expect(host.querySelector('pre')?.textContent).toBe('【自定义提示词】\n自定义的出行资料\n\n【世界书《旅行背景》】\n' + attached.content);
        await act(async () => mode('none').click());
        expect(host.querySelector('textarea')).toBeNull();
        expect(host.querySelector('pre')?.textContent).toBe('【世界书《旅行背景》】\n' + attached.content);
        await act(async () => mode('main').click());
        expect(host.querySelector('textarea')?.value).toBe(note);
        expect(host.querySelector('pre')?.textContent).toBe(preview);
        expect(button('保存资料')).toBeUndefined();
        await vi.waitFor(() => expect(JSON.parse(settings.get(VOYAGE_CONTEXT_PREFIX + one.id)!).extraNote).toBe(note));
        expect(JSON.parse(settings.get(VOYAGE_CONTEXT_PREFIX + one.id)!).worldbookIds).toEqual([attached.id]);
        await render(setting(two));
        expect(host.querySelector('textarea')!.value).toBe('');
        expect(host.querySelector('[role=checkbox]')?.getAttribute('aria-checked')).toBe('true');
        expect(host.querySelector('pre')?.textContent).toBe('【角色主提示词】\n' + two.systemPrompt + '\n\n【世界书《旅行背景》】\n' + other.content);
        expect(fetcher).not.toHaveBeenCalled();
        rememberConnection(null);
        await render(React.createElement(VoyagePlanning, { letter, actor: one }));
        const help = host.querySelector<HTMLDetailsElement>('.voyage-pairing-help')!;
        await act(async () => help.querySelector('summary')!.click());
        expect(help.open).toBe(true);
        expect(help.textContent).toContain('device-pairing.txt');
        expect(button('连接')?.disabled).toBe(true);
        const inputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        for (const [selector, value] of [['url', connection.origin + '/mcp'], ['password', connection.token]]) {
            const field = host.querySelector<HTMLInputElement>(`input[type=${selector}]`)!;
            await act(async () => {
                inputValue.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        expect(fetcher).not.toHaveBeenCalled();
        await act(async () => button('连接')!.click());
        await vi.waitFor(() => expect(button('发给 Dot')?.disabled).toBe(false));
        expect(submissions).toHaveLength(0);
        expect(host.querySelector('pre')?.textContent).toContain(preview);
        await act(async () => button('发给 Dot')!.click());
        await vi.waitFor(() => expect(submissions).toHaveLength(1));
        expect(fetcher.mock.calls[0][0]).toBe(connection.origin + '/device/status');
        const brief = letter.reply!.text + '\n\n' + companionBrief();
        expect(JSON.parse(submissions[0])).toEqual({ brief: letter.reply!.text + '\n\n' + companionBrief(), referenceText: preview, reviewMode:'chat', requireCharacterReview:true });
        await vi.waitFor(() => expect(host.textContent).toContain('已发送的角色资料'));

        await render(React.createElement(VoyagePlanning, { key: 'next-letter', letter: { ...letter, id: 'next-letter' }, actor: one }));
        expect(host.querySelector('pre')?.textContent).toBe(brief + '\n\n' + preview);
        current = { ...one, mountedWorldbooks: [] };
        await act(async () => button('发给 Dot')!.click());
        await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toContain('核对预览'));
        expect(submissions).toHaveLength(1);
        expect(host.querySelectorAll('[role=checkbox]')).toHaveLength(0);
        expect(host.querySelector('.voyage-attachments summary')?.textContent).toContain('暂无可选');
        expect(host.querySelector('pre')?.textContent).toBe(brief + '\n\n' + withoutBook);
        await act(async () => button('发给 Dot')!.click());
        await vi.waitFor(() => expect(submissions).toHaveLength(2));
        expect(JSON.parse(submissions[1])).toEqual({ brief: letter.reply!.text + '\n\n' + companionBrief(), referenceText: withoutBook, reviewMode: 'chat', requireCharacterReview:true });
        expect(JSON.parse(settings.get(VOYAGE_CONTEXT_PREFIX + one.id)!).worldbookIds).toEqual([]);
        rememberConnection(null);
        const direct = { ...letter, id:'pair-and-submit' };
        await storeAcceptedLetter(direct);
        const assetRead = vi.mocked(DB.getAsset);
        assetRead.mockRejectedValueOnce(new Error('store temporarily busy'));
        await render(React.createElement(VoyagePlanning, { key:direct.id, letter:direct, actor:current }));
        for (const [selector, value] of [['url', connection.origin], ['password', connection.token]]) {
            const field = host.querySelector<HTMLInputElement>(`input[type=${selector}]`)!;
            await act(async () => {
                inputValue.call(field, value);
                field.dispatchEvent(new Event('input', { bubbles:true }));
            });
        }
        await vi.waitFor(() => expect(button('连接并发给 Dot')?.disabled).toBe(false));
        expect(submissions).toHaveLength(2);
        await act(async () => button('连接并发给 Dot')!.click());
        await vi.waitFor(() => expect(submissions).toHaveLength(3));
        expect(JSON.parse(submissions[2])).toEqual(JSON.parse(submissions[1]));
        await vi.waitFor(() => expect(host.textContent).toContain('已发送的角色资料'));
        expect(button('发给 Dot')).toBeUndefined();
    } finally {
        await act(async () => root.unmount());
        rememberConnection(null);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it('opens approved old drafts and shows the practical and on-site details of a new stop to the owner', () => {
    const actor = { id: 'reader', systemPrompt: '' };
    const draft: TripDraft = { version: 1, digest: 'a'.repeat(64), content: { destination: '海边',
        outline: '上午散步', weather: '临近核对', alternatives: '雨天可选展馆', sources: ['https://example.org/harbor'] } };
    const letter: TravelInvitation = { id:'readable', charId:actor.id, occasion:'gift', note:'', sentAt:1 };
    const render = (approvedPlan: TripDraft) => renderToStaticMarkup(React.createElement(VoyagePlanning, { actor,
        letter:{ ...letter, approvedPlan } }));
    expect(render(draft)).toContain('上午散步');
    expect(render(draft)).not.toContain('分站行程');
    const detailed = render({ ...draft, content:{ ...draft.content, itinerary:{ timeZone:'Asia/Shanghai', stops:[{
        day:1, startLocal:'11:20', durationMinutes:30, place:'港口', route:'从车站沿步道到港口', cost:'参观免费',
        weatherPlan:'强风改去展馆', placeNotes:'旧码头的泊位编号', scene:'若有船靠岸，可以听岸边的动静',
        choices:['寻找泊位编号','在长椅上休息'], sourceNumbers:[1],
    }] } } });
    for (const text of ['11:20', '从车站沿步道到港口', '强风改去展馆', '参观免费', '旧码头的泊位编号', '若有船靠岸', '在长椅上休息', 'https://example.org/harbor'])
        expect(detailed).toContain(text);
    expect(detailed).toContain('天气资料');
    expect(detailed).not.toContain('·');
});

it('asks once on an owner-approved version and waits for an explicit second invitation after a later reply', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.stubGlobal('crypto',webcrypto);
    const actor: CharacterProfile = {id:'reviewer',name:'旅人',avatar:'',description:'',systemPrompt:'',memories:[]};
    const props = {actor,letter:{id:'role-flow',charId:actor.id,occasion:'gift' as const,note:'',sentAt:1,
        reply:{at:2,decision:'accept' as const,text:'我愿意'}},
        reviewAs:{actor,user:{name:'同行人',avatar:'',bio:''},config:{baseUrl:'https://model.example.org',apiKey:'example',model:'sample'}}};
    const draft: TripDraft = {version:1,digest:'5'.repeat(64),content:{destination:'城里',outline:'散步',weather:'晴',alternatives:'歇脚',sources:['https://example.org/guide']}};
    await storeAcceptedLetter(props.letter);
    let row: PlannerRequest = {id:'',state:'character_review',reviewMode:'chat',requireCharacterReview:true,brief:'散步',referenceText:'',feedback:null,draft,approvedDraft:null,characterReview:null};
    vi.spyOn(DB,'getAsset').mockResolvedValue(null);
    vi.stubGlobal('fetch',vi.fn(async (url:string) => {
        if (url.endsWith('/status')) return Response.json({subscriptions:1,chatReviewAvailable:true,requireCharacterReview:true});
        row = {...row,id:url.split('/').pop()!};
        return Response.json(row);
    }));
    const review = vi.spyOn(characterReview,'deliverCharacterReview').mockImplementation(async () => {
        row = {...row,state:'character_later',characterReview:{decision:'later',feedback:'等我排好班再来。',version:1}};
        return row;
    });
    rememberConnection(makeConnection('https://planner.example.org','u'.repeat(43)));
    const host = document.createElement('div'), root = createRoot(host);
    const button = (label:string) => Array.from(host.querySelectorAll('button')).find(el => el.textContent === label);
    try {
        await act(async () => root.render(React.createElement(VoyagePlanning,props)));
        await vi.waitFor(() => expect(host.textContent).toContain('等我排好班再来。'));
        expect(review).toHaveBeenCalledTimes(1);
        await act(async () => button('刷新')!.click());
        await vi.waitFor(() => expect(button('再听听角色的想法')?.disabled).toBe(false));
        expect(review).toHaveBeenCalledTimes(1);
        await act(async () => button('再听听角色的想法')!.click());
        await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(2));
    } finally {
        await act(async () => root.unmount());
        rememberConnection(null); vi.restoreAllMocks(); vi.unstubAllGlobals();
    }
});

it('loads reference photos on opening a stop and retains the attribution and source on image failure', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div'), root = createRoot(host);
    const photo = { imageUrl:'https://upload.wikimedia.org/wikipedia/commons/1/12/Quay.jpg', sourceUrl:'https://example.org/works/quay',
        caption:'港区旧码头', credit:'港口档案馆', license:'CC BY 4.0', licenseUrl:'https://creativecommons.org/licenses/by/4.0/' };
    const base = { day:1, startLocal:'09:00', durationMinutes:20, place:'码头', route:'步行', cost:'免费',
        weatherPlan:'雨天走廊', placeNotes:'旧泊位', scene:'看标牌', choices:['散步','休息'], sourceNumbers:[1] };
    const approvedPlan: TripDraft = { version:2, digest:'b'.repeat(64), content:{ destination:'港口', outline:'散步',
        weather:'待查', alternatives:'展馆', sources:['https://example.org/harbor'], itinerary:{ timeZone:'Asia/Shanghai', stops:[
            { ...base, visuals:{photos:[photo]} }, { ...base, visuals:{photos:[],unavailableReason:'展馆没有发布可转载的照片'} },
        ] } } };
    try {
        await act(async () => root.render(React.createElement(VoyagePlanning, { actor:{ id:'photo-reader',systemPrompt:'' },
            letter:{ id:'photo-trip', charId:'photo-reader', occasion:'gift',note:'', sentAt:1, approvedPlan } })));
        expect(host.querySelector('img')).toBeNull();
        const details = host.querySelectorAll('details');
        await act(async () => { for (const item of details) { item.open = true; item.dispatchEvent(new Event('toggle')); } });
        const img = host.querySelector('img')!;
        expect(img.src).toBe('https://commons.wikimedia.org/wiki/Special:Redirect/file/Quay.jpg?width=960');
        expect(img.alt).toBe(photo.caption);
        await act(async () => img.dispatchEvent(new Event('error')));
        expect(host.textContent).toContain('图片暂时无法加载');
        expect(host.textContent).toContain(photo.credit);
        expect(host.textContent).toContain('展馆没有发布可转载的照片');
        const info = host.querySelector<HTMLDetailsElement>('figcaption details')!;
        expect(info.open).toBe(false);
        info.querySelector('summary')!.click();
        expect(info.open).toBe(true);
        expect(Array.from(info.querySelectorAll('a'), a => a.getAttribute('href'))).toEqual([photo.sourceUrl, photo.licenseUrl, photo.imageUrl]);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
    }
});

it.each([false,true])('arranges departure on a dated final approval only with this letter’s consent (%s)', async consent => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.stubGlobal('crypto',webcrypto);
    const actor: CharacterProfile = {id:'ready-role',name:'旅人',avatar:'',description:'',systemPrompt:'',memories:[]};
    const user = {name:'收信人',avatar:'',bio:''}, config = {baseUrl:'https://example.org/v1',model:'example',apiKey:'fixture'};
    const letter:TravelInvitation = {id:'consent-form',charId:actor.id,occasion:'gift',sentAt:1,note:'',
        reply:{decision:'accept',text:'愿意',at:2},journeyConsent:consent};
    const approved: TripDraft = {version:1,digest:'e'.repeat(64),travelDates:{startDate:'2080-11-01',endDate:'2080-11-01',timeZone:'Asia/Tokyo'},
        content:{destination:'小镇',outline:'散步',weather:'留意天气',alternatives:'休息',sources:['https://example.org/walk'],
            itinerary:{timeZone:'Asia/Tokyo',stops:[{day:1,startLocal:'10:00',durationMinutes:40,place:'河畔',route:'步行',cost:'免费',weatherPlan:'下雨改在亭内',
                placeNotes:'河湾',scene:'桥头飘来花香',choices:['散步','歇脚'],sourceNumbers:[1]}]}}};
    const saved = {...letter,approvedPlan:approved};
    await storeAcceptedLetter(letter);
    vi.spyOn(invitations,'saveApprovedPlan').mockResolvedValue(saved);
    const register = vi.spyOn(cloudJourney,'registerJourney').mockResolvedValue(saved);
    vi.stubGlobal('fetch',vi.fn(async (url:string) => url.endsWith('/status')
        ? Response.json({subscriptions:1,requireCharacterReview:true})
        : Response.json({id:url.split('/').pop(),state:'approved',brief:'小镇',draft:approved,approvedDraft:approved,requireCharacterReview:true,
            characterReview:{version:approved.version,decision:'approve',feedback:'已经约好。',startDate:'2080-11-01',endDate:'2080-11-01'}})));
    rememberConnection(makeConnection('https://planner.example.org','p'.repeat(43)));
    const host = document.createElement('div'), root = createRoot(host);
    try {
        await act(async () => root.render(React.createElement(VoyagePlanning,{letter,actor,reviewAs:{actor,user,config}})));
        await vi.waitFor(() => expect(host.querySelector('.voyage-plan')).not.toBeNull());
        if (consent) expect(register).toHaveBeenCalledWith(saved,actor,user,config);
        else expect(register).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); rememberConnection(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it('refreshes an incomplete cached approval on open while a complete old text approval stays offline', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('crypto', webcrypto);
    const host = document.createElement('div'), root = createRoot(host);
    const content = { destination:'海港', outline:'步行', weather:'待查', alternatives:'休息', sources:['https://example.org/quay'] };
    const signed = (text: TripDraft['content']) => ({ version:1, digest:createHash('sha256').update(JSON.stringify(text)).digest('hex'), content:text });
    const full = signed(content);
    let remote: TripDraft = full;
    const actor = { id:'older-reader',systemPrompt:'' };
    const letter: TravelInvitation = { id:'older-snapshot', charId:actor.id, occasion:'gift',note:'',sentAt:1, reply:{at:2,decision:'accept',text:'好'} };
    await storeAcceptedLetter(letter);
    const save = vi.spyOn(invitations, 'saveApprovedPlan').mockResolvedValue({ ...letter, approvedPlan:full });
    const fetcher = vi.fn(async (url:string) => url.endsWith('/status') ? Response.json({subscriptions:1}) :
        Response.json({ id:url.split('/').pop(), brief:'半日', state:'approved', draft:remote, approvedDraft:remote }));
    vi.stubGlobal('fetch', fetcher);
    rememberConnection(makeConnection('https://planner.example.org', 's'.repeat(43)));
    async function show(approvedPlan:TripDraft) {
        await act(async () => root.render(React.createElement(VoyagePlanning, { actor, letter:{...letter,approvedPlan} })));
    }
    try {
        await show(full);
        expect(fetcher).not.toHaveBeenCalled();
        await show({ ...full, content:{ ...content, outline:'旧版保留的文字' } });
        await vi.waitFor(() => expect(save).toHaveBeenCalledWith(letter.id,actor.id,full));
        expect(fetcher).toHaveBeenCalledTimes(2);
        const stop = {day:1,startLocal:'10:00',durationMinutes:45,place:'旧码头',route:'步行',cost:'免费',weatherPlan:'雨天休息',placeNotes:'旧泊位',
            scene:'海风拂过栈桥',choices:['散步','歇脚'],sourceNumbers:[1],visuals:{photos:[],unavailableReason:'未找到有许可的作品'}};
        const modern = {...stop,effort:'gentle' as const,flexibleMinutes:15,availableOn:['2026-12-01']};
        // Simulate the older client's projection while retaining its exact signed version and complete photo coverage.
        const richContent = {...content,itinerary:{timeZone:'Asia/Shanghai',stops:[modern]}};
        const {readItinerary} = await import('./itinerary');
        remote = signed({...richContent,itinerary:readItinerary(richContent.itinerary,1)});
        await show(remote);
        save.mockClear(); fetcher.mockClear();
        await show({...remote,content:{...content,itinerary:{timeZone:'Asia/Shanghai',stops:[stop]}}});
        await vi.waitFor(() => expect(save).toHaveBeenCalledWith(letter.id,actor.id,remote));
        expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
        await act(async () => root.unmount());
        rememberConnection(null);
        vi.restoreAllMocks(); vi.unstubAllGlobals();
    }
});
