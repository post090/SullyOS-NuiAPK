// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../types';
import { useStoredPreference } from '../hooks/useStoredPreference';
import ListenSongSettings from '../components/chat/ListenSongSettings';
import SegmentedControl from '../components/os/SegmentedControl';
import { createSpaceStorage, SESSION_SPACE_ID } from './userSpaces';
import { CHAT_INPUT_PREFERENCES_KEY as key, loadChatInputPreferences } from './chatInputPreferences';
import { listListenSources } from './songListening';

vi.mock('./songListening', () => ({
    listListenSources: vi.fn(),
    isListenSongEnabled: () => true,
}));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
});

it('输入习惯跟随本空间的写入、其他页面的修改及删除', () => {
    function View() {
        const [prefs] = useStoredPreference(key, loadChatInputPreferences);
        return <div>{prefs.enterToSend ? '发送' : '换行'}</div>;
    }
    const view = createSpaceStorage(localStorage, SESSION_SPACE_ID);
    act(() => root.render(<View />));
    expect(host.textContent).toBe('发送');
    act(() => view.setItem(key, '{"enterToSend":false}'));
    expect(host.textContent).toBe('换行');
    act(() => createSpaceStorage(localStorage, 'u_other').removeItem(key));
    expect(host.textContent).toBe('换行');
    act(() => view.removeItem(key));
    expect(host.textContent).toBe('发送');
    act(() => {
        localStorage.setItem(key, '{"enterToSend":false}');
        window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    expect(host.textContent).toBe('换行');
});

it('读取歌单失败可重试，勾选不清掉当前设备没有的来源，保存失败保留原选择', async () => {
    vi.mocked(listListenSources).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([
        {key:'user:queue', origin:'user', title:'播放列表', label:'播放列表', songs:[]},
    ]);
    const char = {id:'a', listenSongConfig:{sources:['user:remote', 'user:queue']}} as CharacterProfile;
    const change = vi.fn().mockRejectedValueOnce(new Error());
    await act(async () => root.render(<ListenSongSettings char={char} userName="我" onChange={change} />));
    expect(host.querySelector('[role=alert]')?.textContent).toContain('读取失败');
    await act(async () => host.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
    expect(host.textContent).toContain('另有 1 个歌单');
    const pick = host.querySelector<HTMLButtonElement>('[aria-pressed]')!;
    await act(async () => pick.click());
    expect(change).toHaveBeenCalledWith({sources:['user:remote']});
    expect(pick.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('未保存');
});

it('键盘可以在分段控件中跳过禁用项，返回开头和末尾', () => {
    const change = vi.fn();
    act(() => root.render(<SegmentedControl options={[
        {label:'甲',value:'a'}, {label:'乙',value:'b',disabled:true}, {label:'丙',value:'c'},
    ]} value="a" onChange={change} />));
    const buttons = host.querySelectorAll('button');
    expect(Array.from(buttons, b => b.tabIndex)).toEqual([0,-1,-1]);
    const send = (index: number, key: string) => act(() => {
        buttons[index].dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true}));
    });
    send(0, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[2]);
    expect(change).toHaveBeenCalledWith('c');
    send(2, 'Home');
    expect(document.activeElement).toBe(buttons[0]);
    send(0, 'End');
    expect(document.activeElement).toBe(buttons[2]);
});
