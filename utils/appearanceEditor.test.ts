// @vitest-environment jsdom
import React, { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppID } from '../types';
import ScheduleEditor, { ScheduleAppearanceHost } from '../components/schedule/ScheduleAppearanceButton';
import JournalEditor from '../components/journal/JournalAppearanceEditor';
import { ScheduleHomeWidget } from '../components/schedule/ScheduleHomeWidget';
import { clearBeautyLibraryRequest, readBeautyLibraryRequest } from './beautyNavigation';
import { handleLocalBack } from './localBackHandlers';

const os = vi.hoisted(() => ({
    theme: { hue: 260 }, commitTheme: vi.fn(), addToast: vi.fn(), openApp: vi.fn(),
}));
vi.mock('../context/OSContext', () => ({ useOS: () => ({...os, activeApp: AppID.Launcher}), useOSOptional: () => os }));
let root: Root;
let host: HTMLDivElement;
const click = async (element: HTMLElement) => { await act(async () => { element.click(); }); };
const button = (label: string) => Array.from(document.querySelectorAll('button'))
    .find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
const css = () => document.querySelector('textarea')!;
const edit = (value: string) => {
    const field = css();
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    clearBeautyLibraryRequest();
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
});

it.each([
    ['schedule', '日程卡片设置', '日程卡片美化'],
    ['journal', '打开交换日记样式设置', '交换日记美化'],
])('%s 返回、清空和跳去收藏时保留未确认的草稿', async (kind, label, title) => {
    const widget = kind === 'schedule'
        ? h(React.Fragment, null, h(ScheduleAppearanceHost), h(ScheduleEditor))
        : h(JournalEditor, { onStartPreview: vi.fn(), onCancelPreview: vi.fn() });
    await act(async () => root.render(widget));
    await click(button(label));
    expect(document.body.textContent).toContain(title);
    expect(document.documentElement.hasAttribute('data-sully-modal-open')).toBe(true);
    edit('我的草稿');
    act(() => { expect(handleLocalBack()).toBe(true); });
    expect(document.querySelector('dialog')?.textContent).toContain('放弃未保存');
    act(() => { expect(handleLocalBack()).toBe(true); });
    expect(css().value).toBe('我的草稿');
    await click(button('清空 CSS'));
    await click(button('取消'));
    expect(css().value).toBe('我的草稿');
    await click(button('收藏与分享 ›'));
    expect(os.openApp).not.toHaveBeenCalled();
    await click(button('放弃并前往'));
    expect(readBeautyLibraryRequest()).toBe(kind);
    expect(os.openApp).toHaveBeenCalledWith(AppID.Appearance);
    expect(os.commitTheme).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute('data-sully-modal-open')).toBe(false);
    expect(handleLocalBack()).toBe(false);
});

it('日程美化的键盘输入不打开卡片，写入失败保留原稿，保存中禁止重复提交和返回', async () => {
    const onOpen = vi.fn();
    await act(async () => root.render(h(React.Fragment, null, h(ScheduleAppearanceHost), h(ScheduleHomeWidget, { character: null, schedule: null, onOpen }))));
    await click(button('日程卡片设置'));
    for (const key of ['Enter', ' ']) {
        const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        css().dispatchEvent(press);
        expect(press.defaultPrevented).toBe(false);
    }
    await click(document.querySelector<HTMLButtonElement>('button[aria-pressed]:last-child')!);
    await click(button('桌面毛玻璃'));
    os.commitTheme.mockRejectedValueOnce(new Error('空间不足'));
    await click(button('保存并同步'));
    expect(os.addToast).toHaveBeenCalledWith('空间不足', 'error');
    expect(button('桌面毛玻璃').getAttribute('aria-checked')).toBe('true');
    let resolve!: () => void;
    os.commitTheme.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    await click(button('保存并同步'));
    act(() => { expect(handleLocalBack()).toBe(true); });
    await click(button('正在保存'));
    expect(os.commitTheme).toHaveBeenCalledTimes(2);
    expect(document.querySelector('dialog')).toBeNull();
    await act(async () => resolve());
    expect(css()).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
    expect(os.addToast).toHaveBeenCalledWith('日程卡片样式已同步', 'success');
});
