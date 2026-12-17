// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import JobHuntApp from '../apps/JobHuntApp';
import { initialPlans } from './jobPlans';

const os = vi.hoisted(() => ({
    activeCharacterId: 'c', apiPresets:[], characters: [{id:'c', name:'老师'}],
    addToast: vi.fn(), userProfile: {name:'同学'}, apiConfig: {baseUrl:'https://invalid.example/v1',apiKey:'mock',model:'mock'},
    profile:vi.fn(), answer:vi.fn(), persist:vi.fn(), saveJobSession:vi.fn(), openCallWithChar:vi.fn(), commitJobReview:vi.fn(),
    registerBackHandler: vi.fn((_fn: () => boolean) => () => {}),
}));
vi.mock('../context/OSContext', () => ({useOS: () => os}));
vi.mock('./db', () => ({DB: {
    getJobPlans: async () => initialPlans(),
    updatePractice:os.persist, saveJobSession:os.saveJobSession, commitJobReview:os.commitJobReview,
    getJobInbox: async () => [119,128].map(message=>({id:'source/'+message,role:'c',message,kind:'text',received:1,position:message===119?'position':'other'})),
    getJobPositions: async () => [{id:'position', title:'策划', code:'A', submittedResumeId:'r', stage:'applied', updatedAt:1, createdAt:1, timeline:[]}],
    getJobNotes: async () => ['笔试复盘','手工解绑'].map((title,i)=>({title,id:title,positionId:'position',positionIds:i?[]:undefined,createdAt:1,kind:'note',content:'练习内容',charId:'c'})),
    getJobResumes: async () => [{id:'r',name:'投递版',rawText:'这份是策划简历',sourceFormat:'txt',createdAt:1}],saveJobProfile:os.profile,
    getJobProfile: async () => null,
    getJobSessions: async () => ['一号练习','二号练习'].map(title => ({
        title, id:title, positionId:title==='一号练习'?'position':undefined, charId:'c', topic:'interview', messages:[], createdAt:1, updatedAt:1,
    })),
}}));
vi.mock('../components/chat/CharApiHubModal', () => ({default: () => null}));
vi.mock('./speechToText', () => ({isAudioRecordingSupported: () => false}));
vi.mock('./context', () => ({ContextBuilder:{buildCharacterRequest:async (_:unknown,history:unknown[])=>history}}));
vi.mock('./safeApi',async importOriginal=>({...await importOriginal<typeof import('./safeApi')>(),safeFetchJson:os.answer}));
vi.mock('./realtimeContext',()=>({defaultRealtimeConfig:{weatherEnabled:false,newsEnabled:false}}));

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
    vi.clearAllMocks();
    os.persist.mockReset().mockRejectedValue(new Error('练习已删除'));
    os.answer.mockReset();
    localStorage.setItem('os_jobhunt_settings',JSON.stringify({typewriter:false,autoSpeak:'off',autoMemorySync:false}));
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

