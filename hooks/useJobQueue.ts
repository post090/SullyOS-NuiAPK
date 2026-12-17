import {useEffect,useRef,useSyncExternalStore} from 'react';
import {DB,openDB} from '../utils/db';
import {canSubmit,prepareJobRetry,type JobChatTask} from '../utils/jobInbox';
import {getInstantChatPending} from '../utils/instantChatPending';
import {subscribeJobQueue,jobQueueSnapshot,readJobQueue,startJobQueue,claimJobBatch,planJobBatch,omitFromQueue,pauseJobBatch,changeJobQueue,type JobRetry} from '../utils/jobQueue';
import type {Message} from '../types';

export async function saveJobCommand(task:JobChatTask,text:string){
    const {plan,role,revision}=task;
    const dispatch=task.kind==='retry'?crypto.randomUUID():undefined;
    const commandId=await DB.saveMessage({charId:role,role:'user',type:'text',content:text,...(dispatch&&{metadata:{jobDispatch:dispatch}})},
        undefined,{plan,role,revision,command:true});
    if(task.kind==='retry')startJobQueue(task,commandId,dispatch!);
    return commandId;
}

export function useJobQueueState(role?:string){
    const raw=useSyncExternalStore(subscribeJobQueue,()=>jobQueueSnapshot(role),()=>null);
    return {raw,queue:readJobQueue(raw,role)};
}

const running=new Set<string>();
function subscribeConnection(update:()=>void){
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return ()=>{
        window.removeEventListener('online',update);
        window.removeEventListener('offline',update);
    };
}
export function useJobQueue(role:string|undefined,blocked:boolean,send:(command:Message,task:JobRetry)=>Promise<void>,notify:(problem:string)=>void){
    const {raw,queue}=useJobQueueState(role);
    const online=useSyncExternalStore(subscribeConnection,()=>navigator.onLine,()=>false);
    const active=useSyncExternalStore(subscribeJobQueue,()=>!!role&&running.has(role),()=>false);
    const handlers=useRef({send,notify});
    handlers.current={send,notify};
    useEffect(()=>{
        if(!role || !queue || !raw || blocked || queue.paused || active || getInstantChatPending(role))return;
        let stopped=false;
        const q=queue;
        const run=async()=>{
            if(q.processing){
                pauseJobBatch(q,'上次整理中断，费用未确认，请核对后继续');
                return;
            }
            if(!online)return;
            const rows=await DB.getJobInbox(q.plan,q.role);
            if(stopped)return;
            const proposed=planJobBatch(q,rows);
            if(!proposed.length){claimJobBatch(raw!,q,[]);return;}
            const automatic=q.automatic?.includes(proposed[0]);
            const valid=await prepareJobRetry(await openDB(),q,proposed,automatic);
            if(stopped||jobQueueSnapshot(q.role)!==raw)return;
            if(valid.length!==proposed.length){
                window.dispatchEvent(new CustomEvent('sully-job-updated'));
                omitFromQueue(raw!,q,proposed.filter(id=>!valid.includes(id)));
                return;
            }
            const anchor=automatic?proposed[proposed.length-1]:q.commandId;
            const command=await DB.getMessageById(anchor);
            if(stopped||!navigator.onLine||getInstantChatPending(q.role)||jobQueueSnapshot(q.role)!==raw)return;
            if(!command||!canSubmit(command,q.role)||(!automatic && command.metadata?.jobDispatch!==q.dispatch)){
                if(automatic){omitFromQueue(raw!,q,[anchor]);return;}
                changeJobQueue(q,'stop');
                handlers.current.notify('委托消息已不可见，剩余资料留在收件箱');
                return;
            }
            running.add(q.role);
            try{
                const task=claimJobBatch(raw!,q,valid,rows);
                if(!task)return;
                await handlers.current.send(command,task);
                if(getInstantChatPending(q.role)?.jobTask?.dispatch===q.dispatch)return;
                const latest=readJobQueue(jobQueueSnapshot(q.role),q.role);
                if(latest?.dispatch===q.dispatch && latest.processing)pauseJobBatch(q,'未收到完整结果，费用未确认，请核对后继续');
            }finally{
                running.delete(q.role);
                window.dispatchEvent(new Event('sully-job-queue'));
            }
        };
        run().catch(error=>{
            const message=error instanceof Error?error.message:'整理未完成';
            pauseJobBatch(q,message);
            handlers.current.notify(message);
        });
        return ()=>{stopped=true;};
    },[role,raw,blocked,active,online]);
}
