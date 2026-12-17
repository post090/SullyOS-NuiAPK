import {afterEach,expect,it,vi} from 'vitest';
import {createRequire} from 'node:module';
import {ReiClient} from '@rei-standard/amsg-client';
import {createD1Adapter,deriveUserEncryptionKey,encryptForStorage} from '@rei-standard/amsg-server/cloudflare';
import {amsgStateNamespace} from '../../../utils/amsgFirePack';
import {stoppedReplyKey} from '../../../utils/amsgStoppedReply';
import {AMSG_CHAT_PRESENCE_KEY} from '../../../utils/amsgChatPresence';
import {bytesToBase64Url as encode,base64UrlToBytes as decode} from '../../../utils/vapidGen';
import worker from './index';

const require_=createRequire(import.meta.url);
const {DatabaseSync}=require_('node:sqlite');
const utf8=new TextEncoder();
const baseUrl='https://preview.test',charId='c1',userId=crypto.randomUUID(),version=crypto.randomUUID();
const accessKey='outbox_preview:'+version;
const token='view1.'+encode(crypto.getRandomValues(new Uint8Array(32)));
const box=crypto.getRandomValues(new Uint8Array(32));
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

async function setup(){
    const db=new DatabaseSync(':memory:');
    function statement(sql:string,params:any[]=[]):any{
        return {bind:(...args:any[])=>statement(sql,args),
            first:async()=>db.prepare(sql).get(...params)??null,
            all:async()=>({results:db.prepare(sql).all(...params),success:true,meta:{}}),
            run:async()=>({success:true,meta:db.prepare(sql).run(...params)})};
    }
    const d1:any={prepare:statement,batch:async (list:any[])=>Promise.all(list.map(item=>item.all()))};
    const rows=createD1Adapter(d1);
    await rows.initSchema();
    const vapid=require_('web-push').generateVAPIDKeys();
    const env={AMSG_MASTER_KEY:'e'.repeat(64),AMSG_SERVER_TOKEN:'mock-authority',DB:d1,
        VAPID_EMAIL:'mailto:test@example.test',VAPID_PUBLIC_KEY:vapid.publicKey,VAPID_PRIVATE_KEY:vapid.privateKey};
    vi.stubGlobal('fetch',async (input:any,init?:RequestInit)=>{
        const req=new Request(input,init);
        if(!req.url.startsWith(baseUrl+'/'))throw new Error('Unexpected request');
        return worker.fetch(req,env);
    });
    const headers={'X-User-Id':userId,'X-Client-Token':env.AMSG_SERVER_TOKEN,'Content-Type':'application/json'};
    const client=new ReiClient({baseUrl,userId,serverToken:env.AMSG_SERVER_TOKEN});
    expect((await fetch(baseUrl+'/init-tenant',{method:'POST',headers})).ok).toBe(true);
    await client.init();
    const key=await deriveUserEncryptionKey(userId,env.AMSG_MASTER_KEY);
    const proof=encode(await crypto.subtle.digest('SHA-256',utf8.encode(token)));
    const grant=JSON.stringify({version,proof,box:encode(box)});
    let clock=Date.now();
    const write=async (key:string,value:string|null)=>{
        const result=await client.putClientState([{namespace:amsgStateNamespace(charId),key,value,updatedAt:++clock}]);
        expect(result.success).toBe(true);
    };
    const add=async (messageId:string,extra:Record<string,unknown>={})=>{
        const push={messageId,messageKind:'content',messageSubtype:'chat',messageType:'instant',source:'scheduled',
            metadata:{charId,source:'active_msg_2',amsgMode:'instant',amsgInstantChat:true,amsgReasoning:'私密思考',directives:['内部动作']},
            message:'原稿和指令',notification:{body:'外显正文'},...extra};
        await rows.appendOutboxMessages!(userId,[{message_id:messageId,task_uuid:'task-'+messageId,
            payload:await encryptForStorage(JSON.stringify(push),key),created_at:clock}]);
    };
    const preview=async(options:Record<string,unknown>={},auth=token,account=userId)=>{
        const nonce=crypto.randomUUID();
        const response=await fetch(baseUrl+'/outbox/preview',{method:'POST',headers:{...headers,'X-Client-Token':auth,'X-User-Id':account},
            body:JSON.stringify({charId,version,since:0,nonce,...options})});
        const result=await response.json() as any;
        if(!response.ok)return {code:response.status,error:result.error.code};
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(JSON.stringify(result)).not.toMatch(/原稿|外显正文|内部动作|私密思考|task-/);
        const [v,iv,cipher]=result.data.split('.');
        expect(v).toBe('v1');
        const secret=await crypto.subtle.importKey('raw',box,'AES-GCM',false,['decrypt']);
        const open=(challenge:string)=>crypto.subtle.decrypt({name:'AES-GCM',iv:Uint8Array.from(decode(iv)),
            additionalData:utf8.encode(JSON.stringify(['outbox-preview/1',charId,version,challenge,options.since??0]))},
            secret,Uint8Array.from(decode(cipher)));
        await expect(open('replay')).rejects.toThrow();
        return JSON.parse(new TextDecoder().decode(await open(nonce)));
    };
    return {db,rows,preview,write,add,grant,env};
}

