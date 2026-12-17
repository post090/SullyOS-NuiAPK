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
it('相同补件引用两个岗位各归一次，不凭跨轮的旧引用自动整理',async()=>{
    await changePlan(db,'main',{role:'c',access:{...access,revision:1,autoOrganize:true}});
    const quote=(id:number,content='招聘岗位：原画师')=>({replyTo:{id,name:'我',content}});
    await receive(1,'招聘岗位：原画师');
    await receive(2,'招聘岗位：音效师');
    await receive(3,'补充：带两份样张',quote(1));
    await receive(4,'补充：带两份样张',quote(2,'招聘岗位：音效师'));
    await receive(5,'更新了游戏',quote(2,'招聘岗位：音效师'));
    await receive(6,'补充：旧轮次的复试',quote(99));
    await receive(7,'窗台上的猫',{type:'image'});
    await receive(8,'改到周五',quote(7,'[图片]'));
    expect(queue()?.messages).toEqual([1,2,3,4]);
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
