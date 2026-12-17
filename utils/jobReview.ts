import type {JobPosition,JobSession,JobNote} from '../types';
import {activePlan} from './jobPlans';
import {rescheduleInterview} from './jobActions';
import {currentJobBatch,type JobRetry} from './jobQueue';
import {currentSource,fileBatch,jobFacts,link,releaseBatch,sourceKey,targets,type JobFact,type JobSource,type JobWrite} from './jobInbox';

export type JobSuggestion = {
    id:string;
    plan:string;
    role:string;
    revision:number;
    messages:number[];
    position:string;
    updatedAt:number;
} & ({kind:'edit'; changes:Partial<Pick<JobPosition,JobFact>>} | {kind:'move'; from:string});

export const blockedFields = (before:JobPosition, after:JobPosition) => jobFacts.filter(key=>{
    if (before[key] === after[key]) return false;
    if (before.manualFields?.includes(key)) return true;
    if (key==='stage') return ['offer','rejected'].includes(before.stage);
    return !!before[key] && ['title','location','deadlineAt','interviewAt','salary','projectName'].includes(key);
});

export function editSuggestion(plan:string,role:string,revision:number,{before,after,sources}:JobWrite):JobSuggestion {
    const changed=jobFacts.filter(k=>before![k] !== after[k]);
    const changes=Object.fromEntries(changed.map(k=>[k,after[k]]));
    return {kind:'edit',id:'proposal/'+crypto.randomUUID(),plan,role,revision,messages:sources,
        position:before!.id,updatedAt:before!.updatedAt,changes};
}

export function saveSuggestion(db:IDBDatabase, proposal:JobSuggestion, task?:JobRetry):Promise<void> {
    const {plan,role,revision,messages,position,updatedAt}=proposal;
    const tx=db.transaction(['job_profile','job_positions','messages'],'readwrite');
    const store=tx.objectStore('job_profile');
    return new Promise((resolve,reject)=>{
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error ?? new Error('委托、岗位或资料已变化，请重新核对'));
        const plans=store.get('plans');
        plans.onsuccess=()=>{
            const scope=activePlan(plans.result).roles[role];
            if (plans.result.active!==plan || !scope?.enabled || !scope.collect || !scope.inject.positions || !scope.aiPerms.posProgress || scope.revision!==revision) tx.abort();
        };
        const pos=tx.objectStore('job_positions').get(position);
        pos.onsuccess=()=>{
            if (!pos.result || (pos.result.planId ?? 'main')!==plan || pos.result.updatedAt!==updatedAt) tx.abort();
        };
        for (const message of messages) {
            const source=store.get(sourceKey(plan,message));
            const original=tx.objectStore('messages').get(message);
            original.onsuccess=()=>{
                const row:JobSource=source.result;
                if (!row || !currentJobBatch(task,row) || row.role!==role || row.skipped || row.review || row.duplicateOf || !currentSource(row,original.result)) return tx.abort();
                if (proposal.kind==='move' ? (!targets(row).includes(proposal.from) || targets(row).includes(position)) : row.position) return tx.abort();
                store.put({...row,review:proposal.id,issue:undefined});
            };
        }
        store.add(proposal);
    });
}

export async function loadSuggestion(db:IDBDatabase,row:JobSource):Promise<JobSuggestion> {
    const req=db.transaction('job_profile').objectStore('job_profile').get(row.review!);
    return new Promise((resolve,reject)=>{
        req.onerror=()=>reject(req.error);
        req.onsuccess=()=>{
            const proposal:JobSuggestion=req.result;
            if (!proposal || proposal.role!==row.role || proposal.plan!==row.planId || !proposal.messages.includes(row.message)) {
                reject(new Error('这条建议已处理，请刷新'));
            } else resolve(proposal);
        };
    });
}

