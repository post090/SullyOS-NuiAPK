// @vitest-environment jsdom
import {indexedDB} from 'fake-indexeddb';
import {beforeEach,expect,it} from 'vitest';
import type {Message} from '../types';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {receiveSource,type JobDelivery} from './jobInbox';
import {changePlan} from './jobPlanStore';
import {jobQueueSnapshot,readJobQueue} from './jobQueue';

const access={enabled:true,collect:true,inject:DEFAULT_JH_SETTINGS.inject,aiPerms:DEFAULT_JH_SETTINGS.aiPerms};
const queue=()=>readJobQueue(jobQueueSnapshot('c'),'c');
let db:IDBDatabase;
beforeEach(async()=>{
    localStorage.clear();
    db=await new Promise<IDBDatabase>((resolve,reject)=>{
        const open=indexedDB.open(crypto.randomUUID(),1);
        open.onupgradeneeded=()=>{
            open.result.createObjectStore('job_profile',{keyPath:'id'});
            open.result.createObjectStore('messages',{keyPath:'id'});
        };
        open.onsuccess=()=>resolve(open.result);
        open.onerror=()=>reject(open.error);
    });
    await changePlan(db,'main',{role:'c',access});
    return ()=>db.close();
});
function receive(id:number,content:string,options:Partial<Message>={},delivery:true|JobDelivery=true){
    return new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(['messages','job_profile'],'readwrite');
        const msg:Message={role:'user',charId:'c',type:'text',content,id,timestamp:id,...options};
        tx.objectStore('messages').add(msg);
        receiveSource(tx,msg,id,id,delivery);
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error ?? new Error('未登记'));
    });
}
it('连续收件不默认委托，只追加授权后提交且有依据的非重复资料',async()=>{
    await receive(1,'招聘岗位：原画师');
    expect(queue()).toBeUndefined();
    await changePlan(db,'main',{role:'c',access:{...access,revision:1,autoOrganize:true}});
    await Promise.all([
        receive(2,'面试好累'),receive(3,'照片',{type:'image'}),receive(4,'岗位：策划',{charId:'other'}),
        receive(5,'岗位：策划'),receive(6,'岗位：策划'),
        receive(7,'岗位：开发',{metadata:{jobDocument:true}},{plan:'main',role:'c',revision:2}),
        receive(8,JSON.stringify({messages:[{type:'text',content:'周五面试'}]}),{type:'chat_forward'}),
        receive(9,JSON.stringify({messages:[{type:'text',content:'晚安'}]}),{type:'chat_forward'}),
    ]);
    expect(queue()).toMatchObject({messages:[5,8],revision:2,total:2});
    await expect(receive(10,'岗位：运营',{},{plan:'main',role:'c',revision:1})).rejects.toThrow();
    expect(queue()?.messages).toEqual([5,8]);
});
it('撤销编辑权限关闭自动整理，恢复权限不自动开启，切轮清掉旧队列',async()=>{
    const grant={...access,autoOrganize:true};
    await changePlan(db,'main',{role:'c',access:{...grant,revision:1}});
    await receive(1,'岗位：设计');
    expect(queue()?.messages).toEqual([1]);
    const revoked=await changePlan(db,'main',{role:'c',access:{...grant,revision:2,aiPerms:{...access.aiPerms,posFields:false}}});
    expect(queue()).toBeUndefined();
    await changePlan(db,'main',{role:'c',access:{...revoked.entries[0].roles.c,aiPerms:access.aiPerms}});
    await receive(2,'岗位：研发');
    expect(queue()).toBeUndefined();
    await changePlan(db,'main',{role:'c',access:{...grant,revision:4}});
    await receive(3,'岗位：测试');
    expect(queue()?.messages).toEqual([3]);
    const next=await changePlan(db,'main',{create:'下一轮'});
    await changePlan(db,next.active,{activate:'main'});
    expect(queue()).toBeUndefined();
});
