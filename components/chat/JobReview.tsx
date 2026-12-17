import React,{useEffect,useState} from 'react';
import {trackEvent} from '../../utils/analytics';
import {openDB} from '../../utils/db';
import {jobFacts,jobFieldLabels,type JobSource,type JobFact} from '../../utils/jobInbox';
import {approveEdit,commitMove,dismissSuggestion,loadSuggestion,previewMove,type JobMove,type JobSuggestion,type JobCarry} from '../../utils/jobReview';
import type {JobPosition} from '../../types';
import Checkbox from '../os/Checkbox';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';

const button='text-xs font-semibold rounded-xl px-3 py-2 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-sky-500 active:scale-95 disabled:opacity-40';
const value = (key:JobFact,x:JobPosition[JobFact])=>{
    if(!x) return '未填';
    if(key==='stage') return ({watching:'观望',applied:'已投递',written:'笔试',interview:'面试',offer_talk:'沟通录用',offer:'已接受',rejected:'已结束'} as Record<string,string>)[String(x)];
    if(typeof x==='number') return new Date(x).toLocaleString('zh-CN',{hour12:false});
    return String(x);
};

type Props = {
    row:JobSource;
    jobs:Map<string,JobPosition>;
    manual?:{from:string;to:string};
    close:()=>void;
};
export default function JobReview({row,jobs,manual,close}:Props) {
    const [proposal,setProposal]=useState<JobSuggestion>();
    const [move,setMove]=useState<JobMove>();
    const [carry,setCarry]=useState<JobCarry>({fields:[],notes:[],sessions:[]});
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const {requestConfirm,confirmDialog}=useConfirmDialog({portal:true});
    useEffect(()=>{
        let live=true;
        setError('');
        setProposal(undefined);
        setMove(undefined);
        setCarry({fields:[],notes:[],sessions:[]});
        const start=async()=>{
            const db=await openDB();
            const suggestion=row.review ? await loadSuggestion(db,row) : undefined;
            if(!live) return;
            setProposal(suggestion);
            const position=jobs.get(suggestion?.position ?? manual!.to);
            if(!position || (suggestion && position.updatedAt!==suggestion.updatedAt)) throw new Error('原岗位已变化，请重新核对');
            if(suggestion?.kind==='edit'){
                const fields=jobFacts.filter(k=>k in suggestion.changes && !position.manualFields?.includes(k));
                setCarry({fields,notes:[],sessions:[]});
            }else{
                const from=jobs.get(suggestion?.from ?? manual!.from);
                if(!from) throw new Error('原岗位已删除');
                const impact=await previewMove(db,row,from,position);
                if(live) setMove(impact);
            }
        };
        start().catch(e=>{if(live)setError(e.message);});
        return ()=>{live=false;};
    },[row,jobs,manual]);
    const accept=async (dismiss=false)=>{
        const db=await openDB();
        if(dismiss) return dismissSuggestion(db,proposal!);
        if(move) return commitMove(db,move,carry);
        if(proposal?.kind==='edit') return approveEdit(db,proposal,jobs.get(proposal.position)!,carry.fields);
    };
    const finish=async(dismiss=false)=>{
        if(!dismiss && !await requestConfirm({
            title:move ? '确认改归？' : '保存勾选的变更？',
            message:move ? '原岗位会保留，只移资料和勾选的内容。'+(row.batch ? '这批整理之后不能整批撤销。' : '') : '未勾选的字段沿用原值。'+(carry.fields.length ? '将更新 '+carry.fields.length+' 项。' : '只关联原件。'),
            confirmText:move ? '确认改归' : '保存',variant:'warning'
        })) return;
        setBusy(true);
        const 操作 = dismiss ? '退回' : move ? '改归' : '变更';
        try{
            await accept(dismiss);
            trackEvent('核对求职资料',{操作,结果:'成功'});
            window.dispatchEvent(new CustomEvent('sully-job-updated'));
            close();
        }catch(e:any){trackEvent('核对求职资料',{操作,结果:'失败'});setError(e.message);}
        finally{setBusy(false);}
    };
    const toggle=(group:keyof JobCarry,id:string,label:React.ReactNode)=>{
        const items: string[]=carry[group];
        const checked=items.includes(id);
        return <Checkbox key={group+id} checked={checked} disabled={busy} label={label}
            className="w-full py-1.5 text-xs text-left rounded-lg hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
            onChange={()=>setCarry({...carry,[group]:checked ? items.filter(i=>i!==id) : [...items,id]})}/>;
    };
    const target=proposal && jobs.get(proposal.position);
    return <div className="space-y-2 rounded-2xl border border-sky-100 bg-white p-3 text-xs text-slate-700">
        {confirmDialog}
        {error ? <p role="alert" className="text-rose-600">{error}</p> : move ? <>
            <p className="font-semibold text-sky-700">{move.from.code} {move.from.title} → {move.to.code} {move.to.title}</p>
            {move.available.map(k=>toggle('fields',k,jobFieldLabels[k]+'　'+value(k,move.from[k])))}
            {move.sessions.map(s=>toggle('sessions',s.id,'练习　'+s.title))}
            {move.notes.map(n=>toggle('notes',n.id,'笔记　'+n.title))}
        </> : proposal?.kind==='edit' && target ? <>
            <p className="font-semibold text-sky-700">{target.code} {target.title}　{proposal.messages.length} 份资料</p>
            {jobFacts.filter(k=>k in proposal.changes).map(k=>toggle('fields',k,<span className="block break-words">
                <span className="font-semibold">{jobFieldLabels[k]}</span>
                {target.manualFields?.includes(k) && <span className="ml-1 text-amber-700">手动核对过</span>}
                <span className="block text-slate-500">{value(k,target[k])}</span>
                <span className="block text-sky-700">→ {value(k,proposal.changes[k])}</span>
            </span>))}
        </> : <span className="text-slate-500">正在核对…</span>}
        <div className="flex flex-wrap items-center gap-1">
            <button className={button+' bg-slate-50 text-slate-600'} disabled={busy} onClick={close}>收起</button>
            {proposal && <button className={button+' text-slate-600'} disabled={busy} onClick={()=>finish(true)}>退回核对</button>}
            {!error && (move||proposal?.kind==='edit') && <button className={button+' ml-auto bg-sky-600 text-white'} disabled={busy} onClick={()=>finish()}>
                {busy ? '保存中…' : move ? '改归' : carry.fields.length ? '采纳 '+carry.fields.length+' 项' : '只关联资料'}
            </button>}
        </div>
    </div>;
}
