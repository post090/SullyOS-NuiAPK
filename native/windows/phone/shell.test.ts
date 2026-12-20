// @vitest-environment jsdom
import {act} from 'react';
import type {Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {edges,settingsKey} from './windowFrame';

let root:Root;
vi.mock('@phosphor-icons/react',()=>{
    const icon=()=>null;
    return {CaretLeft:icon,Minus:icon,PushPinSimple:icon,SlidersHorizontal:icon,ArrowsOutCardinal:icon,
        PawPrint:icon,ArrowDown:icon,Plus:icon,X:icon,DeviceMobile:icon,CursorClick:icon,PlugsConnected:icon};
});
vi.mock('react-dom/client',async original=>{
    const real=await original<typeof import('react-dom/client')>();
    return {...real,createRoot:(node:HTMLElement)=>root=real.createRoot(node)};
});
const button=(title:string)=>document.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
const saved=()=>JSON.parse(localStorage.getItem(settingsKey)!);
const pin=()=>document.querySelector<HTMLButtonElement>('.cap .hold')!;
const readSize=(percent:number)=>({percent,min:54,max:68.1,position:[-1080,40]});
const invoke=vi.fn();
let cap:number;
const shell=async()=>{
    vi.resetModules();
    await act(async()=>{await import('./shell');});
};
const send=async(kind:string)=>act(async()=>{
    const source=document.querySelector('iframe')!.contentWindow;
    window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source,data:{kind}}));
});
const click=async(title:string)=>act(async()=>button(title).click());

