import type {JobNote,JobPosition,JobProfile,JobResume,JobSession} from '../types';
import {openDB} from './db';
import type {JobPlan} from './jobPlans';
import {sourceRange,targets,jobFieldLabels,type JobSource} from './jobInbox';
import {jobAction,jobEvents} from './jobActions';
import {exportStamp,noteToTxt} from './jobNoteExport';
import {redactPrivacy} from './privacyRedact';
import {openBackupArchiveWriter} from './backupArchiveWriter';
import {shareOrDownloadBlob} from './shareExport';

export type ArchiveSections={practice:boolean;resume:boolean;salary:boolean};
type Entry={id:string; name:string; ts:number; jobs:string[]; session?:string};
const stageNames={watching:'观望中',applied:'已投递',written:'笔试中',interview:'面试中',offer_talk:'沟通录用',offer:'已接受',rejected:'已结束'};

export function jobExportText(positions:JobPosition[],salary:boolean) {
    const privateTerms=positions.flatMap(p=>[p.companyNameLocal,p.hrName,salary ? undefined : p.salary])
        .map(value=>value?.trim()).filter((s):s is string=>!!s).sort((a,b)=>b.length-a.length);
    return (value:string)=>{
        for(const term of privateTerms) value=value.split(term).join('【已隐藏】');
        return redactPrivacy(value).text;
    };
}

const stores=['job_notes','job_sessions','job_resumes'] as const;
type Store=typeof stores[number];
export async function readJobArchive(plan:JobPlan){
    const db=await openDB();
    const tx=db.transaction(['job_profile','job_positions',...stores]);
    const catalog=tx.objectStore('job_profile');
    const profile=catalog.get(plan.id);
    const sources=catalog.getAll(sourceRange(plan.id));
    const positions:JobPosition[]=[];
    const entries:Record<Store,Entry[]>={job_notes:[],job_sessions:[],job_resumes:[]};
    return new Promise<{positions:JobPosition[];entries:typeof entries;profile?:JobProfile;sources:JobSource[]}>((resolve,reject)=>{
        tx.onabort=()=>reject(tx.error ?? new Error('读取本轮资料失败'));
        tx.oncomplete=()=>resolve({positions,entries,profile:profile.result,sources:sources.result});
        for(const name of ['job_positions',...stores] as const){
            const read=tx.objectStore(name).openCursor();
            read.onsuccess=()=>{
                const cursor=read.result;
                if(!cursor)return;
                const row=cursor.value;
                if((row.planId ?? 'main')===plan.id) {
                    if(name==='job_positions') positions.push(row);
                    else {
                        const position=row.positionId ?? row.practiceTarget?.positionId;
                        entries[name].push({id:row.id,name:row.title ?? row.name,ts:row.updatedAt ?? row.createdAt,
                            jobs:row.positionIds ?? (position ? [position] : []),session:row.sessionId});
                    }
                }
                cursor.continue();
            };
        }
    });
}

