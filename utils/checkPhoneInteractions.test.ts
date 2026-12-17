// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../types';

const state = vi.hoisted(() => ({
    open: vi.fn(), back: vi.fn(), fetch: vi.fn(), save: vi.fn(), read: vi.fn(), manual: vi.fn(),
    characters: [] as CharacterProfile[],
    registerBackHandler: (back: () => boolean) => {
        state.back.mockImplementation(back);
        return () => { state.back.mockReset(); };
    },
}));

vi.mock('../context/OSContext', () => ({ useOS: () => ({
    characters: state.characters, characterGroups: [], apiPresets: [], userProfile: { name: '用户' },
    apiConfig: { baseUrl: 'https://example.invalid', apiKey: 'mock', model: 'mock' },
    registerBackHandler: state.registerBackHandler, addToast: vi.fn(),
    updateCharacter(id: string, change: (c: CharacterProfile) => Partial<CharacterProfile>) {
        state.characters = state.characters.map(c => c.id === id ? { ...c, ...change(c) } : c);
        render();
    },
}) }));
vi.mock('./appShortcutLaunch', () => ({ useAppShortcut: (_app: unknown, handler: () => void) => state.open.mockImplementation(handler) }));
vi.mock('../apps/PersonaSim', () => ({ default: () => null, generatePersonaScript: vi.fn() }));
vi.mock('./personaSimStore', () => ({ usePersonaSim: () => ({ status: 'idle' }), usePersonaSimDeepLink: () => null, personaSimStore: {} }));
vi.mock('./emotionApply', () => ({ getLastInnerState: () => '' }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('./memoryPalace/pipeline', () => ({ injectMemoryPalace: vi.fn() }));
vi.mock('./chatContextRange', () => ({ loadCharacterContextMessages: async () => [] }));
vi.mock('./context', () => ({ ContextBuilder: { buildCharacterRequest: async () => [] } }));
vi.mock('./db', async importOriginal => {
    const actual = await importOriginal<typeof import('./db')>();
    return { ...actual, DB: { ...actual.DB, getCharacter: state.read, saveMessage: state.save, syncPhoneEvidenceToChat: state.manual } };
});
import CheckPhone from '../apps/CheckPhone';

let root: Root;
let host: HTMLDivElement;
const render = () => root.render(React.createElement(CheckPhone));
const open = (entryId: string, characterId = 'a') => act(async () => { state.open({ entryId, characterId }); });
const back = () => act(async () => { expect(state.back()).toBe(true); });
const labelled = (label: string) => host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
const button = (text: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === text)!;
const click = (node: HTMLElement) => act(async () => node.click());
const archive = () => Array.from(host.querySelectorAll('span')).find(s => s.textContent === '归档甲')!;
const menu = () => act(async () => { archive().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
const toggle = () => click(labelled('同步到私聊'));

beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('fetch', state.fetch);
    state.characters = ['a', 'b'].map(id => ({
        id, name: '机主' + id, avatar: '', phoneState: {
            records: [{ id: 'r', type: 'chat', title: '归档甲', detail: '我: 早上好', timestamp: 100, systemMessageId: 7 }],
            customApps: [{ id: 'demo', name: '便签', icon: '📝', color: '#8b9cff', prompt: '便签内容' }],
        },
    } as CharacterProfile));
    state.read.mockImplementation(async id => state.characters.find(c => c.id === id));
    state.manual.mockResolvedValue({ inserted: true });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => render());
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

async function startRefresh() {
    let resolve!: (response: Response) => void;
    state.fetch.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
    await open('aiagent');
    await click(button('偷看 TA 的AI 助手'));
    expect(state.fetch).toHaveBeenCalled();
    await back();
    return () => act(async () => {
        const content = JSON.stringify(['甲', '乙'].map(title => ({ title, transcript: '我: 你好\n对方: 早上好' })));
        resolve(new Response(JSON.stringify({ choices: [{ message: { content } }] })));
    });
}

it('等待中撤权保留机内记录，不写私聊，归档仍可手动补发', async () => {
    const finish = await startRefresh();
    await toggle();
    await finish();
    expect(state.characters[0].phoneState?.aiAgent?.sessions).toHaveLength(2);
    expect(state.save).not.toHaveBeenCalled();
    await open('chat');
    await menu();
    await click(button('检查并补同步到私聊'));
    expect(state.manual).toHaveBeenCalledWith('a', 'r', '聊天软件');
});

it('关闭后重开不会复活旧请求，新请求仍可同步', async () => {
    const finish = await startRefresh();
    await toggle();
    await toggle();
    await finish();
    expect(state.save).not.toHaveBeenCalled();
    const next = await startRefresh();
    await next();
    expect(state.save).toHaveBeenCalledTimes(2);
});

it('关闭时发起的请求不会因中途开启而补写', async () => {
    await open('home');
    await toggle();
    const finish = await startRefresh();
    await toggle();
    await finish();
    expect(state.save).not.toHaveBeenCalled();
    expect(state.characters[0].phoneState?.aiAgent?.sessions).toHaveLength(2);
});

it('换机主后只查原机主，每张卡前重新核对开关', async () => {
    const finish = await startRefresh();
    await open('home', 'b');
    await toggle();
    state.read.mockResolvedValueOnce(state.characters[0]).mockResolvedValueOnce({ id: 'a', phoneState: { sendToChat: false } });
    await finish();
    expect(state.read.mock.calls).toEqual([['a'], ['a']]);
    expect(state.save).toHaveBeenCalledTimes(1);
    expect(state.save).toHaveBeenCalledWith(expect.objectContaining({ charId: 'a', type: 'phone_card' }));
    expect(state.characters[0].phoneState?.aiAgent?.sessions).toHaveLength(2);
    expect(state.characters[1].phoneState?.aiAgent).toBeUndefined();
});

it.each(['系统', '顶栏'])('%s返回从归档详情回列表，再返回机内桌面', async entry => {
    await open('chat');
    await click(archive());
    expect(button('绑定到联系人')).toBeDefined();
    if (entry === '系统') await back();
    else await click(labelled('返回'));
    expect(archive()).toBeDefined();
    expect(button('绑定到联系人')).toBeUndefined();
    await back();
    expect(labelled('断开连接')).not.toBeNull();
});

it('返回只关闭归档操作菜单或添加联系人弹层', async () => {
    await open('chat');
    await menu();
    expect(button('检查并补同步到私聊')).toBeDefined();
    await back();
    expect(button('检查并补同步到私聊')).toBeUndefined();
    expect(archive()).toBeDefined();
    await open('contacts');
    await click(labelled('添加联系人'));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await back();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(labelled('添加联系人')).not.toBeNull();
});

it('第二屏卸载键常显且可聚焦，取消保留应用，确认才卸载', async () => {
    await open('home');
    const uninstall = labelled('卸载「便签」');
    expect(uninstall.closest('[inert]')).not.toBeNull();
    await click(labelled('我的应用'));
    expect(uninstall.closest('[inert]')).toBeNull();
    expect(uninstall.className).not.toContain('opacity-0');
    uninstall.focus();
    expect(document.activeElement).toBe(uninstall);
    await click(uninstall);
    await click(button('取消'));
    expect(state.characters[0].phoneState?.customApps).toHaveLength(1);
    await click(uninstall);
    await click(button('卸载'));
    expect(state.characters[0].phoneState?.customApps).toHaveLength(0);
});
