import { afterEach, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createECDH, randomBytes } from 'node:crypto';
import { ReiClient } from '@rei-standard/amsg-client';
import { createSingleUserCloudflareWorker } from '@rei-standard/amsg-server/cloudflare';
import worker, { buildWorkerConfig } from './index';
import { ensureVoyageReceiptFence } from './voyageReceiptFence';
import { voyageRunNamespace, voyageTaskUuid } from '../../../utils/voyage/execution';

const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
type SqlArg=string|number|bigint|Uint8Array|null;
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it('通过实际 AMSG 加密 HTTP 注册，UUID 冲突保留原预约，取消和写入在 SQLite 中串行',async()=>{
    const sql=new DatabaseSync(':memory:');
    const prepare=(query:string,args:SqlArg[]=[])=>({
        bind:(...params:SqlArg[])=>prepare(query,params),
        first:async()=>sql.prepare(query).get(...args)??null,
        all:async()=>({results:sql.prepare(query).all(...args),success:true,meta:{}}),
        run:async()=>{
            const info=sql.prepare(query).run(...args);
            return {success:true,meta:{changes:Number(info.changes),last_row_id:Number(info.lastInsertRowid)}};
        },
    });
    const d1={prepare,batch:async(statements:ReturnType<typeof prepare>[])=>{
        sql.exec('BEGIN');
        try {const out=[];for(const st of statements)out.push(await st.run());sql.exec('COMMIT');return out;}
        catch(error){sql.exec('ROLLBACK');throw error;}
    }};
    const ecdh=createECDH('prime256v1');ecdh.generateKeys();
    const env={DB:d1,AMSG_MASTER_KEY:'a'.repeat(64),AMSG_SERVER_TOKEN:'local-test',VAPID_EMAIL:'mailto:dev@example.test',
        VAPID_PUBLIC_KEY:ecdh.getPublicKey().toString('base64url'),VAPID_PRIVATE_KEY:ecdh.getPrivateKey().toString('base64url')};
    const baseUrl='https://voyage-amsg.test',userId=crypto.randomUUID(),jobId='d'.repeat(64),charId='reader';
    const prompts:string[]=[],notifications:string[]=[];
    vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
        const request=new Request(input,init);
        if (request.url==='https://model.example.test/v1/chat/completions') {
            const prompt=await request.text();
            prompts.push(prompt);
            const content=prompt.includes('这趟旅行结束了') ? {action:'return',reply:'回想起来，雨声和后来那束阳光连在了一起。'}
                : prompt.includes('阳光落在玻璃花窗上') ? {action:'visit',reply:'我在窗前坐了好一阵。',share:{kind:'postcard',caption:'给你寄一束光。'}}
                : {action:'visit',reply:'我记住了钟楼旁的雨声。'};
            return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(content)},finish_reason:'stop'}],
                usage:{prompt_tokens:51,completion_tokens:18}});
        }
        if (request.url==='https://push.example.test/local') {
            notifications.push(request.url);
            return new Response(null,{status:201});
        }
        if (new URL(request.url).origin!==baseUrl) throw new Error('Unexpected test network request');
        return worker.fetch(request,env);
    });
    try {
        vi.useFakeTimers({toFake:['Date']});
        vi.setSystemTime(Date.parse('2026-12-01T01:30:00Z'));
        const headers={'X-Client-Token':'local-test','X-User-Id':userId};
        const init=await fetch(baseUrl+'/init-tenant',{method:'POST',headers});
        expect(init.status,await init.text()).toBe(200);
        const client=new ReiClient({baseUrl,userId,serverToken:'local-test'});
        await client.init();
        await client.putPushSubscription({endpoint:'https://push.example.test/local',keys:{p256dh:env.VAPID_PUBLIC_KEY,auth:randomBytes(16).toString('base64url')}});
        const uuid=voyageTaskUuid(jobId,0),firstSendTime=new Date(Date.now()+3600000).toISOString();
        const payload={uuid,firstSendTime,contactName:'旅人',messageType:'auto',messageSubtype:'job',recurrenceType:'none',
            apiUrl:'https://model.example.test/v1/chat/completions',apiKey:'fixture',primaryModel:'fixture',completePrompt:'test',
            metadata:{charId,amsgKind:'voyage-stop',amsgJobId:jobId,voyageStopIndex:0}};
        expect(await client.scheduleMessage(payload)).toMatchObject({success:true,data:{uuid}});
        const attempt=client.scheduleMessage({...payload,firstSendTime:new Date(Date.now()+7200000).toISOString()});
        await expect(attempt).resolves.toMatchObject({success:false,error:{code:'TASK_UUID_CONFLICT'}});
        expect(sql.prepare('SELECT count(*) AS n,next_send_at FROM scheduled_messages WHERE uuid=? AND user_id=?')
            .get(uuid,userId)).toMatchObject({n:1,next_send_at:firstSendTime});

        const date='2026-12-01',ns=voyageRunNamespace(charId,jobId);
        const stop={day:1,startLocal:'01:30',durationMinutes:60,place:'钟楼',scene:'雨点从铜檐上滑落。',placeNotes:'钟楼面朝港口。',
            route:'沿海堤步行',cost:'免费',weatherPlan:'可在屋檐下休息',choices:['听雨','继续漫步'],sourceNumbers:[1]};
        await client.putClientState([{namespace:ns,key:'plan',updatedAt:Date.now(),value:JSON.stringify({
            v:1,jobId,letterId:'test-letter',charId,planDigest:'e'.repeat(64),identityContext:'我是一位喜欢安静的旅人。',
            timeZone:'UTC',startDate:date,endDate:date,destination:'海边',stops:[stop,{...stop,startLocal:'15:00',place:'教堂',scene:'阳光落在玻璃花窗上。'}]})}]);
        sql.prepare('UPDATE scheduled_messages SET next_send_at=? WHERE uuid=?').run(new Date(Date.now()-1000).toISOString(),uuid);
        const service=createSingleUserCloudflareWorker(buildWorkerConfig);
        const tick=()=>service.scheduled({cron:'* * * * *',scheduledTime:Date.now()},env);
        const first=await tick();
        expect(prompts,JSON.stringify(first)).toHaveLength(1);
        expect(prompts[0]).toContain('雨点从铜檐上滑落。');
        expect(prompts[0]).not.toContain('玻璃花窗');
        expect(notifications).toHaveLength(0);
        vi.setSystemTime(Date.parse('2026-12-01T15:00:15Z'));
        await tick();
        expect(prompts).toHaveLength(2);
        expect(notifications).toHaveLength(1);
        vi.setSystemTime(Date.parse('2026-12-02T00:00:15Z'));
        await tick();
        expect(prompts).toHaveLength(3);
        expect(prompts[2]).toContain('我在窗前坐了好一阵');
        expect(notifications).toHaveLength(1);
        const receipt=await client.getClientState(ns,{key:'experience:0'});
        expect(JSON.parse(receipt.data.entries[0].value)).toMatchObject({action:'visit',reply:'我记住了钟楼旁的雨声。',usage:{promptTokens:51,completionTokens:18}});
        expect(sql.prepare('SELECT COUNT(*) AS n FROM message_outbox WHERE user_id=?').get(userId)).toMatchObject({n:4});

        await ensureVoyageReceiptFence(d1);
        const otherNs=voyageRunNamespace(charId,'b'.repeat(64));
        const insert=sql.prepare('INSERT INTO client_state(user_id,namespace,key,value,updated_at) VALUES(?,?,?,?,?) '
            +'ON CONFLICT(user_id,namespace,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
        insert.run(userId,otherNs,'experience:0','encrypted-first',100);
        insert.run(userId,otherNs,'experience:0','different-retry',101);
        insert.run(userId,otherNs,'cancelled','encrypted-marker',102);
        insert.run(userId,otherNs,'experience:1','late-after-cancel',103);
        insert.run('other-owner',otherNs,'experience:1','independent-owner',103);
        expect(sql.prepare("SELECT value FROM client_state WHERE user_id=? AND namespace=? AND key LIKE 'experience:%'")
            .all(userId,otherNs)).toEqual([{value:'encrypted-first'}]);
        expect(sql.prepare("SELECT value FROM client_state WHERE user_id='other-owner' AND namespace=?").get(otherNs)).toEqual({value:'independent-owner'});
    } finally {sql.close();}
});
