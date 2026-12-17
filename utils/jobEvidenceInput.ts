import type {Message,VisionApiConfig} from '../types';
import {DB} from './db';
import {checkJobTask} from './jobDirectives';
import {JobImageError,jobImageReader} from './jobForward';
import {currentSource,isPendingSource} from './jobInbox';
import {currentJobBatch,finishJobBatch,type JobRetry} from './jobQueue';

export type JobEvidenceRequest=JobRetry & {evidence:Map<number,Message>};
export type JobEvidenceReply=JobRetry & {sentMessages?:number[]};

export async function prepareJobEvidenceInput(
    task:JobRetry, history:Message[], vision:VisionApiConfig|undefined, charName:string, signal:AbortSignal,
){
    const {role,plan,revision,commandId}=task;
    const authorize=async()=>{
        signal.throwIfAborted();
        await checkJobTask(task);
        signal.throwIfAborted();
    };
    await authorize();
    const inbox=await DB.getJobInbox(plan,role);
    const rows=new Map(inbox.map(row=>[row.message,row]));
    const read=jobImageReader(vision,false,charName,authorize);
    const evidence=new Map<number,Message>();
    const messages:number[]=[];
    const issues:string[]=[];
    for(const id of task.messages){
        signal.throwIfAborted();
        const row=rows.get(id);
        if(!row || !currentJobBatch(task,row) || !isPendingSource(row))throw new Error('勾选的资料已变动，请重新选择');
        if(row.kind==='image'||row.kind==='chat_forward'){
            const original=await DB.getMessageById(id);
            if(!original || !currentSource(row,original))throw new Error('资料 #'+id+' 已修改或不可见，请重新核对');
            try {
                evidence.set(id,await read(original));
            } catch(error){
                if(!(error instanceof JobImageError))throw error;
                signal.throwIfAborted();
                await DB.flagJobSources(plan,role,revision,[id],error.message,task);
                issues.push(error.message);
                continue;
            }
        }
        messages.push(id);
    }
    if(issues.length && typeof window!=='undefined')window.dispatchEvent(new CustomEvent('sully-job-updated'));
    if(!messages.length){
        finishJobBatch(task);
        return {issues};
    }
    // 自动整理以资料本身为入口，失败的图片不能再作为普通聊天历史送去识图。
    const anchor=commandId && task.messages.includes(commandId) ? messages[messages.length-1] : commandId;
    const request:JobEvidenceRequest={...task,commandId:anchor,messages,evidence};
    // 即时对话只保存编号。队列仍以原领取批次结算，回写范围只认实际送出的资料。
    const reply:JobEvidenceReply=issues.length ? {...task,sentMessages:messages} : task;
    const selected=history.filter(m=>!commandId || m.id===anchor);
    return {issues,request,reply,history:selected.map(m=>evidence.get(m.id) ?? m)};
}