beforeEach(async()=>{
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    localStorage.setItem(settingsKey,JSON.stringify({percent:160,clear:true,quiet:true}));
    document.body.innerHTML='<main id="shell"></main>';
    vi.stubGlobal('ResizeObserver',class {observe(){} disconnect(){}});
    cap=68.1;
    invoke.mockReset().mockImplementation(async(name,args)=>{
        if(name==='window_layout'){
            if(args.request.kind==='start')return null;
            if(args.request.kind==='resize')return readSize(61.2);
            return {...readSize(Math.max(54,Math.min(cap,args.request.percent))),max:cap};
        }
        if(name==='window_top')return args.value;
        if(name==='status_events')return {pulses:[],lost:false};
        if(name==='hook_preview')return '{"hooks":{}}';
    });
    vi.stubGlobal('sullyControl',invoke);
    await shell();
});
afterEach(async()=>{
    await act(async()=>root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.removeItem(settingsKey);
    document.body.replaceChildren();
});

it('replaces stale hidden borders and inflated percentages, steps from actual size and restores it on restart',async()=>{
    expect(saved()).toEqual({percent:68.1,position:[-1080,40],quiet:true,listen:false,pinned:false});
    await click('窗口设置');
    expect(document.body.textContent).not.toContain('隐藏边框');
    expect(button('还原大小').textContent).toBe('68.1%');
    expect(button('放大窗口').disabled).toBe(true);
    await click('缩小窗口');
    expect(saved().percent).toBeCloseTo(63.1);
    expect(button('放大窗口').disabled).toBe(false);
    await click('缩小');
    await click('缩小');
    expect(saved().percent).toBe(54);
    expect(button('缩小窗口').disabled).toBe(true);
    await act(async()=>root.unmount());
    invoke.mockClear();
    await shell();
    expect(invoke).toHaveBeenCalledWith('window_layout',{request:{kind:'fit',pet:false,center:false,percent:54,saved:[-1080,40]}});
    await click('窗口设置');
    await click('还原大小');
    expect(saved().percent).toBe(68.1);
    cap=112;
    await act(async()=>{
        window.dispatchEvent(new Event('sully:geometry'));
        await vi.advanceTimersByTimeAsync(300);
    });
    expect(button('放大窗口').disabled).toBe(false);
    await click('放大窗口');
    expect(saved().percent).toBeCloseTo(73.1);
});

it('keeps the SullyOS drag handle between two equal sets of icon controls',()=>{
    const cap=document.querySelector('.cap')!;
    const handle=cap.querySelector('.handle')!;
    expect(handle.textContent?.trim()).toBe('SullyOS');
    expect(handle.childElementCount).toBe(0);
    expect(cap.children[3]).toBe(handle);
    expect(cap.querySelectorAll('button')).toHaveLength(6);
    expect(handle.previousElementSibling).toBe(pin());
});

it('does not claim success on a native pin failure or save a rejected size',async()=>{
    expect(pin().getAttribute('aria-pressed')).toBe('false');
    invoke.mockRejectedValueOnce('top').mockResolvedValueOnce(false);
    await click('置顶');
    expect(document.body.textContent).toContain('置顶操作失败');
    expect(saved().pinned).toBe(false);
    invoke.mockResolvedValueOnce(false);
    await click('置顶');
    expect(pin().textContent).toBe('');
    expect(pin().getAttribute('aria-label')).toBe('置顶');
    expect(saved().pinned).toBe(false);
    let confirm!:(result:boolean)=>void;
    invoke.mockReturnValueOnce(new Promise(resolve=>{confirm=resolve;}));
    await click('置顶');
    expect(pin().disabled).toBe(true);
    expect(saved().pinned).toBe(false);
    await act(async()=>confirm(true));
    expect(saved().pinned).toBe(true);
    expect(pin().getAttribute('aria-pressed')).toBe('true');
    expect(pin().textContent).toBe('');
    expect(pin().getAttribute('aria-label')).toBe('取消置顶');
    await click('取消置顶');
    expect(saved().pinned).toBe(false);
    invoke.mockRejectedValueOnce('layout');
    await click('缩小');
    expect(saved().percent).toBe(68.1);
    expect(document.body.textContent).toContain('窗口大小调整失败');
});

it('keeps the phone frame, phone pin and pointer behavior separate from the pet',async()=>{
    await send('unlocked');
    const phone=saved();
    await send('dock');
    expect(document.querySelector('.pet-only')).toBeTruthy();
    expect(document.querySelector('.grip')).toBeNull();
    expect(invoke).toHaveBeenCalledWith('window_top',{value:true});
    expect(saved()).toEqual(phone);
    await click('鼠标穿透，托盘可恢复');
    await send('home');
    expect(invoke).toHaveBeenCalledWith('window_action',{action:'through',pet:true,value:false});
    expect(invoke).toHaveBeenLastCalledWith('window_top',{value:false});
    expect(document.querySelectorAll('.grip')).toHaveLength(8);
    expect(saved()).toEqual(phone);
});

it('captures all edges, coalesces moves over the iframe, releases on lost capture, blur or cancel and saves on finish',async()=>{
    const grips=[...document.querySelectorAll<HTMLElement>('.grip')];
    expect(grips.map(g=>g.dataset.edge)).toEqual(edges);
    for(const [index,grip] of grips.entries()){
        let capture:number|undefined;
        grip.setPointerCapture=id=>{capture=id;};
        grip.hasPointerCapture=id=>capture===id;
        grip.releasePointerCapture=()=>{capture=undefined;};
        const pointer=(name:string,id=7)=>grip.dispatchEvent(new PointerEvent(name,{pointerId:id,button:0,buttons:1,isPrimary:true,bubbles:true}));
        await act(async()=>{pointer('pointerdown');});
        expect(capture).toBe(7);
        expect(document.querySelector('.case')!.getAttribute('data-resizing')).toBe(edges[index]);
        expect(invoke).toHaveBeenLastCalledWith('window_layout',{request:{kind:'start',edge:edges[index]}});
        const before=saved();
        let resolve!:(v:unknown)=>void;
        invoke.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
        await act(async()=>{
            pointer('pointermove');
            pointer('pointermove');
            pointer('pointerup',9);
        });
        expect(saved()).toEqual(before);
        expect(capture).toBe(7);
        await act(async()=>{resolve(readSize(58));});
        expect(saved()).toEqual(before);
        await act(async()=>{
            if(index===0)window.dispatchEvent(new Event('blur'));
            else pointer(['pointerup','lostpointercapture','pointercancel'][index%3]);
        });
        expect(capture).toBeUndefined();
        expect(document.querySelector('[data-resizing]')).toBeNull();
        expect(saved().percent).toBe(61.2);
    }
});

it('offers reviewed hooks only after unlock and distinguishes an idle listener from an incoming event',async()=>{
    await click('窗口设置');
    expect(document.querySelector('details')).toBeNull();
    await send('unlocked');
    const details=document.querySelector('details')!;
    expect(details.querySelector('summary')!.textContent).toContain('如何连接 Codex');
    expect(details.textContent).toContain('.codex/hooks.json');
    expect(details.textContent).toContain('/hooks');
    expect(invoke.mock.calls.some(([name])=>name==='hook_preview')).toBe(false);
    await act(async()=>{
        details.open=true;
        details.dispatchEvent(new Event('toggle'));
    });
    expect(document.querySelector('textarea')!.value).toBe('{"hooks":{}}');
    expect(saved().listen).toBe(false);
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('[role=switch]')[2].click());
    expect(document.body.textContent).toContain('监听中，尚未收到事件');
    invoke.mockResolvedValueOnce({pulses:[{event:'start',session:'s',at:Date.now()}],lost:false});
    await act(async()=>{await vi.advanceTimersByTimeAsync(3000);});
    expect(document.body.textContent).toContain('忙碌 1');
    await send('locked');
    expect(document.querySelector('textarea')).toBeNull();
});
