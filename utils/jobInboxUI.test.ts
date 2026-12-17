// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import JobInbox from '../components/chat/JobInbox';
import type {JobSource} from './jobInbox';

const mock=vi.hoisted(()=>({read:vi.fn(),inbox:vi.fn(),retry:vi.fn(),send:vi.fn(),draft:vi.fn()}));
vi.mock('./db',()=>({DB:{getJobInbox:mock.inbox}}));
vi.mock('./jobDocument',()=>({readJobDocument:mock.read}));
vi.mock('../context/OSContext',()=>({useOS:()=>({registerBackHandler:()=>()=>{}})}));
const row=(message:number,issue?:string):JobSource=>({id:'source/'+message,role:'c',planId:'main',kind:'text',message,received:10+message,issue,length:20});
let root:ReturnType<typeof createRoot>;
let rows:JobSource[];
const mount=()=>act(async()=>{root.render(React.createElement(JobInbox,{positions:[],plan:'main',role:'c',send:mock.send,retry:mock.retry,onDraft:mock.draft}));});
const button=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===name)!;
const click=(name:string)=>act(async()=>{button(name).click();});
const files=(...names:string[])=>act(async()=>{
    const input=document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input,'files',{configurable:true,value:names.map(name=>new File(['内容'],name))});
    input.dispatchEvent(new Event('change',{bubbles:true}));
});
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    for(const fn of Object.values(mock))fn.mockReset();
    rows=[];
    mock.inbox.mockImplementation(async()=>rows.slice());
    mock.send.mockImplementation(async()=>{const id=rows.length+1;rows.unshift(row(id));return id;});
    root=createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async()=>{
    await act(async()=>root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});
it('电脑转入的文件只读取一次，未授权不读取，确认前不发送',async()=>{
    const files=[new File(['原文'],'1.txt'),new File(['原文'],'2.pdf')];
    const show=(enabled:boolean)=>act(async()=>{root.render(React.createElement(JobInbox,{
        files,positions:[],plan:'main',role:'c',send:enabled?mock.send:undefined,onDraft:mock.draft
    }));});
    mock.read.mockResolvedValueOnce({rawText:'第一份资料'}).mockResolvedValueOnce({rawText:'第二份资料'});
    await show(false);
    expect(mock.read).not.toHaveBeenCalled();
    await show(true);
    await show(true);
    expect(mock.read.mock.calls.map(c=>c[0])).toEqual(files);
    expect(mock.send).not.toHaveBeenCalled();
    expect([...document.querySelectorAll('textarea')].map(t=>t.value)).toEqual(['第一份资料','第二份资料']);
    await click('只发送正文 2');
    expect(mock.send).toHaveBeenCalledTimes(2);
});
it('旧失败件、新资料和等待人工核对的内容分开，按批或单件整理',async()=>{
    rows=[row(6),{...row(5),review:'review5'},row(4,'缺页'),{...row(3),blocked:'missing'},row(2),{...row(1),duplicateOf:6}];
    await mount();
    await click('整理新资料 2 份');
    await click('只重整未成功的资料 1 份');
    await click('只整理这份');
    expect(mock.retry.mock.calls).toEqual([[[2,6]],[[4]],[[6]]]);
});
it('混合扫描件核对后才发送，第二个文件发送失败，重发只送还没有成功的正文',async()=>{
    mock.read.mockResolvedValueOnce({rawText:'第一份资料',emptyPages:[2]}).mockResolvedValueOnce({rawText:'第二份资料'});
    await mount();
    await files('one.pdf','two.txt');
    expect(document.body.textContent).toContain('第 2 页没读到文字');
    expect(button('发送并整理 1 份').disabled).toBe(true);
    expect(mock.draft).toHaveBeenLastCalledWith(true,false);
    await click('已核对正文');
    mock.send.mockImplementationOnce(async()=>{rows.unshift(row(1));return 1;}).mockRejectedValueOnce(new Error('未发送'));
    await click('发送并整理 2 份');
    expect(mock.retry).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')?.value).toBe('第二份资料');
    await click('收起');
    await click('补发 1 份，整理 2 份');
    expect(mock.send.mock.calls.map(c=>c[0].split('\n').pop())).toEqual(['第一份资料','第二份资料','第二份资料']);
    expect(mock.retry).toHaveBeenCalledWith([1,2]);
    expect(button('整理新资料 2 份')).toBeTruthy();
    expect(mock.draft).toHaveBeenLastCalledWith(false,false);
});
it('中断后改为只发送，下一批不自动重整之前的资料',async()=>{
    mock.read.mockResolvedValue({rawText:'已经核对过的资料'});
    await mount();
    await files('one.txt','two.txt');
    mock.send.mockImplementationOnce(async()=>{rows.unshift(row(1));return 1;}).mockRejectedValueOnce(new Error('未发送'));
    await click('发送并整理 2 份');
    await click('只发送正文 1');
    expect(mock.retry).not.toHaveBeenCalled();
    await files('third.txt');
    await click('发送并整理 1 份');
    expect(mock.retry.mock.calls).toEqual([[[3]]]);
});
it('超过一批的资料只委托一次，编号完整且有序',async()=>{
    mock.read.mockResolvedValue({rawText:'这是一份投递信息'});
    await mount();
    await files(...Array.from({length:13},(_,i)=>i+'.txt'));
    await click('发送并整理 13 份');
    expect(mock.send).toHaveBeenCalledTimes(13);
    expect(mock.retry.mock.calls).toEqual([[Array.from({length:13},(_,i)=>i+1)]]);
});
it('长文件中间一段发送失败，继续只送未发段落，编号不丢',async()=>{
    const text='一'.repeat(15999)+'🎐'+'二'.repeat(16500)+'最后一页';
    mock.read.mockResolvedValue({rawText:text});
    await mount();
    await files('long.txt');
    mock.send.mockImplementationOnce(async()=>{rows.unshift(row(1));return 1;}).mockRejectedValueOnce(new Error('未发送'));
    await click('发送并整理 1 份');
    expect(document.body.textContent).toContain('已发送 1/3 段');
    expect(document.querySelector('textarea')?.disabled).toBe(true);
    await click('补发 1 份，整理 2 份');
    expect(mock.retry.mock.calls).toEqual([[[1,2,3]]]);
    const sent=mock.send.mock.calls.filter((_,i)=>i!==1).map(([text])=>text.slice(text.indexOf('\n')+1));
    expect(sent.join('')).toBe(text);
    expect(sent[1].startsWith('🎐')).toBe(true);
});