export async function createJobArchive(plan:JobPlan,sections:ArchiveSections){
    const db=await openDB();
    const {positions,entries,profile,sources}=await readJobArchive(plan);
    const scrub=jobExportText(positions,sections.salary);
    const aliases=new Map(positions.map((p,i)=>[p.id,'P'+(i+1)]));
    const refs=(ids:string[])=>ids.map(id=>aliases.get(id)).filter(Boolean);
    const practice=sections.practice ? entries.job_sessions : [];
    const resume=sections.resume ? entries.job_resumes : [];
    const writer=await openBackupArchiveWriter({limitMemoryFallback:true});
    const get=<T,>(store:Store,entry:Entry)=>new Promise<T>((resolve,reject)=>{
        const req=db.transaction(store).objectStore(store).get(entry.id);
        req.onsuccess=()=>{
            const row=req.result;
            if(!row || (row.planId ?? 'main')!==plan.id || (row.updatedAt ?? row.createdAt)!==entry.ts)
                reject(new Error('资料已变化，请重新导出本轮'));
            else resolve(row);
        };
        req.onerror=()=>reject(req.error);
    });
    const date=(at?:number)=>at ? new Date(at).toLocaleString('zh-CN',{hour12:false}) : undefined;
    const safe=(s?:string)=>s ? scrub(s) : undefined;
    try {
        const files:{path:string;name:string;positions:(string|undefined)[];practice?:string}[]=[];
        const resumes=new Map(resume.map((row,i)=>[row.id,'简历/R'+(i+1)+'.txt']));
        const practices=new Map(practice.map((row,i)=>[row.id,'练习/T'+(i+1)+'.txt']));
        const overview=['求职计划　'+scrub(plan.title),'岗位 '+positions.length+'　笔记 '+entries.job_notes.length+'　练习 '+practice.length+'　简历 '+resume.length,''];
        for(const p of positions){
            const code=aliases.get(p.id)!;
            const action=jobAction(p);
            const path='岗位/'+code+'.json';
            overview.push(code+'　'+scrub(p.code+' '+p.title)+'　'+stageNames[p.stage]);
            if(action?.event) overview.push(action.event.label+'　'+date(action.event.at));
            if(action) overview.push((p.nextStep ? '下一步　' : '建议　')+scrub(action.text));
            overview.push('');
            const report={
                id:code,code:scrub(p.code),title:scrub(p.title),stage:stageNames[p.stage],location:safe(p.location),
                project:safe(p.projectName),salary:sections.salary ? safe(p.salary) : undefined,jd:safe(p.jd),notes:safe(p.notes),
                nextStep:safe(p.nextStep),suggestion:p.nextStep ? undefined : safe(action?.text),
                deadline:date(p.deadlineAt),submitted:date(p.submittedAt),waitingSince:date(p.waitingSince),
                resume:p.submittedResumeId && resumes.get(p.submittedResumeId),
                events:jobEvents(p).map(e=>({kind:e.label,time:date(e.at)})),
                rounds:p.rounds?.map(r=>({kind:r.kind,index:r.index,time:date(r.at),status:r.status})),
                timeline:p.timeline.map(t=>({stage:stageNames[t.stage],time:date(t.ts),note:safe(t.note)})),
            };
            await writer.add(path,JSON.stringify(report,null,2));
            files.push({path,name:scrub(p.code+' '+p.title),positions:[code]});
        }
        for(const [i,entry] of entries.job_notes.entries()){
            const note=await get<JobNote>('job_notes',entry);
            const path='笔记/N'+(i+1)+'.txt';
            await writer.add(path,scrub(noteToTxt(note)));
            files.push({path,name:scrub(entry.name),positions:refs(entry.jobs),practice:entry.session && practices.get(entry.session)});
        }
        for(const entry of practice){
            const session=await get<JobSession>('job_sessions',entry);
            const path=practices.get(entry.id)!;
            const rows=session.messages.map(m=>(m.role==='user'?'我':'面试官')+'　'+date(m.ts)+'\n'+scrub(m.content));
            if(session.pendingReview) rows.push(scrub(noteToTxt(session.pendingReview)));
            await writer.add(path,[scrub(entry.name),...rows].join('\n\n'));
            files.push({path,name:scrub(entry.name),positions:refs(entry.jobs)});
        }
        for(const entry of resume){
            const row=await get<JobResume>('job_resumes',entry);
            const path=resumes.get(entry.id)!;
            await writer.add(path,scrub(row.rawText));
            files.push({path,name:scrub(row.name),positions:[]});
        }
        if(sections.resume && profile){
            const path='个人档案.txt';
            const rows=[profile.direction,profile.resumeDigest,...profile.strengths.map(s=>'优势　'+s.text),...profile.gaps.map(s=>'待改进　'+s.text)];
            await writer.add(path,scrub(rows.filter(Boolean).join('\n\n')));
            files.push({path,name:'个人档案',positions:[]});
        }
        const receipts=sources.map((row,i)=>({id:'S'+(i+1),type:row.kind,positions:refs(targets(row)),date:date(row.received),
            state:row.skipped ? '跳过' : row.review ? '待确认' : row.duplicateOf ? '重复' : row.position && refs(targets(row)).length===targets(row).length ? '已关联' : '待核对',
            evidence:row.evidence?.map(e=>({position:aliases.get(e.position),fields:e.fields.filter(k=>sections.salary||k!=='salary').map(k=>jobFieldLabels[k])})),
        }));
        await writer.add('本轮概览.txt',overview.join('\n'));
        await writer.add('index.json',JSON.stringify({format:'sully-job-report',version:1,plan:scrub(plan.title),sections,files,receipts},null,2));
        return await writer.close();
    } catch(error){
        await writer.abort();
        throw error;
    }
}

export async function shareJobArchive(plan:JobPlan,sections:ArchiveSections){
    const file=await createJobArchive(plan,sections);
    try{
        return await shareOrDownloadBlob({blob:file.blob,fileName:'上岸计划_'+exportStamp()+'.zip',nativeChunked:true,
            shareTitle:'上岸计划整理包',preferDownloadOnWeb:true});
    } finally{await file.dispose();}
}
