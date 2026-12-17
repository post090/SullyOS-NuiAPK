// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import React,{act,createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import {AppID} from '../../../types';
import DesktopDrop from './DesktopDrop';

const mocks=vi.hoisted(()=>({os:vi.fn(),send:vi.fn(),jobs:vi.fn(),url:vi.fn(),release:vi.fn()}));
vi.mock('../../../context/OSContext',()=>({useOS:mocks.os}));
vi.mock('../../../hooks/useLocalBackHandler',()=>({useLocalBackHandler:vi.fn()}));
vi.mock('../../../utils/audioApi',()=>({MAX_AUDIO_BYTES:30*1024*1024,audioMimeFromName:()=>null}));
let root:ReturnType<typeof createRoot>;
const render=(reviewing=false,locked=false)=>act(async()=>{
    mocks.os.mockReturnValue({activeApp:AppID.Chat,activeCharacterId:'a',characters:[{id:'a',name:'收件角色'}],isLocked:locked,addToast:vi.fn()});
    root.render(h('div',{className:'sully-chat-root'},h('textarea',{className:'sully-chat-textarea'}),h(DesktopDrop,{
        char:'a',audioReady:true,reviewing,send:mocks.send,jobs:mocks.jobs,
    })));
});
const button=(s:string)=>[...document.querySelectorAll('button')].find(el=>el.textContent?.trim()===s)!;
const paste=(names:string[])=>act(async()=>{
    const files=names.map(name=>new File(['abc'],name,{type:name.endsWith('.png')?'image/png':name.endsWith('.wav')?'audio/wav':''}));
    const event=new Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'clipboardData',{value:{files}});
    document.querySelector('textarea')!.dispatchEvent(event);
});
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.resetAllMocks();
    mocks.url.mockReturnValue('blob:test-preview');
    vi.stubGlobal('URL',class extends URL {static createObjectURL=mocks.url;static revokeObjectURL=mocks.release;});
    root=createRoot(document.body.appendChild(document.createElement('main')));
});
afterEach(async()=>{
    await act(async()=>root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

it('混合清单可以先去核对求职正文，普通图片保持原顺序，关闭后释放预览',async()=>{
    await render();
    await paste(['1.png','2.pdf','3.png','4.zip']);
    expect(mocks.url).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('4.zip 格式不支持');
    await act(async()=>button('只转文件到上岸计划').click());
    expect(mocks.jobs.mock.calls[0][0].map((f:File)=>f.name)).toEqual(['2.pdf']);
    expect(mocks.send).not.toHaveBeenCalled();
    await render(true);
    expect(document.querySelector('[role=dialog]')).toBeNull();
    await render();
    expect(button('交给上岸计划')).toBeUndefined();
    mocks.send.mockImplementationOnce(async (_items,_current,settle)=>{settle(0);settle(1);});
    await act(async()=>button('发送 2 项').click());
    expect(mocks.send.mock.calls[0][0].map((item:{file:File})=>item.file.name)).toEqual(['1.png','3.png']);
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(mocks.release.mock.calls.length).toBe(mocks.url.mock.calls.length);
});

it('选择图片和文件一起转入时保留混排顺序，音频不进入委托',async()=>{
    await render();
    await paste(['1.png','2.pdf','3.wav','4.png']);
    await act(async()=>button('图片和文件一起转入').click());
    expect(mocks.jobs.mock.calls[0][0].map((f:File)=>f.name)).toEqual(['1.png','2.pdf','4.png']);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(button('发送 1 项')).toBeTruthy();
});

it('授权变化保留附件清单，锁屏立即让在途回调失效',async()=>{
    await render();
    await paste(['1.txt']);
    mocks.jobs.mockRejectedValueOnce(new Error('尚未开启连续收件'));
    await act(async()=>button('交给上岸计划').click());
    expect(document.body.textContent).toContain('尚未开启连续收件');
    let release!:()=>void;
    mocks.jobs.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));
    await act(async()=>button('交给上岸计划').click());
    const current=mocks.jobs.mock.calls[1][1];
    expect(current()).toBe(true);
    await render(false,true);
    expect(current()).toBe(false);
    await act(async()=>release());
    await render();
    expect(document.querySelector('[role=dialog]')).toBeNull();
});
