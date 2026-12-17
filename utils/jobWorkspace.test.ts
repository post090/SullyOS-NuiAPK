// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import JobHuntApp from '../apps/JobHuntApp';
import { initialPlans } from './jobPlans';

const os = vi.hoisted(() => ({
    activeCharacterId: 'c', characters: [{id:'c', name:'老师'}],
    addToast: vi.fn(), userProfile: {name:'同学'}, apiConfig: {},
    registerBackHandler: vi.fn((_fn: () => boolean) => () => {}),
}));
vi.mock('../context/OSContext', () => ({useOS: () => os}));
vi.mock('./db', () => ({DB: {
    getJobPlans: async () => initialPlans(),
    updatePractice: async () => { throw new Error('练习已删除'); },
    getJobInbox: async () => [],
    getJobPositions: async () => [{id:'position', title:'策划', code:'A', stage:'applied', updatedAt:1, createdAt:1, timeline:[]}],
    getJobNotes: async () => [],
    getJobResumes: async () => [],
    getJobProfile: async () => null,
    getJobSessions: async () => ['一号练习','二号练习'].map(title => ({
        title, id:title, charId:'c', topic:'interview', messages:[], createdAt:1, updatedAt:1,
    })),
}}));
vi.mock('../components/chat/CharApiHubModal', () => ({default: () => null}));
vi.mock('./speechToText', () => ({isAudioRecordingSupported: () => false}));
vi.mock('./context', () => ({ContextBuilder: {}}));

const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)!;
const click = (label: string) => act(async () => { button(label).click(); });
const back = () => act(async () => { expect(os.registerBackHandler.mock.calls.at(-1)![0]()).toBe(true); });
const fill = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value')!.set!.call(field,text);
    field.dispatchEvent(new Event('input',{bubbles:true}));
});
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.setItem('os_jobhunt_migrated_v2','1');
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root.render(React.createElement(JobHuntApp)); });
});
afterEach(async () => {
    await act(async () => { root.unmount(); });
    document.body.replaceChildren();
    localStorage.clear();
    vi.unstubAllGlobals();
});

it('岗位删除取消与系统返回都能留下编辑中的内容，确认放弃后新建不会沿用上一个阶段', async () => {
    await click('岗位');
    await act(async () => { [...document.querySelectorAll<HTMLElement>('div,span')].find(el => el.textContent === '策划')!.click(); });
    const title = () => document.querySelector<HTMLInputElement>('input[placeholder="如：前端开发工程师"]')!;
    await fill(title(), '游戏策划');
    const stage = title().parentElement!.nextElementSibling!.querySelector('select')!;
    await act(async () => { stage.selectedIndex = stage.options.length - 1; stage.dispatchEvent(new Event('change',{bubbles:true})); });
    await click('删除这个岗位');
    await click('取消');
    expect(title().value).toBe('游戏策划');
    await back();
    await click('继续编辑');
    expect(title().value).toBe('游戏策划');
    await back();
    await click('放弃修改');
    await click('新建岗位');
    expect(title().value).toBe('');
    expect(title().parentElement!.nextElementSibling!.querySelector('select')!.value).toBe('applied');
    await back();
    expect(title()).toBeNull();
});

it('练习草稿留在原会话，返回先收起加号', async () => {
    const open = (title: string) => act(async () => { button('删除练习' + title).parentElement!.click(); });
    const input = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
    await open('一号练习');
    await fill(input(),'正在写的回答');
    await click('发送回答');
    expect(os.addToast).toHaveBeenCalledWith(expect.stringContaining('练习已删除'), 'error');
    expect(input().value).toBe('正在写的回答');
    await click('更多操作');
    await back();
    expect(input().value).toBe('正在写的回答');
    await back();
    await open('二号练习');
    expect(input().value).toBe('');
    await click('返回练习记录');
    await open('一号练习');
    expect(input().value).toBe('正在写的回答');
});
