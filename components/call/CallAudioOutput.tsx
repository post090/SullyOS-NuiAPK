import React, { useEffect, useRef, useState } from 'react';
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
    const [request,setRequest] = useState<{ id: number; revision: number }>();
    const revision = useRef(0);
    const snapshot = useRef(0);
    const [error,setError] = useState('');
    useEffect(() => {
        if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('CallAudioRoute')) return;
        let live = true;
        const initial = ++snapshot.current;
        const update = (value:Output) => {
            if (!live) return;
            snapshot.current++;
            setState(value);
        };
        const handle = routes.addListener('changed',update);
        routes.start().then(value => {
            if (snapshot.current === initial) update(value);
        }, e=> { if (live && snapshot.current === initial) setError(e.message); });
        return () => {
            live = false;
            revision.current++;
            void handle.then(h=>h.remove());
            void routes.stop();
        };
    },[]);
    useEffect(() => {
        if (!request) return;
        if (state?.selected && state.current === request.id) {
            setRequest(undefined);
            setError('');
            return;
        }
        if (error) return;
        const timer = window.setTimeout(()=>{
            if (request.revision !== revision.current) return;
            setError('设备未切换');
        },30000);
        return ()=>window.clearTimeout(timer);
    },[request,state?.current,state?.selected,error]);
    if (!state?.supported) return error ? <span role="alert" className="text-xs text-rose-300">{error}</span> : null;
    const current = state.devices.find(d=>d.id === state.current);
    const pending = error ? undefined : request?.id;
    return <div className="flex items-center justify-center gap-2 pb-1 text-xs text-white">
        {error && <span role="alert" className="text-rose-200">{error}</span>}
        <select aria-label="通话声音输出" className="max-w-full rounded-xl border border-white/20 bg-black/40 px-3 py-1.5 text-xs text-white [color-scheme:dark] hover:bg-black/50 focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60 [&_option]:bg-slate-900 [&_option]:text-white"
            value={pending ?? (state.selected && current ? current.id : 0)} onChange={async e=>{
                const id=Number(e.target.value);
                const choice = ++revision.current;
                const before = ++snapshot.current;
                setRequest(id ? { id, revision: choice } : undefined);
                setError('');
                try {
                    const output = await routes.select({id});
                    if (revision.current === choice && snapshot.current === before) setState(output);
                } catch (e) {
                    if (revision.current !== choice) return;
                    setError((e as Error).message);
                    setRequest(undefined);
                }
            }}>
            <option value={0}>跟随系统{current ? '（'+current.label+'）' : ''}</option>
            {state.devices.map(d=><option key={d.id} value={d.id}>{d.label}{pending===d.id ? ' 切换中' : ''}</option>)}
        </select>
    </div>;
}
