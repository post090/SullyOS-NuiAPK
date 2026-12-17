import React,{useEffect,useState} from 'react';
import {trackEvent} from '../../utils/analytics';
import {readJobArchive,shareJobArchive,type ArchiveSections} from '../../utils/jobArchive';
import type {JobPlan} from '../../utils/jobPlans';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';
import Checkbox from '../os/Checkbox';

interface Props {
    plan:JobPlan;
    busy:boolean;
    setBusy:(busy:boolean)=>void;
    back:()=>void;
    finish:(message:string)=>void;
}

export default function JobArchivePanel({plan,busy,setBusy,back,finish}:Props){
    const {requestConfirm,confirmDialog}=useConfirmDialog({portal:true});
    const [backup,setBackup]=useState(false);
    const [sections,setSections]=useState<ArchiveSections>({practice:false,resume:false,salary:false});
    const [counts,setCounts]=useState<number[]>();
    const [error,setError]=useState('');
    useEffect(()=>{
        let live=true;
        readJobArchive(plan).then(({positions,entries,sources})=>{
            if(live) setCounts([positions.length,entries.job_notes.length,sources.length,entries.job_sessions.length,entries.job_resumes.length]);
        },e=>{if(live)setError(e.message);});
        return ()=>{live=false;};
    },[plan]);
    const save=async()=>{
        setBusy(true);
        setError('');
        try{
            if(backup){
                const {shareJobRound}=await import('../../utils/jobTransfer');
                const result=await shareJobRound(plan,ids=>requestConfirm({
                    title:'有 '+ids.length+' 份资料缺原件',
                    message:'资料 '+ids.map(id=>'#'+Math.abs(id)).join('、')+'。保留索引与现有内容。',confirmText:'仍然备份',variant:'warning',
                }));
                if(result!=='cancelled')finish(result==='shared'?'已打开分享':'本轮备份已下载');
                return;
            }
            const result=await shareJobArchive(plan,sections);
            trackEvent('导出求职整理包',{结果:result==='cancelled'?'取消':result==='shared'?'已分享':'已下载'});
            if(result!=='cancelled') finish(result==='shared' ? '已打开分享' : '本轮整理包已导出');
        }catch(e:any){if(!backup)trackEvent('导出求职整理包',{结果:'失败'});setError(e.message);}
        finally{setBusy(false);}
    };
    const row=(key:keyof ArchiveSections,label:string)=><Checkbox checked={sections[key]} label={label} disabled={busy}
        onChange={on=>setSections(prev=>({...prev,[key]:on}))}
        className="w-full rounded-xl bg-slate-50 px-3 py-2.5 text-left text-xs text-slate-700 hover:bg-sky-50 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"/>;
    return <div className="space-y-3 text-sm text-slate-700">
        {confirmDialog}
        <div className="break-words font-bold">{plan.title}</div>
        <div className="flex rounded-xl bg-slate-100 p-1 gap-1">
            {['整理包','可恢复备份'].map((label,i)=><button key={label} disabled={busy} aria-pressed={backup===!!i}
                onClick={()=>{setError('');setBackup(!!i);}}
                className={'flex-1 rounded-lg py-2 font-semibold text-xs hover:text-sky-700 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50 '+(backup===!!i?'bg-white text-sky-700 shadow-sm':'text-slate-500')}>{label}</button>)}
        </div>
        {counts ? <>
            <div className="rounded-xl bg-sky-50 p-3 text-xs text-sky-800">
                岗位 {counts[0]}　笔记 {counts[1]}　资料索引 {counts[2]}
            </div>
            {backup?<p className="rounded-xl p-3 bg-amber-50 text-xs text-amber-900">含原件、联系人、薪资、简历和练习记录，请妥善保管。</p>:<>
            {row('practice','练习与复盘全文　'+counts[3])}
            {row('resume','档案与简历正文　'+counts[4])}
            {row('salary','薪资字段')}
            <p className="text-xs text-amber-700">文字中可能仍有个人信息，分享前请核对。</p>
            </>}
        </> : !error && <p className="text-xs text-slate-500">读取中…</p>}
        {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
        <div className="flex gap-2">
            <button disabled={busy} onClick={back} className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50">返回</button>
            <button disabled={busy || !counts} onClick={save} className="flex-1 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50">{busy ? '打包中…' : backup?'备份这轮':'导出本轮整理包'}</button>
        </div>
    </div>;
}
