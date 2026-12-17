import {useEffect,useRef,useSyncExternalStore} from 'react';
import {DB,openDB} from '../utils/db';
import {canSubmit,prepareJobRetry} from '../utils/jobInbox';
import {getInstantChatPending} from '../utils/instantChatPending';
import {subscribeJobQueue,jobQueueSnapshot,readJobQueue,claimJobBatch,planJobBatch,omitFromQueue,pauseJobBatch,changeJobQueue,type JobRetry} from '../utils/jobQueue';
import type {Message} from '../types';

export function useJobQueueState(role?:string){
    const raw=useSyncExternalStore(subscribeJobQueue,()=>jobQueueSnapshot(role),()=>null);
    return {raw,queue:readJobQueue(raw,role)};
}

const running=new Set<string>();
export function useJobQueue(role:string|undefined,blocked:boolean,send:(command:Message,task:JobRetry)=>Promise<void>,notify:(problem:string)=>void){
    const {raw,queue}=useJobQueueState(role);
    const active=useSyncExternalStore(subscribeJobQueue,()=>!!role&&running.has(role),()=>false);
    const handlers=useRef({send,notify});
    handlers.current={send,notify};
    useEffect(()=>{
        if(!role || !queue || !raw || blocked || queue.paused || active || getInstantChatPending(role))return;
        let stopped=false;
        const q=queue;
        const run=async()=>{
            if(q.processing){
                pauseJobBatch(q,'上次整理中断，请核对后继续');
                return;
            }
            const command=await DB.getMessageById(q.commandId);
            if(stopped)return;
            if(!command||!canSubmit(command,q.role)||command.metadata?.jobDispatch!==q.dispatch){
                changeJobQueue(q,'stop');
                handlers.current.notify('委托消息已不可见，剩余资料留在收件箱');
                return;
            }
            const rows=await DB.getJobInbox(q.plan,q.role);
            if(stopped)return;
            const proposed=planJobBatch(q,rows);
            const valid=await prepareJobRetry(await openDB(),q,proposed);
            if(stopped||getInstantChatPending(q.role))return;
            if(valid.length!==proposed.length){
                window.dispatchEvent(new CustomEvent('sully-job-updated'));
                omitFromQueue(raw!,q,proposed.filter(id=>!valid.includes(id)));
                return;
            }
            running.add(q.role);
            try{
                const task=claimJobBatch(raw!,q,valid);
                if(!task)return;
                await handlers.current.send(command,task);
                if(getInstantChatPending(q.role)?.jobTask?.dispatch===q.dispatch)return;
                const latest=readJobQueue(jobQueueSnapshot(q.role),q.role);
                if(latest?.dispatch===q.dispatch && latest.processing)pauseJobBatch(q,'未收到完整结果，请核对后继续');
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
    },[role,raw,blocked,active]);
}
