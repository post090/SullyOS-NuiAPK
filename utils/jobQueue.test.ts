// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {useJobQueue} from '../hooks/useJobQueue';
import {jobQueueSnapshot,readJobQueue,finishJobBatch,startJobQueue,changeJobQueue,type JobRetry} from './jobQueue';
import {privateLocalExcluded} from './userSpaceBackup';
import {prepareJobRetry} from './jobInbox';
const m=vi.hoisted(()=>({getInbox:vi.fn(),getCommand:vi.fn(),pending:vi.fn()}));
vi.mock('./db',()=>({DB:{getJobInbox:m.getInbox,getMessageById:m.getCommand},openDB:async()=>({})}));
vi.mock('./instantChatPending',async imp=>({...await imp<typeof import('./instantChatPending')>(),getInstantChatPending:m.pending}));
vi.mock('./jobInbox',async imp=>({...await imp<typeof import('./jobInbox')>(),prepareJobRetry:vi.fn()}));

const task:JobRetry={kind:'retry',plan:'main',role:'c',revision:2,messages:Array.from({length:28},(_,i)=>i+1)};
const command={id:34,charId:'c',role:'user',content:'请整理',type:'text',metadata:{jobDispatch:'id'}};
const state=()=>readJobQueue(jobQueueSnapshot('c'),'c');
let root:ReturnType<typeof createRoot>;
const fail=vi.fn();
const reply=vi.fn();
function Worker({blocked}:{blocked:boolean}){
    useJobQueue('c',blocked,reply,fail);
    return null;
}
const mount=(blocked=false)=>act(async()=>{root.render(React.createElement(Worker,{blocked}));});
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
