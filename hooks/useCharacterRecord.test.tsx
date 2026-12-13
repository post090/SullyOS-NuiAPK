// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {useCharacterRecord} from './useCharacterRecord';

it('切换后丢弃前一个人的迟到结果，读取失败可重试',async()=>{
    const pending=new Map<string,(v:string)=>void>();
    const read=vi.fn((id:string)=>new Promise<string>(resolve=>pending.set(id,resolve)));
    const node=document.createElement('div');
    const root=createRoot(node);
    function Page({id}:{id:string}) {
        const {data,error,reload}=useCharacterRecord(id,read);
        return <button onClick={reload}>{error || data || '读取中'}</button>;
    }
    try {
        await act(async()=>root.render(<Page id="a"/>));
        await act(async()=>root.render(<Page id="b"/>));
        await act(async()=>pending.get('b')!('B'));
        await act(async()=>pending.get('a')!('A'));
        expect(node.textContent).toBe('B');
        read.mockRejectedValueOnce(new Error());
        await act(async()=>root.render(<Page id="c"/>));
        expect(node.textContent).toBe('读取失败');
        await act(async()=>node.querySelector('button')!.click());
        await act(async()=>pending.get('c')!('C'));
        expect(node.textContent).toBe('C');
    } finally {await act(async()=>root.unmount());}
});
