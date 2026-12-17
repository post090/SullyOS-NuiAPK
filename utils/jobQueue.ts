import {isPendingSource,nextJobBatch, type JobSource, type JobChatTask} from './jobInbox';

export type JobRetry = Extract<JobChatTask,{kind:'retry'}>;
type Queue = JobRetry & {
    commandId:number;
    dispatch:string;
    total:number;
    processing?:number[];
    paused?:boolean;
    problem?:string;
};

const key=(role:string)=>'sully_job_queue/'+encodeURIComponent(role);
const change='sully-job-queue';
export function subscribeJobQueue(update:()=>void) {
    window.addEventListener(change,update);
    return ()=>window.removeEventListener(change,update);
}
export function jobQueueSnapshot(role?:string){
    return role ? localStorage.getItem(key(role)) : null;
}
export function readJobQueue(raw:string|null,role?:string): Queue|undefined {
    if(!raw)return;
    const q=JSON.parse(raw);
    if(q?.role!==role || q?.kind!=='retry' || !q.dispatch || !Number.isSafeInteger(q.commandId)
       || !Array.isArray(q.messages) || !q.messages.every(Number.isSafeInteger)) throw new Error('整理进度损坏，请重新选择资料');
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
export function changeJobQueue(q:Queue,action:'pause'|'continue'|'stop'){
    const current=readJobQueue(jobQueueSnapshot(q.role),q.role);
    if(current?.dispatch!==q.dispatch)return;
    if(action==='stop')save(q.role);
    else save(q.role,{...current,paused:action==='pause',problem:undefined});
}
export function omitFromQueue(raw:string,q:Queue,skipped:number[]){
    if(jobQueueSnapshot(q.role)!==raw)return;
    const ids=new Set(skipped);
    const messages=q.messages.filter(id=>!ids.has(id));
    save(q.role,messages.length?{...q,messages}:undefined);
}
export function planJobBatch(q:Queue,rows:JobSource[]){
    const byId=new Map(rows.filter(row=>row.role===q.role && row.planId===q.plan && isPendingSource(row)).map(row=>[row.message,row]));
    const selected=q.messages.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]);
    return nextJobBatch(selected);
}
export function claimJobBatch(raw:string,q:Queue,valid:number[]):JobRetry|undefined {
    if(q.paused||q.processing||jobQueueSnapshot(q.role)!==raw)return;
    const {role,plan,revision,commandId,dispatch}=q;
    if(!valid.length){save(role);return;}
    save(role,{...q,processing:valid});
    return {kind:'retry',role,plan,revision,commandId,dispatch,messages:valid};
}
export function finishJobBatch(task:JobChatTask|undefined){
    if(task?.kind!=='retry'||!task.dispatch)return;
    const q=readJobQueue(jobQueueSnapshot(task.role),task.role);
    if(!q?.processing || q.dispatch!==task.dispatch || q.commandId!==task.commandId ||
       q.processing.join(',')!==task.messages.join(','))return;
    const finished=new Set(q.processing);
    const messages=q.messages.filter(id=>!finished.has(id));
    save(q.role,messages.length?{...q,messages,processing:undefined}:undefined);
}
export function pauseJobBatch(q:Queue,problem:string){
    const current=readJobQueue(jobQueueSnapshot(q.role),q.role);
    if(current?.dispatch!==q.dispatch)return;
    save(q.role,{...current,processing:undefined,paused:true,problem});
}
