// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorldHomeApp from '../apps/WorldHomeApp';
import { handleLocalBack } from './localBackHandlers';
import { markModalOpen, MODAL_OPEN_ATTR } from './modalOpenMarker';

const { db, toast, track } = vi.hoisted(() => ({
    db: { getWorlds: vi.fn(), getWorldEpisodes: vi.fn(), saveMessage: vi.fn(), saveWorldEpisode: vi.fn() },
    toast: vi.fn(), track: vi.fn(),
}));
vi.mock('./db', () => ({ DB: db }));
vi.mock('./analytics', () => ({ trackEvent: track }));
vi.mock('../context/OSContext', () => ({ useOS: () => ({
    addToast: toast, characters: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }],
}) }));
vi.mock('../components/settings/ApiSlotEditor', () => ({ default: () => null }));
vi.mock('../components/os/ApiConnectionPicker', () => ({ default: () => null }));
vi.mock('../components/os/TokenImg', () => ({ default: () => null }));
vi.mock('../components/character/CharacterGroupFilter', () => ({}));
vi.mock('./apiSlots', () => ({ resolveAuxiliaryApi: () => ({}) }));
vi.mock('./characterApi', () => ({}));
vi.mock('./safeApi', () => ({}));
vi.mock('./vrWorld/chibi', () => ({ getChibi: () => ({}) }));
vi.mock('./worldHome/engine', () => ({ isWorldRunning: () => false, getWorldProgress: () => null }));
vi.mock('./worldHome/scheduler', () => ({}));
vi.mock('./worldHome/chapters', () => ({ SIM_CHAPTER_DAYS: 20, SIM_CHAPTER_CLOCKS: 80, dueChapterClock: () => null, chapterDays: () => ({ passed: 1, left: 19 }) }));
vi.mock('./worldHome/prompts', () => ({
    migrateWorldDaySegs: () => false, isNightWorld: () => false, houseOf: () => null,
    worldTimeLabel: () => '早上', worldTzLabel: () => '',
}));

const worlds = ['一号世界', '二号世界'].map(name => ({
    id: name, name, mode: 'light', storyClock: 1, memberIds: ['a', 'b'], houses: [], npcs: [], relationships: [],
    threads: [{ id: 'dm', kind: 'dm', memberIds: ['a', 'b'],
        messages: [{ id: 'm', fromId: 'b', fromName: '乙', text: '模拟消息', storyTime: '早上' }] }],
}));
const episode = {
    id: 'ep', round: 1, summary: '模拟摘要', storyTime: '第一轮', createdAt: 1,
    beats: ['a', 'b'].map(charId => ({ charId, narrative: '模拟正文', phone: { posts: ['模拟动态'] } })),
};
const focusKey = 'sully-world-home-focus';
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.clearAllMocks();
    db.getWorlds.mockResolvedValue(worlds);
    db.getWorldEpisodes.mockResolvedValue([episode]);
    db.saveMessage.mockResolvedValue(1);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem(focusKey);
    vi.unstubAllGlobals();
});

async function render(launchWorldId?: string, onLaunchConsumed?: () => void) {
    await act(async () => root.render(React.createElement(WorldHomeApp, { embedded: true, launchWorldId, onLaunchConsumed })));
}
function button(label: string) {
    const found = Array.from(document.querySelectorAll('button')).find(b => b.title === label || b.textContent?.includes(label));
    expect(found, label).toBeDefined();
    return found!;
}
async function click(label: string) {
    await act(async () => button(label).click());
}
async function back() {
    await act(async () => { expect(handleLocalBack()).toBe(true); });
}
async function editDraft() {
    const field = host.querySelector('textarea')!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '改过的草稿');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
const marked = () => document.documentElement.hasAttribute(MODAL_OPEN_ATTR);

it('读取失败不消费直达，重试成功只打开一次，返回后不会再次进入', async () => {
    const consumed = vi.fn();
    db.getWorlds.mockRejectedValueOnce(new Error());
    await render('一号世界', consumed);
    expect(host.textContent).toContain('世界列表读取失败');
    expect(host.textContent).not.toContain('创建第一个世界');
    expect(consumed).not.toHaveBeenCalled();
    await click('重试');
    expect(host.textContent).toContain('世界纪事');
    await back();
    await render('一号世界', consumed);
    expect(host.textContent).not.toContain('世界纪事');
    expect(consumed).toHaveBeenCalledTimes(1);
    expect(db.getWorldEpisodes).toHaveBeenCalledTimes(1);
});

it('通知直达在首次失败时保留，恢复后消费，切换世界卸载旧手机', async () => {
    localStorage.setItem(focusKey, '一号世界');
    db.getWorlds.mockRejectedValueOnce(new Error());
    await render();
    expect(localStorage.getItem(focusKey)).toBe('一号世界');
    await click('重试');
    expect(localStorage.getItem(focusKey)).toBeNull();
    await click('甲 的小屋');
    await click('看 TA 的手机');
    await render('二号世界');
    expect(host.textContent).not.toContain('甲 的手机');
    expect(db.getWorldEpisodes).toHaveBeenLastCalledWith('二号世界', 30);
    expect(marked()).toBe(false);
});