it('只有仍在排队的任务能安全撤回，抢先领走、重试、已经产出或其他用户的不动',async()=>{
    const {db,env}=await setup();
    const insert=(user=userId,kind='instant')=>{
        const uuid=crypto.randomUUID();
        db.prepare(`INSERT INTO scheduled_messages
          (user_id,uuid,encrypted_payload,next_send_at,message_type,status,retry_count,created_at,updated_at)
          VALUES(?,?,'fixture','2026-11-01T00:00:00Z',?,'pending',0,'created','created')`).run(user,uuid,kind);
        return uuid;
    };
    const attempt=async(uuid:string,auth=env.AMSG_SERVER_TOKEN)=>{
        const response=await fetch(baseUrl+'/withdraw-queued',{method:'POST',
            headers:{'X-User-Id':userId,'X-Client-Token':auth,'Content-Type':'application/json'},
            body:JSON.stringify({uuid})});
        const result=await response.json() as {data?:{withdrawn:string|null}};
        return response.ok?result.data?.withdrawn:response.status;
    };
    try{
        const uuid=insert();
        expect(await attempt(uuid,token)).toBe(401);
        expect(await attempt('not-id')).toBe(400);
        expect(await attempt(insert(crypto.randomUUID()))).toBeNull();
        expect(await attempt(insert(userId,'auto'))).toBeNull();
        for(const key of ['lease_until','lease_token','retry_count','last_error','retry_after','updated_at']){
            const already=insert();
            db.prepare(`UPDATE scheduled_messages SET ${key}=1 WHERE uuid=?`).run(already);
            expect(await attempt(already)).toBeNull();
            expect(db.prepare('SELECT uuid FROM scheduled_messages WHERE uuid=?').get(already)).toBeTruthy();
        }
        const delivered=insert();
        db.prepare("INSERT INTO message_outbox(user_id,message_id,task_uuid,payload,created_at) VALUES(?,'receipt',?,'ready',1)").run(userId,delivered);
        expect(await attempt(delivered)).toBeNull();
        const two=await Promise.all([attempt(uuid),attempt(uuid)]);
        expect(two).toHaveLength(2);
        expect(two).toContain(uuid);
        expect(two).toContain(null);
        expect(db.prepare("UPDATE scheduled_messages SET lease_token='claimed' WHERE uuid=?").run(uuid).changes).toBe(0);
    }finally{db.close();}
});

it('授权分角色，不转交操作凭据，原任务保留在主设备的收件箱',async()=>{
    const {db,rows,add,preview,write,grant,env}=await setup();
    try {
        await add('one');
        expect((await preview()).code).toBe(403);
        await write(accessKey,grant);
        expect((await preview({charId:'c2'})).code).toBe(403);
        expect((await preview({version:crypto.randomUUID()})).code).toBe(403);
        expect((await preview({},token,crypto.randomUUID())).code).toBe(403);
        expect((await preview({},env.AMSG_SERVER_TOKEN)).code).toBe(403);
        expect((await preview({},'view1.'+'a'.repeat(43))).code).toBe(403);
        expect((await preview({since:-1})).code).toBe(400);
        expect((await preview({charId:'a\nb'})).code).toBe(400);
        await write('outbox_preview:'+crypto.randomUUID(),JSON.stringify({version:'other'}));
        const first=await preview();
        expect(first).toEqual({items:[{messageId:'one',at:expect.any(Number),text:'外显正文'}],next:null,incomplete:false});
        expect(await preview()).toEqual(first);
        expect(await rows.listUnackedOutbox!(userId,0,100)).toHaveLength(1);
        expect((await fetch(baseUrl+'/outbox',{headers:{'X-User-Id':userId,'X-Client-Token':token}})).status).toBe(401);
        await rows.ackOutboxMessages!(userId,['one'],Date.now());
        expect((await preview()).items).toEqual([]);
        await write(accessKey,null);
        expect((await preview()).code).toBe(403);
    } finally {db.close();}
});

it('只展示该角色私聊通知外显，过滤工具、停止的回复和见面期间的消息',async()=>{
    const {db,write,add,preview,grant}=await setup();
    try {
        await write(accessKey,grant);
        const scheduled={source:'active_msg_2',charId,amsgMode:'auto',amsgExpirePolicy:'expire'};
        await add('other',{metadata:{...scheduled,charId:'c2'},messageType:'auto'});
        await add('reasoning',{messageKind:'reasoning'});
        await add('tool',{metadata:{...scheduled,amsgKind:'cloud-gen'},messageType:'auto'});
        await add('group',{metadata:{...scheduled,groupId:'g'},messageType:'auto'});
        await add('silent',{notification:{show:false,body:'内部动作'}});
        await add('raw',{notification:null});
        await add('stopped');
        await write(stoppedReplyKey('task-stopped'),'1');
        await add('clock',{messageType:'auto',metadata:scheduled});
        expect((await preview()).items.map((m:ViewItem)=>m.messageId)).toEqual(['clock']);
        await write(AMSG_CHAT_PRESENCE_KEY,JSON.stringify({v:1,charId,activeAt:Date.now(),scene:'date',lastUserMessageAt:null}));
        expect((await preview()).items).toEqual([]);
    } finally {db.close();}
});

type ViewItem={messageId:string};
it('全为空的第一页仍能续读，原件损坏有提示，不阻塞其他通知',async()=>{
    const {db,rows,write,add,preview,grant}=await setup();
    try {
        await write(accessKey,grant);
        for(let i=0;i<50;i++)await add('ignored'+i,{messageSubtype:'other'});
        await rows.appendOutboxMessages!(userId,[{message_id:'corrupt',task_uuid:'bad',created_at:Date.now(),payload:'broken'}]);
        await add('next');
        const first=await preview();
        expect(first.items).toEqual([]);
        expect(first.next).toBeGreaterThan(0);
        const second=await preview({since:first.next});
        expect(second.items.map((entry:ViewItem)=>entry.messageId)).toEqual(['next']);
        expect(second.incomplete).toBe(true);
        expect(second.next).toBe(null);
        expect(await rows.listUnackedOutbox!(userId,0,100)).toHaveLength(52);
    } finally {db.close();}
});
