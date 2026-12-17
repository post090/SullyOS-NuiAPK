import type {JobSource,JobChatTask} from './jobInbox';

export type JobRetry = Extract<JobChatTask,{kind:'retry'}>;
type Queue = JobRetry & {
    commandId:number;
    dispatch:string;
    total:number;
    automatic?:number[];
    processing?:number[];
    paused?:boolean;
    problem?:string;
};

const key=(role:string)=>'sully_job_queue/'+encodeURIComponent(role);
const change='sully-job-queue';
export function subscribeJobQueue(update:()=>void) {
    const receive=(event:StorageEvent)=>{if(!event.key || event.key.startsWith('sully_job_queue/'))update();};
    window.addEventListener(change,update);
    window.addEventListener('storage',receive);
    return ()=>{
        window.removeEventListener(change,update);
        window.removeEventListener('storage',receive);
    };
}
export function jobQueueSnapshot(role?:string){
    return role ? localStorage.getItem(key(role)) : null;
}
export function readJobQueue(raw:string|null,role?:string): Queue|undefined {
    if(!raw)return;
    const q=JSON.parse(raw);
    if(q?.role!==role || q?.kind!=='retry' || !q.dispatch || !Number.isSafeInteger(q.commandId)
       || !Array.isArray(q.messages) || !q.messages.every(Number.isSafeInteger)
       || (q.automatic!==undefined && (!Array.isArray(q.automatic) || !q.automatic.every(Number.isSafeInteger)))) throw new Error('整理进度损坏，请重新选择资料');
    return q;
}
function save(role:string,q?:Queue){
    if(q)localStorage.setItem(key(role),JSON.stringify(q));
    else localStorage.removeItem(key(role));
    window.dispatchEvent(new Event(change));
}
export function startJobQueue(task:JobRetry,commandId:number,dispatch:string){
    const {role}=task;
    const old=readJobQueue(jobQueueSnapshot(role),role);
    if(old && old.plan===task.plan && old.revision===task.revision)throw new Error('这批还没结束，请先查看整理进度');
    const messages=[...new Set(task.messages)];
    save(role,{...task,commandId,dispatch,messages,total:messages.length});
}
export function enqueueJobSource(plan:string,role:string,revision:number,message:number){
    const current=readJobQueue(jobQueueSnapshot(role),role);
    if(current?.plan===plan && current.revision===revision){
        if(current.messages.includes(message))return;
        save(role,{...current,messages:[...current.messages,message],automatic:[...current.automatic ?? [],message],total:current.total+1});
    }else{
        save(role,{kind:'retry',plan,role,revision,commandId:message,dispatch:crypto.randomUUID(),
            messages:[message],automatic:[message],total:1});
    }
}
export function retireJobQueue(plan:string,role:string){
    const current=readJobQueue(jobQueueSnapshot(role),role);
    if(current?.plan===plan)save(role);
}
export function changeJobQueue(q:Queue,action:'pause'|'continue'|'stop'){
    const current=readJobQueue(jobQueueSnapshot(q.role),q.role);
    if(current?.dispatch!==q.dispatch)return;
    if(action==='stop')save(q.role);
    else save(q.role,{...current,paused:action==='pause',problem:undefined});
}
function removeBatch(q:Queue,ids:number[]){
    const removed=new Set(ids);
    const messages=q.messages.filter(id=>!removed.has(id));
    const automatic=q.automatic?.filter(id=>!removed.has(id));
    save(q.role,messages.length || (q.paused && q.automatic?.length) ? {...q,messages,automatic,processing:undefined}:undefined);
}
export function omitFromQueue(raw:string,q:Queue,skipped:number[]){
    if(jobQueueSnapshot(q.role)===raw)removeBatch(q,skipped);
}
export const isPendingSource = (row: JobSource) => !row.archived && !row.skipped && !row.position && !row.duplicateOf && !row.review && !row.blocked;

export function nextJobBatch(items: Pick<JobSource,'message'|'kind'|'length'>[]) {
    let length = 0;
    const batch: number[] = [];
    for (const row of items) {
        const cost = row.kind === 'image' ? 3000 : row.kind==='collaboration_file' ? 24000 : row.length ?? 16000;
        if (batch.length && (batch.length >= 12 || length + cost > 24000)) break;
        batch.push(row.message);
        length += cost;
    }
    return batch;
}

export function planJobBatch(q:Queue,rows:JobSource[]){
    const byId=new Map(rows.filter(row=>row.role===q.role && row.planId===q.plan && isPendingSource(row)).map(row=>[row.message,row]));
    const automatic=new Set(q.automatic);
    const selected=q.messages.flatMap(id=>{
        const row=byId.get(id);
        return row && !(automatic.has(id) && row.issue) ? [row] : [];
    });
    const manual=selected.filter(row=>!automatic.has(row.message));
    return nextJobBatch(manual.length?manual:selected);
}
export function currentJobBatch(task?:JobRetry,row?:JobSource) {
    if(!task?.dispatch)return true;
    const active=readJobQueue(jobQueueSnapshot(task.role),task.role);
    if(!active?.processing || active.dispatch!==task.dispatch || active.plan!==task.plan ||
        active.revision!==task.revision || active.attempt!==task.attempt)return false;
    if(row && (task.assignments?.[row.message] ?? '')!==(row.assignment ?? ''))return false;
    return task.messages.every(id=>active.processing!.includes(id));
}

export function jobRetryScope(task:JobRetry,ids=task.messages){
    return task.plan+'/'+task.revision+'/retry/'+(task.attempt ?? ids.join(','));
}

export function claimJobBatch(raw:string,q:Queue,valid:number[],rows:JobSource[]=[]):JobRetry|undefined {
    if(q.paused||q.processing||jobQueueSnapshot(q.role)!==raw)return;
    const {role,plan,revision,dispatch}=q;
    if(!valid.length){save(role);return;}
    const commandId=q.automatic?.includes(valid[0])?valid[valid.length-1]:q.commandId;
    const attempt=crypto.randomUUID();
    const selected=rows.filter(row=>valid.includes(row.message));
    const assignments=Object.fromEntries(selected.map(row=>[row.message,row.assignment ?? '']));
    const attachments=selected.some(row=>row.kind==='collaboration_file') ? {} : undefined;
    save(role,{...q,commandId,attempt,processing:valid});
    return {kind:'retry',role,plan,revision,commandId,dispatch,messages:valid,attempt,assignments,attachments};
}
export function finishJobBatch(task:JobChatTask|undefined){
    if(task?.kind!=='retry'||!task.dispatch)return;
    const q=readJobQueue(jobQueueSnapshot(task.role),task.role);
    if(!q?.processing || q.plan!==task.plan || q.revision!==task.revision || q.dispatch!==task.dispatch || q.attempt!==task.attempt || q.commandId!==task.commandId ||
       q.processing.join(',')!==task.messages.join(','))return;
    removeBatch(q,q.processing);
}
export function pauseJobBatch(q:Queue,problem:string){
    const current=readJobQueue(jobQueueSnapshot(q.role),q.role);
    if(current?.dispatch!==q.dispatch)return;
    save(q.role,{...current,processing:undefined,paused:true,problem});
}
