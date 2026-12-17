import React, { useEffect, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

type Output = { supported: boolean; devices: { id:number; label:string }[]; current:number; selected:boolean };
interface RoutePlugin {
    start(): Promise<Output>;
    select(options: {id:number}): Promise<Output>;
    stop(): Promise<void>;
    addListener(event: 'changed', callback: (output: Output) => void): Promise<PluginListenerHandle>;
}
const routes = registerPlugin<RoutePlugin>('CallAudioRoute');

export function CallAudioOutput() {
    const [state,setState] = useState<Output>();
    const [pending,setPending] = useState<number>();
    const [error,setError] = useState('');
    useEffect(() => {
        if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('CallAudioRoute')) return;
        let live = true;
        const update = (value:Output) => { if (live) setState(value); };
        const handle = routes.addListener('changed',update);
        routes.start().then(update, e=> { if (live) setError(e.message); });
        return () => {
            live = false;
            void handle.then(h=>h.remove());
            void routes.stop();
        };
    },[]);
    useEffect(() => {
        if (pending === undefined) return;
        if (pending === 0 || state?.current === pending) {
            setPending(undefined);
            return;
        }
        const timer = window.setTimeout(()=>{
            setError('设备未切换');
            setPending(undefined);
            void routes.select({id:0}).then(setState, e=>setError(e.message));
        },30000);
        return ()=>window.clearTimeout(timer);
    },[pending,state?.current]);
    if (!state?.supported) return error ? <span role="alert" className="text-xs text-rose-300">{error}</span> : null;
    const current = state.devices.find(d=>d.id === state.current);
    return <div className="flex items-center justify-center gap-2 pb-1 text-xs text-white">
        {error && <span role="alert" className="text-rose-200">{error}</span>}
        <select aria-label="通话声音输出" className="max-w-full rounded-xl border border-white/20 bg-black/40 px-3 py-1.5 text-xs text-white [color-scheme:dark] hover:bg-black/50 focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60 [&_option]:bg-slate-900 [&_option]:text-white"
            value={pending ?? (state.selected && current ? current.id : 0)} onChange={async e=>{
                const id=Number(e.target.value);
                setPending(id);
                setError('');
                try { setState(await routes.select({id})); }
                catch (e) { setError((e as Error).message); setPending(undefined); }
            }}>
            <option value={0}>跟随系统{current ? '（'+current.label+'）' : ''}</option>
            {state.devices.map(d=><option key={d.id} value={d.id}>{d.label}{pending===d.id ? ' 切换中' : ''}</option>)}
        </select>
    </div>;
}