it('存储写入失败会保持原开关，并允许恢复后正常保存设置', async()=>{
    await click('工作台设置');
    const write = vi.spyOn(Storage.prototype,'setItem').mockImplementationOnce(()=>{throw new Error('quota');});
    try {
        await click('打字机效果');
        expect(button('打字机效果').getAttribute('aria-checked')).toBe('false');
        expect(os.addToast).toHaveBeenCalledWith('设置未保存，请检查本机存储空间','error');
        await click('打字机效果');
        expect(button('打字机效果').getAttribute('aria-checked')).toBe('true');
        expect(JSON.parse(localStorage.getItem('os_jobhunt_settings')!).typewriter).toBe(true);
    } finally {write.mockRestore();}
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

const speak = (content:string) => ({choices:[{message:{content}}]});
it.each([['语音','voice'],['视频','video']])('选%s就用该模式开启面试，不沿用上一次电话，也不开文字会话',async(label,mode)=>{
    await click('开始模拟练习');
    await click(label);
    expect(button(label).getAttribute('aria-pressed')).toBe('true');
    await click('开始练习');
    expect(os.openCallWithChar).toHaveBeenCalledWith(expect.objectContaining({
        mode, charId:'c', sceneLabel:expect.stringContaining(label), practice:expect.objectContaining({planId:'main'}),
        skin:mode==='voice'?'proLight':undefined,
    }));
    expect(os.saveJobSession).not.toHaveBeenCalled();
    expect(os.answer).not.toHaveBeenCalled();
});
it('文字面试一次请求出题，失败不跳题，继续回答不复制，报告只算一次，补存不再付费',async()=>{
    os.persist.mockImplementation(async (base, patch) => ({
        ...base, messages:[...base.messages,patch.message], interview:patch.interview, pendingReview:patch.review,
    }));
    os.answer.mockResolvedValueOnce(speak('["讲讲你的项目","团队怎么协作"]'))
        .mockResolvedValueOnce({choices:[{message:{reasoning_content:'隐藏的草稿',content:'<think>隐藏的过程</think>'}}]})
        .mockResolvedValueOnce(speak('建议给个数字')).mockResolvedValueOnce(speak('例子很好')).mockResolvedValueOnce(speak('最终点评'));
    os.commitJobReview.mockRejectedValueOnce(new Error('磁盘忙')).mockResolvedValueOnce(undefined);
    await click('开始模拟练习');
    await click('文字');
    await click('开始练习');
    expect(document.body.textContent).toContain('讲讲你的项目');
    expect(os.answer).toHaveBeenCalledTimes(1);
    expect(os.answer.mock.calls[0][4]).toMatchObject({appId:'job_hunt',purpose:'面试出题',charId:'c'});
    const input = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
    await fill(input(),'做过游戏');
    await click('发送回答');
    expect(document.body.textContent).not.toMatch(/隐藏|团队怎么协作/);
    expect(document.body.textContent).toContain('第 1 / 2 题');
    await fill(input(),'下一条草稿');
    await click('继续上次回答');
    expect(document.body.textContent?.split('做过游戏')).toHaveLength(2);
    expect(document.body.textContent).toContain('团队怎么协作');
    expect(input().value).toBe('下一条草稿');
    await click('发送回答');
    await click('生成评价报告');
    expect(document.body.textContent).toContain('最终点评');
    await click('补存复盘');
    expect(os.answer).toHaveBeenCalledTimes(5);
    expect(os.commitJobReview).toHaveBeenCalledTimes(2);
    expect(button('生成评价报告')).toBeUndefined();
    expect(os.persist.mock.calls.at(-1)![1].review).toMatchObject({kind:'eval',content:'最终点评'});
});
it('生成的评价写入失败时，补存仍使用同一次结果',async()=>{
    let fail=true;
    os.persist.mockImplementation(async(base,patch)=>{
        if(patch.message?.content==='已计费结果' && fail){fail=false;throw new Error('存储暂忙');}
        return {...base,messages:[...base.messages,patch.message],interview:patch.interview,pendingReview:patch.review};
    });
    os.answer.mockResolvedValueOnce(speak('["第一题"]')).mockResolvedValueOnce(speak('反馈')).mockResolvedValueOnce(speak('已计费结果'));
    await click('开始模拟练习');
    await click('文字');
    await click('开始练习');
    await fill(document.querySelector('textarea')!,'我的回答');
    await click('发送回答');
    await click('生成评价报告');
    expect(os.answer).toHaveBeenCalledTimes(3);
    await click('补存评价');
    expect(document.body.textContent).toContain('已计费结果');
    expect(os.answer).toHaveBeenCalledTimes(3);
});

it('出题接口失败后保留原练习，手动重出不另建记录',async()=>{
    os.persist.mockImplementation(async (base, patch) => ({...base,messages:[patch.message],interview:patch.interview}));
    os.answer.mockResolvedValueOnce(speak('[]')).mockResolvedValueOnce(speak('["怎么拆需求"]'));
    await click('开始模拟练习');
    await click('文字');
    await click('开始练习');
    await click('开始出题');
    expect(document.body.textContent).toContain('怎么拆需求');
    expect(os.saveJobSession).toHaveBeenCalledTimes(1);
    expect(os.answer).toHaveBeenCalledTimes(2);
});

it('从岗位查看原资料、指定的简历版本、练习和笔记，系统返回仍回到原岗位',async()=>{
    await click('岗位');
    await click('查看岗位记录 A 策划');
    const dialog=()=>document.querySelector('[role="dialog"]')!;
    expect(dialog().textContent).toContain('岗位记录');
    expect(dialog().textContent).toContain('投递版');
    expect(dialog().textContent).toContain('#119');
    expect(dialog().textContent).not.toMatch(/二号练习|手工解绑|#128/);
    const inside=(s:string)=>act(async()=>{
        [...dialog().querySelectorAll('button')].find(b=>b.textContent?.includes(s))!.click();
    });
    await inside('查看正文');
    expect(dialog().textContent).toContain('这份是策划简历');
    await inside('一号练习');
    expect(button('返回练习记录')).toBeTruthy();
    await back();
    await inside('笔试复盘');
    expect(document.body.textContent).toContain('笔试复盘');
    await back();
    expect(dialog().textContent).toContain('岗位记录');
    await back();
    expect(dialog()).toBeNull();
    expect(button('查看岗位记录 A 策划')).toBeTruthy();
});

it('竞争力档案只在完成时提交，临时增删后退出可放弃',async()=>{
    await click('编辑');
    const input=()=>document.querySelector<HTMLInputElement>('input[placeholder="加一条竞争点"]')!;
    await fill(input(),'待核实优势');
    await click('加');
    expect(os.profile).not.toHaveBeenCalled();
    await back();
    await click('放弃修改');
    expect(document.body.textContent).not.toContain('待核实优势');
    await click('编辑');
    await fill(input(),'确认的优势');
    await click('保存竞争力档案');
    expect(os.profile).toHaveBeenCalledWith(expect.objectContaining({strengths:[expect.objectContaining({text:'确认的优势'})]}),{expectedUpdatedAt:0});
});
