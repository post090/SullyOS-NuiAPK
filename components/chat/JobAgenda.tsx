import React,{useEffect,useMemo,useState} from 'react';
import type {JobPosition} from '../../types';
import {trackEvent} from '../../utils/analytics';
import {DB} from '../../utils/db';
import {finishAction,jobAgenda} from '../../utils/jobActions';
import {fmtJobTime} from '../../utils/jobDirectives';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';

export default function JobAgenda({positions,edit,practice}:{positions:JobPosition[];edit:(p:JobPosition)=>void;practice:(p:JobPosition,kind:'written'|'interview')=>void}){
    const [now,setNow]=useState(Date.now);
    const [limit,setLimit]=useState(4);
    const [busy,setBusy]=useState('');
    const [error,setError]=useState('');
    const {requestConfirm,confirmDialog}=useConfirmDialog({portal:true});
    const rows=useMemo(()=>jobAgenda(positions,now),[positions,now]);
    useEffect(()=>{
        let timer:ReturnType<typeof setTimeout>;
        const refresh=()=>{
            clearTimeout(timer);
            if(document.hidden)return;
            const current=Date.now(), tomorrow=new Date(current);
            tomorrow.setHours(24,0,0,0);
            const boundary=jobAgenda(positions,current).reduce((t,{action:{event}})=>event && event.at>current ? Math.min(event.at,t):t,tomorrow.getTime());
            setNow(current);
            timer=setTimeout(refresh,boundary-current+50);
        };
        refresh();
        document.addEventListener('visibilitychange',refresh);
        return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',refresh);};
    },[positions]);
    if(!rows.length)return null;
    const complete=async(p:JobPosition,label:string,key:string)=>{
        if(!await requestConfirm({title:label+'？',message:p.code+' '+p.title,confirmText:'确认',variant:'warning'}))return;
        setError('');
        setBusy(p.id);
        try{
            const at=Date.now();
            await DB.saveJobPosition(finishAction(p,at,key),{expectedUpdatedAt:p.updatedAt});
            trackEvent('完成求职待办');
            window.dispatchEvent(new CustomEvent('sully-job-updated'));
        }catch(e:any){trackEvent('完成求职待办失败');setError(e.message);}
        finally{setBusy('');}
    };
    return <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        {confirmDialog}
        <div className="text-sm font-bold text-slate-800">下一步</div>
        {error && <p role="alert" className="mt-2 text-xs text-rose-600">{error}</p>}
        <div className="divide-y divide-slate-100">
            {rows.slice(0,limit).map(({position:p,action})=>{
                const {event,text,days,key}=action;
                const prepare=event && event.kind!=='deadline' && event.at>now ? event.kind : undefined;
                const label=prepare ? '去练习' : event?.kind==='deadline' ? '已投递' : event ? event.label+'结束' : '完成';
                return <div key={p.id+key} className="flex items-center gap-2 py-2">
                    <button onClick={()=>edit(p)} className="flex min-w-0 flex-1 items-start gap-2 rounded-xl p-1 text-left hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-[0.99]">
                        <span className="max-w-[30%] truncate rounded-lg bg-slate-100 px-1.5 py-1 text-[11px] font-bold text-slate-600">{p.code}</span>
                        <span className="min-w-0 text-xs text-slate-600">
                            <span className="block font-semibold">{p.title}</span>
                            {event && <span className={event.at<=now ? 'block text-amber-700' : 'block text-sky-700'}>{event.label}　{fmtJobTime(event.at)}</span>}
                            {!event && days && <span className="block">已等反馈 {days} 天</span>}
                            <span className="block break-words">{text}</span>
                        </span>
                    </button>
                    <button onClick={()=>prepare ? practice(p,prepare) : complete(p,label,key)} disabled={!!busy} aria-label={p.code+' '+label}
                        className="shrink-0 rounded-xl bg-teal-50 px-2.5 py-2 text-xs font-semibold text-teal-700 hover:bg-teal-100 focus-visible:ring-2 focus-visible:ring-teal-500 active:scale-95 disabled:opacity-50">
                        {busy===p.id ? '保存中…' : label}
                    </button>
                </div>;
            })}
        </div>
        {rows.length>limit && <button onClick={()=>setLimit(n=>n+8)} className="w-full rounded-xl bg-slate-50 py-2 text-xs text-sky-700 hover:bg-sky-50 focus-visible:ring-2 focus-visible:ring-sky-400">还有 {rows.length-limit} 项</button>}
    </section>;
}
