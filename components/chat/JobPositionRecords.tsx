import React, { useState } from 'react';
import type {JobNote, JobPosition, JobResume, JobSession} from '../../types';
import {fmtJobTime} from '../../utils/jobDirectives';
import Modal from '../os/Modal';
import JobInbox from './JobInbox';

const item = 'block w-full rounded-xl p-3 text-left text-xs font-medium focus-visible:ring-2 focus-visible:ring-sky-400 hover:brightness-95 active:scale-[0.99] transition';
const title = 'mb-1.5 text-xs font-bold text-slate-600';

export default function JobPositionRecords({
    plan, job, positions, notes, sessions, resumes, onClose, jump, openNote, practice, start, edit,
}: {
    plan:string;
    job:JobPosition;
    positions:JobPosition[];
    notes:JobNote[];
    sessions:JobSession[];
    resumes:JobResume[];
    onClose:()=>void;
    jump:(messageId:number, charId:string)=>void;
    openNote:(n:JobNote)=>void;
    practice:(s:JobSession)=>void;
    start:()=>void;
    edit:()=>void;
}) {
    const [expanded,setExpanded]=useState(false);
    const related=notes.filter(n=>n.positionIds ? n.positionIds.includes(job.id) : n.positionId===job.id);
    const interviews=sessions.filter(s=>s.positionId===job.id || s.practiceTarget?.positionId===job.id);
    const resume=resumes.find(r=>r.id===job.submittedResumeId);
    return <Modal chatDialog="job-position-records" isOpen onClose={onClose} title="岗位记录">
        <div className="space-y-4">
            <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                    <div className="font-semibold text-sm text-slate-800 break-words">{job.code}　{job.title}</div>
                    {job.submittedAt && <div className="text-xs text-teal-700 mt-1">已投递　{fmtJobTime(job.submittedAt)}</div>}
                </div>
                <button onClick={edit} className="shrink-0 rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-sky-400">编辑岗位</button>
            </div>
            <section>
                <h4 className={title}>投递简历</h4>
                {resume ? <button aria-expanded={expanded} onClick={()=>setExpanded(!expanded)} className={item+' bg-teal-50 text-teal-800'}>
                    <span className="block font-semibold break-words">{resume.name}</span>
                    <span className="flex justify-between gap-2 mt-1"><span>{fmtJobTime(resume.createdAt)}</span><span>{expanded?'收起':'查看正文'}</span></span>
                    {expanded && <span className="block mt-2 whitespace-pre-wrap break-words leading-relaxed select-text text-slate-700">{resume.rawText}</span>}
                </button> : <button onClick={edit} className={item+' bg-slate-50 text-sky-700'}>{job.submittedResumeId?'原版本已删除，重新关联':'关联简历'}</button>}
            </section>
            <section className="space-y-1.5">
                <div className="flex items-center gap-2 justify-between">
                    <h4 className={title}>练习　{interviews.length}</h4>
                    <button onClick={start} className="shrink-0 rounded-lg bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 focus-visible:ring-2 focus-visible:ring-sky-400">针对岗位练习</button>
                </div>
                {interviews.map(s=><button key={s.id} className={item+' bg-sky-50 text-sky-800'} onClick={()=>practice(s)}>
                    <span className="block font-semibold truncate">{s.title}</span>
                    <span className="mt-1 block">{fmtJobTime(s.createdAt)}　{s.pendingReview?'复盘待保存':s.interview?.finished?'已结束':'继续练习'}</span>
                </button>)}
            </section>
            <section className="space-y-1.5">
                <h4 className={title}>笔记与复盘　{related.length}</h4>
                {related.map(n=><button key={n.id} className={item+' bg-violet-50 text-violet-800'} onClick={()=>openNote(n)}>
                    <span className="block font-semibold truncate">{n.title}</span>
                    <span className="mt-1 block text-slate-600 truncate">{n.content}</span>
                </button>)}
            </section>
            <JobInbox plan={plan} positions={positions} related={job.id} jump={jump}/>
        </div>
    </Modal>;
}