export function dismissSuggestion(db:IDBDatabase,p:JobSuggestion):Promise<void> {
    const tx=db.transaction('job_profile','readwrite');
    const store=tx.objectStore('job_profile');
    return new Promise((resolve,reject)=>{
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error ?? new Error('计划或建议已变化'));
        const plans=store.get('plans');
        plans.onsuccess=()=>{ if(plans.result.active!==p.plan) tx.abort(); };
        for(const message of p.messages){
            const read=store.get(sourceKey(p.plan,message));
            read.onsuccess=()=>{
                const row:JobSource=read.result;
                if(row?.review!==p.id) return tx.abort();
                store.put({...row,assignment:crypto.randomUUID(),review:undefined});
            };
        }
        store.delete(p.id);
    });
}

export function approveEdit(db:IDBDatabase,p:Extract<JobSuggestion,{kind:'edit'}>,before:JobPosition,keys:JobFact[]) {
    if(before.id!==p.position || before.updatedAt!==p.updatedAt) throw new Error('原岗位已变化，请重新整理');
    const now=Math.max(Date.now(),before.updatedAt+1);
    const accepted=Object.fromEntries(keys.map(k=>[k,p.changes[k]]));
    const after:JobPosition={...before,...accepted,updatedAt:now};
    if(before.stage!==after.stage) after.timeline=[...before.timeline,{ts:now,stage:after.stage}];
    if(keys.includes('interviewAt')) Object.assign(after,rescheduleInterview(before,after.interviewAt));
    return fileBatch(db,p.plan,p.role,p.revision,[{before,after,sources:p.messages}],p.id);
}

type Related = {id:string;title:string;updatedAt:number};
export type JobMove = {
    source:JobSource;
    from:JobPosition;
    to:JobPosition;
    notes:Related[];
    sessions:Related[];
    available:JobFact[];
    previous?: Partial<JobPosition>;
};
export type JobCarry = {fields:JobFact[]; notes:string[];sessions:string[]};

const autoNote = (n:JobNote,from:string) => n.positionId===from && n.positionIds===undefined;
const autoSession = (s:JobSession,from:string) => s.positionId===from || s.practiceTarget?.positionId===from;
const actionFields: JobFact[]=['nextStep','deadlineAt','interviewAt','waitingSince'];

export function previewMove(db:IDBDatabase,source:JobSource,from:JobPosition,to:JobPosition):Promise<JobMove> {
    const tx=db.transaction(['job_profile','job_notes','job_sessions']);
    const preview:JobMove={source,from,to,notes:[],sessions:[],available:[]};
    return new Promise((resolve,reject)=>{
        tx.oncomplete=()=>resolve(preview);
        tx.onabort=()=>reject(tx.error ?? new Error('这份资料已变化'));
        const catalog=tx.objectStore('job_profile');
        const read=catalog.get(source.id);
        read.onsuccess=()=>{
            const actual:JobSource=read.result;
            if (!actual || actual.batch!==source.batch || !targets(actual).includes(from.id) || targets(actual).includes(to.id)) return tx.abort();
            const proof=actual.evidence?.find(x=>x.position===from.id);
            if (!proof || proof.updatedAt!==from.updatedAt) return;
            const available=actionFields.filter(k=>proof.fields.includes(k) && from[k] && !from.manualFields?.includes(k)
                && !to[k] && !to.manualFields?.includes(k) && !(k==='deadlineAt' && to.submittedAt)
                && !(k==='interviewAt' && (from.rounds?.length || to.rounds?.length)));
            if (!actual.batch) return;
            const batch=catalog.get(actual.batch);
            batch.onsuccess=()=>{
                const change=batch.result?.changes.find((c:{id:string})=>c.id===from.id);
                if (!change || batch.result.messages.length!==1) return;
                preview.available=available;
                preview.previous=change.previous;
            };
        };
        for (const key of ['notes','sessions'] as const) {
            const scan=tx.objectStore('job_'+key).openCursor();
            scan.onsuccess=()=>{
                const cur=scan.result;
                if (!cur) return;
                const item=cur.value;
                if ((item.planId ?? 'main')===source.planId && (key==='notes' ? autoNote(item,from.id) : autoSession(item,from.id))) {
                    preview[key].push({id:item.id,title:item.title,updatedAt:item.updatedAt ?? item.createdAt});
                }
                cur.continue();
            };
        }
    });
}

