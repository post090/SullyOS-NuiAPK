// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {saveJobCommand,useJobQueue} from '../hooks/useJobQueue';
import {jobQueueSnapshot,readJobQueue,finishJobBatch,startJobQueue,changeJobQueue,enqueueJobSource,type JobRetry} from './jobQueue';
import {privateLocalExcluded} from './userSpaceBackup';
import {prepareJobRetry} from './jobInbox';
const m=vi.hoisted(()=>({save:vi.fn(),getInbox:vi.fn(),getCommand:vi.fn(),pending:vi.fn()}));
vi.mock('./db',()=>({DB:{saveMessage:m.save,getJobInbox:m.getInbox,getMessageById:m.getCommand},openDB:async()=>({})}));
vi.mock('./instantChatPending',async imp=>({...await imp<typeof import('./instantChatPending')>(),getInstantChatPending:m.pending}));
vi.mock('./jobInbox',async imp=>({...await imp<typeof import('./jobInbox')>(),prepareJobRetry:vi.fn()}));

const task:JobRetry={kind:'retry',plan:'main',role:'c',revision:2,messages:Array.from({length:28},(_,i)=>i+1)};
const command={id:34,charId:'c',role:'user',content:'请整理',type:'text',metadata:{jobDispatch:'id'}};
const state=()=>readJobQueue(jobQueueSnapshot('c'),'c');
let root:ReturnType<typeof createRoot>;
const fail=vi.fn();
const reply=vi.fn();
function Worker({blocked,role}:{blocked:boolean;role:string}){
    useJobQueue(role,blocked,reply,fail);
    return null;
}
const mount=(blocked=false,role='c')=>act(async()=>{root.render(React.createElement(Worker,{blocked,role}));});
beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.clearAllMocks();
    localStorage.clear();
    m.pending.mockReturnValue(null);
    m.getCommand.mockResolvedValue(command);
    m.getInbox.mockImplementation(async()=>task.messages.map(message=>({planId:task.plan,role:'c',message,kind:'text',length:30})).reverse());
    vi.mocked(prepareJobRetry).mockImplementation(async(_,__,ids)=>ids);
    reply.mockImplementation(async(_,batch)=>finishJobBatch(batch));
    root=createRoot(document.body.appendChild(document.createElement('div')));
    startJobQueue(task,34,'id');
});
afterEach(async()=>{
    await act(async()=>root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
it('保存指令期间切角色，提交后只在原单聊按原标记接续一次',async()=>{
    changeJobQueue(state()!,'stop');
    await mount();
    let commit!:(id:number)=>void;
    m.save.mockReturnValueOnce(new Promise<number>(resolve=>{commit=resolve;}));
    const saved=saveJobCommand({...task,messages:[2,1]},command.content);
    await mount(false,'other');
    expect(state()).toBeUndefined();
    await act(async()=>{commit(command.id);await saved;});
    const message=m.save.mock.calls[0][0];
    expect(message.charId).toBe(task.role);
    const dispatch=message.metadata.jobDispatch;
    expect(dispatch).toBeTruthy();
    expect(state()).toMatchObject({commandId:command.id,dispatch,messages:[2,1]});
    expect(jobQueueSnapshot('other')).toBeNull();
    expect(reply).not.toHaveBeenCalled();
    m.getCommand.mockResolvedValueOnce({...message,id:command.id});
    await mount();
    await mount(false,'other');
    await mount();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][1]).toMatchObject({commandId:command.id,dispatch,messages:[2,1]});
    expect(state()).toBeUndefined();
});
it('指令写入回滚不排队，切回单聊不发送',async()=>{
    changeJobQueue(state()!,'stop');
    m.save.mockRejectedValueOnce(new Error('委托已变化'));
    await expect(saveJobCommand(task,command.content)).rejects.toThrow('委托已变化');
    expect(state()).toBeUndefined();
    await mount();
    expect(reply).not.toHaveBeenCalled();
});
it('读取委托消息时结束排队，迟到的读取结果不能重新发起整理',async()=>{
    m.getCommand.mockImplementationOnce(async()=>{
        changeJobQueue(state()!,'stop');
        return command;
    });
    await mount();
    expect(m.getCommand).toHaveBeenCalledWith(command.id);
    expect(state()).toBeUndefined();
    expect(reply).not.toHaveBeenCalled();
});
it('整批有序交接，本机队列不送往其他设备',async()=>{
    expect(privateLocalExcluded('sully_job_queue/c')).toBe(true);
    await mount();
    expect(fail).not.toHaveBeenCalled();
    expect(reply.mock.calls.flatMap(c=>c[1].messages)).toEqual(task.messages);
    expect(reply.mock.calls.map(c=>c[1].messages.length)).toEqual([12,12,4]);
    expect(state()).toBeUndefined();
});
it('停在本批之后，重复回执不能结清下一批',async()=>{
    reply.mockImplementationOnce(async(_,batch)=>{
        changeJobQueue(state()!,'pause');
        finishJobBatch(batch);
    });
    await mount();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(state()?.messages).toEqual(task.messages.slice(12));
    reply.mockImplementationOnce(async(_,batch)=>{
        finishJobBatch(reply.mock.calls[0][1]);
        expect(state()?.processing).toEqual(batch.messages);
        finishJobBatch(batch);
    });
    await act(async()=>changeJobQueue(state()!,'continue'));
    expect(reply.mock.calls.flatMap(c=>c[1].messages)).toEqual(task.messages);
    expect(state()).toBeUndefined();
});
it('云端在途不抢跑，补收后继续',async()=>{
    reply.mockImplementationOnce(async(_,jobTask)=>m.pending.mockReturnValue({jobTask}));
    await mount();
    expect(reply).toHaveBeenCalledTimes(1);
    await mount(true);
    await act(async()=>finishJobBatch(reply.mock.calls[0][1]));
    m.pending.mockReturnValue(null);
    await mount();
    expect(reply.mock.calls.flatMap(c=>c[1].messages)).toEqual(task.messages);
});
it('已删除的资料退出批次，之后的全部继续',async()=>{
    const removed=new Set([1,2,3]);
    m.getInbox.mockResolvedValueOnce(task.messages.map(message=>({planId:task.plan,role:'c',message,kind:'text',length:30})));
    vi.mocked(prepareJobRetry).mockImplementationOnce(async(_,__,ids)=>ids.filter(id=>!removed.has(id)));
    await mount();
    expect(reply.mock.calls.flatMap(c=>c[1].messages)).toEqual(task.messages.slice(3));
});
it('消息消失、换轮和未确认的网络结果均不自动重发',async()=>{
    m.getCommand.mockResolvedValueOnce(undefined);
    await mount();
    expect(reply).not.toHaveBeenCalled();
    expect(state()).toBeUndefined();
    vi.mocked(prepareJobRetry).mockRejectedValueOnce(new Error('委托已变更'));
    await act(async()=>startJobQueue(task,34,'id'));
    expect(state()?.problem).toBe('委托已变更');
    expect(reply).not.toHaveBeenCalled();
    reply.mockResolvedValueOnce(undefined);
    await act(async()=>changeJobQueue(state()!,'continue'));
    expect(reply).toHaveBeenCalledTimes(1);
    expect(state()?.paused).toBe(true);
    expect(state()?.messages).toEqual(task.messages);
});
it('离线收件，恢复后只发未处理原件，处理中追加的资料单独接上',async()=>{
    changeJobQueue(state()!,'stop');
    const connection=vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
    m.getCommand.mockImplementation(async id=>({...command,id,metadata:undefined}));
    m.getInbox.mockResolvedValue([1,2,3,4,5].map(message=>({
        planId:'main',role:'c',message,kind:'text',length:10,
        issue:message===2?'上次失败':undefined,position:message===3?'p':undefined,
    })));
    for(const id of [1,2,3,4,4])enqueueJobSource('main','c',2,id);
    await mount();
    expect(reply).not.toHaveBeenCalled();
    expect(state()?.total).toBe(4);
    reply.mockImplementationOnce(async(_,batch)=>{
        enqueueJobSource('main','c',2,5);
        finishJobBatch(batch);
    });
    connection.mockReturnValue(true);
    await act(async()=>{window.dispatchEvent(new Event('online'));});
    expect(reply.mock.calls.map(([anchor,batch])=>[anchor.id,batch.commandId,batch.messages])).toEqual([[4,4,[1,4]],[5,5,[5]]]);
    expect(state()).toBeUndefined();
});
it('手选失败件后追加新资料，未确认费用时保留暂停，不自动重发',async()=>{
    changeJobQueue(state()!,'stop');
    startJobQueue({...task,messages:[1]},34,'manual');
    m.getCommand.mockResolvedValueOnce({...command,metadata:{jobDispatch:'manual'}});
    reply.mockImplementationOnce(async()=>enqueueJobSource('main','c',2,2));
    await mount();
    await act(async()=>enqueueJobSource('main','c',2,3));
    expect(state()).toMatchObject({paused:true,messages:[1,2,3],automatic:[2,3]});
    expect(state()?.problem).toContain('费用未确认');
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][1].messages).toEqual([1]);
});
