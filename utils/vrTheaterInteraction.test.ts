// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import TheaterPanel from '../apps/theater/TheaterPanel';
import { DB } from './db';
import { handleLocalBack } from './localBackHandlers';
import { MODAL_OPEN_ATTR } from './modalOpenMarker';
import type { VRScript } from '../types';

vi.mock('../context/OSContext', () => ({ useOS: () => ({ characters: [], groups: [], userProfile: { name: '我' } }) }));
vi.mock('../components/Like520Event', () => ({ CreatorIframe: () => null }));
const resolveApi = vi.hoisted(() => vi.fn());
vi.mock('./vrWorld/theater', async original => ({ ...await original<typeof import('./vrWorld/theater')>(), charActorCount: () => 0, resolveTheaterApi: resolveApi }));
vi.mock('./vrWorld/npcRoll', () => ({}));
vi.mock('./vrWorld/chibi', () => ({}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const script: VRScript = {
    id: 'one', title: '渡口', logline: '过河', roles: [{ name: '船夫', persona: '沉默' }],
    body: '开船了', authorId: 'user', authorName: '我', source: 'user', createdAt: 1,
};
let root: ReturnType<typeof createRoot> | undefined;
const toast = vi.fn();
afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    document.body.replaceChildren();
    toast.mockClear();
    vi.restoreAllMocks();
});

it('请求成功后事务中止，投稿和删除都拒绝并回滚，重试只留一份', async () => {
    await DB.getVRScripts();
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value) {
        const request = put.call(this, value);
        request.onsuccess = () => this.transaction.abort();
        return request;
    });
    await expect(DB.saveVRScript(script)).rejects.toThrow('saveVRScript aborted');
    expect(await DB.getVRScripts()).toEqual([]);
    await DB.saveVRScript(script);
    const remove = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key) {
        const request = remove.call(this, key);
        request.onsuccess = () => this.transaction.abort();
        return request;
    });
    await expect(DB.deleteVRScript(script.id)).rejects.toThrow('deleteVRScript aborted');
    expect(await DB.getVRScripts()).toEqual([script]);
    await DB.deleteVRScript(script.id);
    expect(await DB.getVRScripts()).toEqual([]);
});

async function mount(rows: VRScript[] = []) {
    const read = vi.spyOn(DB, 'getVRScripts').mockResolvedValue(rows);
    vi.spyOn(DB, 'getVRStagedPlays').mockResolvedValue([]);
    vi.spyOn(DB, 'getEmojis').mockResolvedValue([]);
    vi.spyOn(DB, 'getEmojiCategories').mockResolvedValue([]);
    vi.spyOn(DB, 'getVRPresets').mockResolvedValue([]);
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root!.render(React.createElement(TheaterPanel, { addToast: toast })));
    return read;
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent!.trim() === text || (text === '渡口' && b.textContent!.includes(text)))!;
const click = async (text: string) => act(async () => button(text).click());
const back = async () => act(async () => { expect(handleLocalBack()).toBe(true); });
const fields = () => Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[placeholder], textarea'));
const values = ['渡口', '过河', '船夫|沉默', '开船了'];
async function write() {
    await click('我来写');
    act(() => fields().forEach((field, i) => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, values[i]);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }));
}

it('手写返回先确认，二次返回仅取消确认，放弃后才恢复悬浮球和房间返回', async () => {
    await mount();
    await write();
    await back();
    expect(button('继续写')).toBeDefined();
    await back();
    expect(fields().map(f => f.value)).toEqual(values);
    expect(document.documentElement.hasAttribute(MODAL_OPEN_ATTR)).toBe(true);
    await click('取消');
    await click('放弃');
    expect(document.documentElement.hasAttribute(MODAL_OPEN_ATTR)).toBe(false);
    expect(handleLocalBack()).toBe(false);
    await click('我来写');
    expect(fields().every(f => !f.value)).toBe(true);
});

it('提交中拦截返回，中止保留四项，重试成功即使刷新失败也清稿并显示一份', async () => {
    const read = await mount();
    let abort!: () => void;
    const save = vi.spyOn(DB, 'saveVRScript').mockImplementationOnce(() => new Promise<void>((_, reject) => {
        abort = () => reject(new Error('aborted'));
    })).mockResolvedValue(undefined);
    await write();
    const submit = button('投稿');
    act(() => { submit.click(); submit.click(); });
    expect(save).toHaveBeenCalledOnce();
    expect(button('投稿中…').disabled).toBe(true);
    await back();
    expect(fields().map(f => f.value)).toEqual(values);
    await act(async () => abort());
    expect(fields().map(f => f.value)).toEqual(values);
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('保存失败'), 'error');
    read.mockRejectedValueOnce(new Error('read'));
    await click('投稿');
    expect(save).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenLastCalledWith('已投稿《渡口》，列表刷新失败', 'error');
    expect(document.body.textContent).toContain('1 份剧本');
    await click('我来写');
    expect(fields().every(f => !f.value)).toBe(true);
});

it('同一文件导入中止可重选，成功后选角沿用深色，逐层返回到剧本列表', async () => {
    const read = await mount();
    const save = vi.spyOn(DB, 'saveVRScript').mockRejectedValueOnce(new Error('aborted')).mockResolvedValue(undefined);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['登场角色\n船夫|沉默\n正文\n开船了'], '渡口.txt')] });
    const upload = () => act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await upload();
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('导入失败'), 'error');
    read.mockResolvedValue([script]);
    await upload();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'upload', title: '渡口', roles: script.roles }));
    await click('渡口');
    await click('编排这出戏');
    expect(document.querySelector('select')!.style.colorScheme).toBe('dark');
    await click('润色剧本');
    await back();
    expect(document.querySelector('select')).not.toBeNull();
    await back();
    expect(button('我来写')).toBeDefined();
    expect(handleLocalBack()).toBe(false);
});

it('代写中可以离开，重新进入不重复请求，结束后保留代写草稿', async () => {
    await mount();
    let finish!: () => void;
    resolveApi.mockImplementationOnce(() => new Promise<null>(resolve => { finish = () => resolve(null); }));
    await click('AI 代写');
    await click('写');
    expect(button('写作中…').disabled).toBe(true);
    await back();
    expect(document.documentElement.hasAttribute(MODAL_OPEN_ATTR)).toBe(false);
    await click('AI 代写');
    expect(button('写作中…').disabled).toBe(true);
    await act(async () => finish());
    expect(button('写').disabled).toBe(false);
    await back();
    expect(document.documentElement.hasAttribute(MODAL_OPEN_ATTR)).toBe(false);
    expect(handleLocalBack()).toBe(false);
});

it('删除失败仍在详情，成功刷新失败也不再展示已删除剧本', async () => {
    const read = await mount([script]);
    vi.spyOn(DB, 'deleteVRScript').mockRejectedValueOnce(new Error('aborted')).mockResolvedValue(undefined);
    await click('渡口');
    const remove = async () => {
        await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="删除剧本"]')!.click());
        await click('确认删除');
    };
    await remove();
    expect(button('编排这出戏')).toBeDefined();
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('删除剧本失败'), 'error');
    read.mockRejectedValueOnce(new Error('read'));
    await remove();
    expect(toast).toHaveBeenLastCalledWith('已删除，列表刷新失败', 'error');
    expect(document.body.textContent).not.toContain('渡口');
});