export function commitMove(db:IDBDatabase,preview:JobMove,carry:JobCarry):Promise<void> {
    const {source,from,to,notes,sessions,previous}=preview;
    const tx=db.transaction(['job_profile','job_positions','messages','job_notes','job_sessions'],'readwrite');
    const catalog=tx.objectStore('job_profile');
    const jobs=tx.objectStore('job_positions');
    const now=Math.max(Date.now(),from.updatedAt+1,to.updatedAt+1);
    return new Promise((resolve,reject)=>{
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error ?? new Error('关联内容已变化，本次未改动，请重新核对'));
        const plans=catalog.get('plans');
        plans.onsuccess=()=>{
            if(plans.result.active!==source.planId) return tx.abort();
            if(source.review) {
                const check=catalog.get(source.review);
                check.onsuccess=()=>{
                    const p:JobSuggestion=check.result;
                    if (p?.kind!=='move' || p.from!==from.id || p.position!==to.id || p.updatedAt!==to.updatedAt ||
                        activePlan(plans.result).roles[source.role]?.revision!==p.revision) return tx.abort();
                    catalog.delete(p.id);
                };
            }
        };
        for (const job of [from,to]) {
            const read=jobs.get(job.id);
            read.onsuccess=()=>{
                const current:JobPosition=read.result;
                if (!current || current.updatedAt!==job.updatedAt || (current.planId ?? 'main')!==source.planId) return tx.abort();
                if (!carry.fields.length) return;
                for(const field of carry.fields) {
                    if (!preview.available.includes(field)) return tx.abort();
                    if (job===from && previous?.[field]===undefined) delete current[field];
                    else Object.assign(current,{[field]:job===from ? previous![field] : from[field]});
                }
                jobs.put({...current,updatedAt:now});
            };
        }
        const get=catalog.get(source.id);
        get.onsuccess=()=>{
            const row:JobSource=get.result;
            if (!row || row.role!==source.role || row.review!==source.review || row.batch!==source.batch ||
                !targets(row).includes(from.id) || targets(row).includes(to.id) ||
                JSON.stringify(targets(row))!==JSON.stringify(targets(source))) return tx.abort();
            if (row.batch) releaseBatch(tx,row);
            const evidence=row.evidence?.filter(e=>e.position!==from.id) ?? [];
            if (carry.fields.length) evidence.push({position:to.id,fields:carry.fields,updatedAt:now});
            link(tx,row,targets(row).map(id=>id===from.id ? to.id : id),undefined,evidence);
        };
        for(const key of ['notes','sessions'] as const) {
            const store=tx.objectStore('job_'+key);
            for(const id of carry[key]) {
                const expected=(key==='notes'?notes:sessions).find(item=>item.id===id)!;
                const req=store.get(id);
                req.onsuccess=()=>{
                    const current=req.result;
                    if (!current || (current.planId ?? 'main')!==source.planId || (current.updatedAt ?? current.createdAt)!==expected.updatedAt ||
                        !(key==='notes'?autoNote(current,from.id):autoSession(current,from.id))) return tx.abort();
                    if(current.positionId===from.id) current.positionId=to.id;
                    if(key==='sessions') {
                        if(current.practiceTarget?.positionId===from.id) current.practiceTarget.positionId=to.id;
                        if(current.pendingReview && autoNote(current.pendingReview,from.id)) current.pendingReview.positionId=to.id;
                    }
                    current.updatedAt=Math.max(now,expected.updatedAt+1);
                    store.put(current);
                };
            }
        }
    });
}
