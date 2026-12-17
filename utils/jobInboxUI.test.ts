// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import JobInbox from '../components/chat/JobInbox';
import type {JobSource} from './jobInbox';

const mock=vi.hoisted(()=>({read:vi.fn(),inbox:vi.fn(),retry:vi.fn(),send:vi.fn(),sendImage:vi.fn(),draft:vi.fn(),url:vi.fn(),revoke:vi.fn()}));
vi.mock('./db',()=>({DB:{getJobInbox:mock.inbox}}));
vi.mock('./jobDocument',async importOriginal=>({
    ...await importOriginal<typeof import('./jobDocument')>(),
    readJobDocument:async(file:File,review?:boolean)=>({
        documentId:crypto.randomUUID(),pageCount:0,pages:[],...await mock.read(file,review),
    }),
}));
vi.mock('../context/OSContext',()=>({useOS:()=>({registerBackHandler:()=>()=>{}})}));
const row=(message:number,issue?:string):JobSource=>({id:'source/'+message,role:'c',planId:'main',kind:'text',message,received:10+message,issue,length:20});
let root:ReturnType<typeof createRoot>;
let rows:JobSource[];
const mount=()=>act(async()=>{root.render(React.createElement(JobInbox,{positions:[],plan:'main',role:'c',send:mock.send,sendImage:mock.sendImage,retry:mock.retry,onDraft:mock.draft}));});
const button=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===name)!;
const click=(name:string)=>act(async()=>{button(name).click();});
const files=(...names:(string|File)[])=>act(async()=>{
    const input=document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input,'files',{configurable:true,value:names.map(name=>typeof name==='string'?new File(['内容'],name):name)});
    input.dispatchEvent(new Event('change',{bubbles:true}));
});
const photos=()=>[...document.querySelectorAll<HTMLImageElement>('img[alt="待发送原图"]')];
const preview=()=>act(async()=>{for(const img of photos())img.dispatchEvent(new Event('load'));});
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    for(const fn of Object.values(mock))fn.mockReset();
    mock.url.mockImplementation(()=>'blob:photo-'+mock.url.mock.calls.length);
    vi.stubGlobal('URL',class extends URL {static createObjectURL=mock.url;static revokeObjectURL=mock.revoke;});
    rows=[];
    mock.inbox.mockImplementation(async()=>rows.slice());
    mock.send.mockImplementation(async()=>{const id=rows.length+1;rows.unshift(row(id));return id;});
    mock.sendImage.mockImplementation(async()=>{const id=rows.length+1;rows.unshift({...row(id),kind:'image'});return id;});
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
it('图片与文档按选择顺序在本机预览，只发送不整理，原图依次交给父层',async()=>{
    await mount();
    const input=document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept.split(',')).toEqual(expect.arrayContaining(['image/*','.pdf','.docx','.txt','.md']));
    const first=new File(['图一'],'一',{type:'image/webp'});
    const second=new File(['图二'],'二.JPG');
    mock.read.mockResolvedValueOnce({rawText:'文件甲'}).mockResolvedValueOnce({rawText:'文件乙'}).mockResolvedValueOnce({rawText:'文件丙'});
    await files(first,'甲.pdf','乙.docx',second,'丙.md');
    expect(mock.read.mock.calls.map(([f])=>f.name)).toEqual(['甲.pdf','乙.docx','丙.md']);
    expect([...document.querySelectorAll('img,textarea')].map(el=>el.tagName)).toEqual(['IMG','TEXTAREA','TEXTAREA','IMG','TEXTAREA']);
    expect(photos().map(img=>img.src)).toEqual(['blob:photo-1','blob:photo-2']);
    expect(button('只发送 3').disabled).toBe(true);
    expect(button('发送并整理 3 份').disabled).toBe(true);
    await preview();
    expect(mock.url).toHaveBeenCalledTimes(2);
    expect(mock.sendImage).not.toHaveBeenCalled();
    expect(mock.send).not.toHaveBeenCalled();
    expect(mock.draft).toHaveBeenLastCalledWith(true,false);
    await click('只发送 5');
    expect(mock.sendImage.mock.calls).toEqual([[first],[second]]);
    expect(mock.sendImage.mock.calls[0][0]).toBe(first);
    expect(mock.sendImage.mock.calls[1][0]).toBe(second);
    expect(mock.send.mock.calls.map(([text])=>text.split('\n').pop())).toEqual(['文件甲','文件乙','文件丙']);
    expect(rows.map(r=>r.kind).reverse()).toEqual(['image','text','text','image','text']);
    expect(mock.retry).not.toHaveBeenCalled();
    expect(photos()).toHaveLength(0);
    expect(mock.revoke.mock.calls).toEqual([['blob:photo-1'],['blob:photo-2']]);
    expect(mock.draft).toHaveBeenLastCalledWith(false,false);
});
it('电脑传来的照片只预览一次，损坏时阻塞整批，移除和退出释放地址',async()=>{
    const incoming=[new File(['图'],'a.png'),new File(['坏图'],'b.gif'),new File(['图'],'c.avif')];
    const show=(enabled:boolean)=>act(async()=>{root.render(React.createElement(JobInbox,{
        files:incoming,positions:[],plan:'main',role:'c',send:enabled?mock.send:undefined,sendImage:enabled?mock.sendImage:undefined,retry:mock.retry,
    }));});
    await show(false);
    expect(mock.url).not.toHaveBeenCalled();
    await show(true);
    await show(true);
    expect(mock.url).toHaveBeenCalledTimes(3);
    expect(mock.read).not.toHaveBeenCalled();
    await act(async()=>{photos()[1].dispatchEvent(new Event('error'));});
    await preview();
    expect(document.body.textContent).toContain('图片无法预览');
    expect(mock.revoke.mock.calls).toEqual([['blob:photo-2']]);
    expect(button('只发送 2').disabled).toBe(true);
    expect(button('发送并整理 2 份').disabled).toBe(true);
    await click('移除');
    await click('移除');
    expect(photos().map(img=>img.src)).toEqual(['blob:photo-3']);
    expect(button('只发送 1').disabled).toBe(false);
    await act(async()=>{root.render(null);});
    expect(mock.revoke.mock.calls).toEqual([['blob:photo-2'],['blob:photo-1'],['blob:photo-3']]);
    expect(mock.sendImage).not.toHaveBeenCalled();
    expect(mock.retry).not.toHaveBeenCalled();
});
it('图片中断时保留未送达的原图，续发按原序合并已送达的图片和分段正文',async()=>{
    await mount();
    const first=new File(['图一'],'1.png'),second=new File(['图二'],'2.jpeg');
    mock.read.mockResolvedValue({rawText:'段'.repeat(16001)});
    await files(first,'正文.txt',second);
    await preview();
    mock.sendImage.mockImplementationOnce(async()=>{rows.unshift({...row(1),kind:'image'});return 1;})
        .mockRejectedValueOnce(new Error('图片未保存'));
    await click('发送并整理 3 份');
    expect(document.body.textContent).toContain('图片未保存');
    expect(mock.retry).not.toHaveBeenCalled();
    expect(mock.revoke.mock.calls).toEqual([['blob:photo-1']]);
    expect(photos().map(img=>img.src)).toEqual(['blob:photo-2']);
    await click('补发 1 份，整理 4 份');
    expect(mock.sendImage.mock.calls.map(([file])=>file.name)).toEqual(['1.png','2.jpeg','2.jpeg']);
    expect(mock.send.mock.calls.map(([,receipt])=>receipt.part)).toEqual([1,2]);
    expect(mock.retry.mock.calls).toEqual([[[1,2,3,4]]]);
    expect(mock.revoke).toHaveBeenLastCalledWith('blob:photo-2');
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
    mock.read.mockResolvedValueOnce({rawText:'第一份资料',emptyPages:[2],pageCount:2,pages:[
        {page:1,status:'read',source:'read',text:'第一份资料'},{page:2,status:'empty',source:'empty',text:''},
    ]}).mockResolvedValueOnce({rawText:'第二份资料'});
    await mount();
    await files('one.pdf','two.txt');
    expect(document.body.textContent).toContain('第 2 页没读到文字');
    expect(button('发送并整理 1 份').disabled).toBe(true);
    expect(button('只发送正文 1').disabled).toBe(true);
    expect(mock.draft).toHaveBeenLastCalledWith(true,false);
    await click('跳过此页');
    mock.send.mockImplementationOnce(async()=>{rows.unshift(row(1));return 1;}).mockRejectedValueOnce(new Error('未发送'));
    await click('发送并整理 2 份');
    expect(mock.retry).not.toHaveBeenCalled();
    expect(document.querySelector('textarea')?.value).toBe('第二份资料');
    await click('收起');
    await click('补发 1 份，整理 2 份');
    expect(mock.send.mock.calls[0][1]).toEqual({documentId:expect.any(String),part:1,parts:1,pages:['read','skipped']});
    expect(mock.send.mock.calls[1][1]).toEqual(mock.send.mock.calls[2][1]);
    expect(mock.send.mock.calls[0][1].documentId).not.toBe(mock.send.mock.calls[1][1].documentId);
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
    expect(new Set(mock.send.mock.calls.map(([,receipt])=>receipt.documentId)).size).toBe(1);
    expect(mock.send.mock.calls.map(([,receipt])=>[receipt.part,receipt.parts])).toEqual([[1,3],[2,3],[2,3],[3,3]]);
    expect(sent.join('')).toBe(text);
    expect(sent[1].startsWith('🎐')).toBe(true);
});
