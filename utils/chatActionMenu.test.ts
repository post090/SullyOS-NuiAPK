// @vitest-environment jsdom
import React from 'react';
import { act, Simulate } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatInputArea from '../components/chat/ChatInputArea';
import { defaultActions, type ActionLayout } from './chatActionLayout';
import { handleLocalBack } from './localBackHandlers';
import { DEFAULT_CHAT_INPUT_PREFERENCES, loadChatInputPreferences, saveChatInputPreferences } from './chatInputPreferences';

vi.mock('./analytics', () => ({trackEvent: vi.fn()}));

const nine = [...defaultActions, 'transfer'];
const save = vi.fn((actionLayout: ActionLayout) => {
    saveChatInputPreferences({...DEFAULT_CHAT_INPUT_PREFERENCES, actionLayout});
});
const onPanelAction = vi.fn();
let container: HTMLDivElement;
let root: Root;
type InputProps = React.ComponentProps<typeof ChatInputArea>;
function render(layout: ActionLayout, patch: Partial<InputProps> = {}) {
    act(() => root.render(React.createElement(ChatInputArea, {
        activeCharacterId: 'a', actionMenu: {layout, save}, input: '', setInput: vi.fn(),
        isTyping: false, selectionMode: false, showPanel: 'actions', setShowPanel: vi.fn(),
        onSend: vi.fn(), onDeleteSelected: vi.fn(), selectedCount: 0, emojis: [], onPanelAction,
        onImageSelect: vi.fn(), onToggleVoice: vi.fn(), isSummarizing: false, onReroll: vi.fn(),
        canReroll: false, ...patch,
    })));
}
it('编辑常用功能期间收到其他角色的布局，完成时一并保留', () => {
    render({shared: ['image'], personal: {}});
    tap('编辑'); tap('转账+');
    render({shared: ['image'], personal: {b: ['audio']}});
    tap('完成');
    expect(save).toHaveBeenCalledWith({shared: ['image','transfer'], personal: {b:['audio']}});
});

it('另一个窗口调整同一布局时可取消，写入失败可以直接再试', () => {
    render({shared: ['image'], personal: {}});
    tap('编辑'); tap('转账+');
    render({shared: ['poke'], personal: {}});
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('通用');
    tap('取消');
    expect(save).not.toHaveBeenCalled();
    expect(grid().textContent).toContain('戳一戳');
    const retry = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const layout = {shared:['image'], personal:{}};
    render(layout, {actionMenu: {layout, save: retry}});
    tap('编辑'); tap('转账+'); tap('完成');
    expect(slots()).toContain('转账');
    tap('完成');
    expect(retry).toHaveBeenCalledTimes(2);
    expect(button('编辑')).toBeDefined();
});

const button = (name: string) => Array.from(container.querySelectorAll('button'))
    .find(el => el.textContent === name || el.getAttribute('aria-label') === name)!;
const tap = (name: string) => act(() => button(name).click());
const slots = () => Array.from(container.querySelectorAll('[data-slot]'), el => el.textContent);
const grid = () => container.querySelector<HTMLElement>('.sully-chat-action-page')!;
const back = () => act(() => { expect(handleLocalBack()).toBe(true); });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});
afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

it('移除末页唯一一项后回到前页，可重新添加并跨页交换，保存后读取顺序不丢失', () => {
    render({shared: nine, personal: {}});
    expect(grid().children).toHaveLength(8);
    tap('第 2 页'); tap('编辑');
    expect(slots()).toEqual(['转账']);
    tap('移除转账');
    expect(slots()).toHaveLength(8);
    expect(button('第 2 页')).toBeUndefined();
    tap('转账+');
    expect(slots()).toEqual(['转账']);
    tap('转账'); tap('第 1 页'); tap('相册');
    expect(slots()[0]).toBe('转账');
    expect(save).not.toHaveBeenCalled();
    tap('完成');
    const saved = loadChatInputPreferences().actionLayout!;
    expect(saved.shared).toEqual(['transfer', ...defaultActions.slice(1), 'image']);
    render(saved);
    tap('第 2 页');
    expect(grid().textContent).toBe('相册');
    expect(onPanelAction).not.toHaveBeenCalled();
});

it('通用和角色草稿共用逐步撤销，恢复默认与跟随通用均可撤销，取消还原原页', () => {
    render({shared: ['poke'], personal: {a: nine}});
    tap('第 2 页'); tap('编辑'); tap('跟随通用');
    expect(slots()).toEqual(['戳一戳']);
    tap('通用'); tap('恢复默认');
    expect(slots()).toHaveLength(8);
    tap('撤销');
    expect(slots()).toEqual(['戳一戳']);
    tap('撤销');
    expect(slots()).toEqual(['转账']);
    expect(button('此角色').getAttribute('aria-pressed')).toBe('true');
    expect(button('撤销').disabled).toBe(true);
    tap('移除转账'); tap('取消');
    expect(grid().textContent).toBe('转账');
    expect(save).not.toHaveBeenCalled();
});

it('不可见项不占页、不提供操作，空态可补回入口并保留隐藏配置和其他角色', () => {
    const personal = {b: nine};
    render({shared: ['audio'], personal});
    expect(grid().textContent).toBe('暂无常用功能');
    tap('编辑');
    expect(button('完成').disabled).toBe(true);
    expect(slots()).toEqual([]);
    tap('转账+');
    expect(button('移除转账').disabled).toBe(true);
    expect(button('转账✓').disabled).toBe(true);
    tap('完成');
    expect(save).toHaveBeenCalledWith({shared: ['audio','transfer'], personal});
    render({shared: ['audio', ...defaultActions], personal});
    expect(grid().children).toHaveLength(8);
    expect(button('第 2 页')).toBeUndefined();
});

it('横滑切页不误触功能，末页继续左滑不会越界', () => {
    render({shared: nine, personal: {}});
    const swipeLeft = () => act(() => {
        grid().dispatchEvent(Object.assign(new Event('touchstart', {bubbles: true}), {touches: [{clientX: 120, clientY: 10}]}));
        grid().dispatchEvent(Object.assign(new Event('touchend', {bubbles: true}), {changedTouches: [{clientX: 10, clientY: 12}]}));
    });
    swipeLeft();
    expect(grid().textContent).toBe('转账');
    swipeLeft();
    expect(grid().textContent).toBe('转账');
    act(() => { button('转账').dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1})); });
    expect(onPanelAction).not.toHaveBeenCalled();
});

it('系统返回先清搜索再退编辑，切角色和关闭面板都丢弃草稿与页码', () => {
    const layout = {shared: nine, personal: {b: ['poke']}};
    render(layout);
    tap('编辑'); tap('第 2 页'); tap('移除转账');
    const input = container.querySelector<HTMLInputElement>('[aria-label="搜索功能"]')!;
    act(() => { input.value = '无匹配项'; Simulate.change(input); });
    expect(container.textContent).toContain('未找到功能');
    back();
    expect(input.value).toBe('');
    expect(slots()).toHaveLength(8);
    back();
    tap('第 2 页'); tap('编辑'); tap('移除转账');
    render(layout, {activeCharacterId: 'b'});
    expect(grid().textContent).toBe('戳一戳');
    render(layout);
    expect(grid().children).toHaveLength(8);
    tap('第 2 页'); tap('编辑'); tap('移除转账');
    render(layout, {showPanel: 'none'});
    render(layout);
    expect(grid().children).toHaveLength(8);
    expect(handleLocalBack()).toBe(false);
    expect(save).not.toHaveBeenCalled();
});