it('等待列表时更新直达只处理最新目标，缺失目标不误入其他世界', async () => {
    let finish!: (rows: typeof worlds) => void;
    db.getWorlds.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const consumed = vi.fn();
    await render('一号世界', consumed);
    expect(host.textContent).toContain('正在读取世界');
    expect(host.textContent).not.toContain('创建第一个世界');
    await render('已删除', consumed);
    await act(async () => finish(worlds));
    expect(consumed).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('不存在'), 'error');
    expect(db.getWorldEpisodes).not.toHaveBeenCalled();
});

it('同一条动态延迟写入期间连点、重开手机不重复写，其他机主和世界独立', async () => {
    let finish!: (id: number) => void;
    db.saveMessage.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render('一号世界');
    await click('甲 的小屋');
    await click('看 TA 的手机');
    const send = button('发到聊天');
    await act(async () => { send.click(); send.click(); });
    expect(button('发送中').disabled).toBe(true);
    await back();
    await click('看 TA 的手机');
    expect(button('发送中').disabled).toBe(true);
    expect(db.saveMessage).toHaveBeenCalledTimes(1);
    await back();
    await click('甲 的小屋');
    await click('乙 的小屋');
    await click('看 TA 的手机');
    await click('发到聊天');
    expect(db.saveMessage).toHaveBeenLastCalledWith(expect.objectContaining({ charId: 'b' }));
    await render('二号世界');
    await click('甲 的小屋');
    await click('看 TA 的手机');
    await click('发到聊天');
    await act(async () => finish(2));
    expect(db.saveMessage).toHaveBeenCalledTimes(3);
    expect(button('已发到聊天').disabled).toBe(true);
    expect(track.mock.calls.filter(([name]) => name === '转发角色动态到聊天')).toHaveLength(3);
});

it('转发失败保留原动态并可原地重试', async () => {
    db.saveMessage.mockRejectedValueOnce(new Error());
    await render('一号世界');
    await click('甲 的小屋');
    await click('看 TA 的手机');
    await click('发到聊天');
    expect(toast).toHaveBeenCalledWith('转发失败，请重试', 'error');
    expect(host.textContent).toContain('模拟动态');
    expect(track).not.toHaveBeenCalledWith('转发角色动态到聊天');
    await click('发到聊天');
    expect(button('已发到聊天').disabled).toBe(true);
});

it('逐层撤销删除确认、退出确认、编辑、会话、手机和世界，取消退出保留草稿', async () => {
    await render('一号世界');
    await click('甲 的小屋');
    await click('看 TA 的手机');
    await click('私信');
    await click('模拟消息');
    await act(async () => host.querySelector<HTMLElement>('[role=button]')!.click());
    await editDraft();
    await click('删除');
    await back();
    expect(host.textContent).not.toContain('确认删除');
    await back();
    await click('继续编辑');
    expect(host.querySelector('textarea')?.value).toBe('改过的草稿');
    await back();
    await click('放弃修改');
    expect(host.querySelector('textarea')).toBeNull();
    expect(host.querySelector('[role=button]')).not.toBeNull();
    expect(marked()).toBe(true);
    await back();
    expect(host.querySelector('[role=button]')).toBeNull();
    expect(host.textContent).toContain('甲 的手机');
    await back();
    expect(marked()).toBe(false);
    expect(host.textContent).toContain('世界纪事');
    await back();
    expect(handleLocalBack()).toBe(false);
});

it('纪事编辑返回先确认，取消保留草稿，保存失败仍可编辑', async () => {
    await render('一号世界');
    await click('第一轮');
    await click('编辑摘要');
    await editDraft();
    await back();
    expect(document.body.textContent).toContain('继续编辑');
    await back();
    expect(host.querySelector('textarea')?.value).toBe('改过的草稿');
    db.saveWorldEpisode.mockRejectedValueOnce(new Error());
    await click('保存');
    expect(host.querySelector('textarea')?.value).toBe('改过的草稿');
    expect(marked()).toBe(true);
    await back();
    await click('放弃修改');
    expect(marked()).toBe(false);
    expect(host.textContent).toContain('世界纪事');
});

it('列表读空才显示创建入口，家园接口弹层嵌套时最后一层关闭才释放双球标记', async () => {
    db.getWorlds.mockResolvedValueOnce([]);
    await render();
    expect(host.textContent).toContain('创建第一个世界');
    await click('家园 API 设置');
    expect(marked()).toBe(true);
    const release = markModalOpen();
    release();
    release();
    expect(marked()).toBe(true);
    await back();
    expect(marked()).toBe(false);
});
