// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {webcrypto} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {URL as NodeURL} from 'node:url';
import {expect,it,vi} from 'vitest';
import type {CharacterProfile} from '../../types';
import VoyagePlanPreview from '../../components/voyage/VoyagePlanPreview';
import {DB} from '../db';
import voyageWorker from '../../worker/voyage/index.mjs';
import {fixture} from '../../worker/voyage/testDatabase.mjs';
import {digest,enableChatReview,getRequest,submitDraft} from '../../worker/voyage/plans.mjs';
import {recordChatReview,reviewCard} from '../../worker/voyage/chat-review.mjs';
import {deliverCharacterReview} from './characterReview';
import {listInvitations,writeLetter} from './invitations';
import {makeConnection,plannerRequestId,readPlan,submitBrief} from './planner';
import {readVoyageReviewSnapshot} from './reviewHistory';
import type {TravelInvitation} from './letter';

const outline = '沿河有间很早就开门的咖啡馆。头一天睡醒，我们去窗边喝杯黑咖啡，看船从桥底慢慢过去。\n\n'
    + '第二天留给画。要是舍不得离开那间屋子，就把下午留给莫奈。等你想出去走走，再沿小路去听海。\n\n'
    + '回程也留了余地。要是风大，就找个靠窗的座位，把没写完的几行字写完。';
const revision = '那就把海边留给第三天早上。\n\n看完画不必赶车。再坐一会儿，等你想离开的时候，我们从花园慢慢走回去。';
const place = '藏着生日蛋糕的小厅', scene = '店员从柜台下面拿出手写卡片。';
const stop = {day:1,startLocal:'09:00',durationMinutes:375,flexibleMinutes:55,effort:'gentle',place,
    reviewLabel:'在河边停一停',route:'乘九点的接驳车',cost:'免费',weatherPlan:'雨天走连廊',placeNotes:'当地馆藏',
    scene,choices:['拆开礼物','再坐一会儿'],sourceNumbers:[1],visuals:{photos:[],unavailableReason:'馆藏无公开授权照'}};
const alternateScene = '装帧师从工作台下取出一本蓝色样书。';
const plan = {destination:'河港',outline,arrivalOnly:['生日蛋糕','手写卡片'],weather:'临行查预报',alternatives:'雨天在长廊看书',sources:['https://example.org/harbor'],
    itinerary:{timeZone:'Asia/Tokyo',stops:[stop,{...stop,day:2,place:'画室',reviewLabel:'看画'},{...stop,day:3,place:'码头',reviewLabel:'乘船'}],
        branches:[{atStop:1,rejoinAt:2,defaultLabel:'沿水边回去',defaultCondition:'海风平和',options:[{
            id:'bookshop',label:'绕去书店',condition:'想在室内多坐一会儿',impact:'傍晚再回住处',rejoinRoute:'次晨从住处步行到码头',
            stops:[{...stop,day:2,startLocal:'16:00',durationMinutes:60,place:'二楼的装帧室',reviewLabel:'逛书店',scene:alternateScene}],
        }]}]}};

it('submits and approves an edition, records exactly what the traveler read, then returns and reads the revised letter in its own receipt',async()=>{
    vi.stubGlobal('crypto',webcrypto);
    vi.stubGlobal('URL',NodeURL);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    const host=document.body.appendChild(document.createElement('div')), root=createRoot(host);
    try {
        const {OAUTH_PROVIDER:_provider,...dbEnv}=fixture();
        const env={...dbEnv,OAUTH_KV:{}}, db=env.DB;
        const owner='fixture-owner',grant='fixture-grant';
        const connection=makeConnection('https://desk.example.org','d'.repeat(43));
        db.prepare('INSERT INTO accounts VALUES(?,?,?)').bind(owner,await digest(connection.token),await digest('dot-test')).run();
        const actor:CharacterProfile={id:'fixture-traveler',name:'旅人',avatar:'',memories:[],description:'喜欢看画',systemPrompt:'喜欢走走停停。'};
        const reviewer={actor,user:{name:'寄信人',avatar:'',bio:''},config:{baseUrl:'https://reader.example.org/v1',model:'fixture',apiKey:'local-only',stream:false}};
        const letter:TravelInvitation={id:'fixture-letter',charId:actor.id,occasion:'gift',note:'邀请人的私下准备',
            sentAt:1,reply:{decision:'accept',text:'想沿着河慢慢走。',at:2}};
        const signal=new AbortController().signal, id=await plannerRequestId(letter);
        await DB.saveCharacter(actor);
        await writeLetter(letter.id,actor.id,()=>({letter}));
        const delivered:string[]=[];
        vi.stubGlobal('fetch',async(input:RequestInfo | URL,init?:RequestInit)=>{
            // In jsdom the component's AbortSignal and Node's HTTP Request are from different realms.
            const {signal:requestSignal,...http}=init ?? {};
            requestSignal?.throwIfAborted();
            const req=new Request(input,http);
            if (new URL(req.url).origin===connection.origin) {
                const jobs:Promise<unknown>[]=[];
                const response=await voyageWorker.fetch(req,env,{waitUntil:(job:Promise<unknown>)=>jobs.push(job)})
                    .catch((cause:unknown)=>{throw new Error('Local planner request failed',{cause});});
                await Promise.all(jobs);
                return response;
            }
            expect(req.url).toBe(reviewer.config.baseUrl+'/chat/completions');
            const body=await req.json() as {messages:{role:string;content:string}[]};
            const user=body.messages.filter(m=>m.role==='user');
            expect(user).toHaveLength(1);
            delivered.push(user[0].content);
            for (const secret of [place,scene,alternateScene,'二楼的装帧室','拆开礼物',stop.route,'375 分钟','自由 55 分钟','行程尚未发生','虚拟旅行提案',letter.note])
                expect(JSON.stringify(body.messages)).not.toContain(secret);
            const decision=delivered.length===1 ? {decision:'return',feedback:'我想把海边留给第三天。'} :
                {decision:'approve',feedback:'这个节奏刚刚好。',startDate:'2090-04-12',endDate:'2090-04-14'};
            return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(decision)}}]});
        });
        await submitBrief(connection,id,letter.reply!.text,signal);
        await enableChatReview(db,owner,id,grant);
        for (const empty of [undefined,'',' \n ']) await expect(submitDraft(db,owner,id,0,{...plan,outline:empty})).rejects.toThrow('请策划补写');
        for (const leak of [{outline:outline+'\n手写卡片'},{destination:'生日蛋糕之旅'},{revisionBrief:'移到下午吃生日蛋糕'},
            {itinerary:{...plan.itinerary,stops:[{...stop,reviewLabel:'拿手写卡片'},...plan.itinerary.stops.slice(1)]}}])
            await expect(submitDraft(db,owner,id,0,{...plan,...leak})).rejects.toThrow('到站才揭晓');
        expect((await getRequest(db,owner,id)).version).toBe(0);
        const first=await submitDraft(db,owner,id,0,plan);
        const card=await reviewCard(db,owner,grant,await getRequest(db,owner,id));
        await recordChatReview(db,owner,grant,{...card,ownerReply:'嗯',decision:'approve'});
        const row=await readPlan(connection,id,signal);
        expect(row?.state).toBe('character_review');
        expect(delivered).toEqual([]);
        expect((await deliverCharacterReview(connection,row!,letter,reviewer,signal)).state).toBe('returned');
        const v2=await submitDraft(db,owner,id,1,{...plan,outline:revision});
        const revised=await readPlan(connection,id,signal);
        expect(revised?.state).toBe('character_review');
        expect((await deliverCharacterReview(connection,revised!,letter,reviewer,signal)).state).toBe('approved');
        expect(delivered).toEqual([outline,revision]);
        const saved=(await listInvitations()).find(entry=>entry.id===letter.id)!;
        expect(saved.reviewHistory?.map(e=>e.kind)).toEqual(['received','return','received','approve']);
        expect(saved.journey?.experiences ?? []).toEqual([]);
        expect((await DB.getMessagesByCharId(actor.id)).map(m=>m.content).join('\n')).not.toContain(outline);
        for (const [edition,body] of [[first,outline],[v2,revision]] as const) {
            const target={letterId:letter.id,charId:actor.id,version:edition.version,digest:edition.digest};
            const copy=await readVoyageReviewSnapshot(letter.id,actor.id,edition.version,edition.digest);
            expect(copy?.draft.content.outline).toBe(body);
            expect(copy?.roleText).toBe(delivered[edition.version-1]);
            await act(async()=>{root.render(React.createElement(VoyagePlanPreview,{...target,key:edition.digest,onClose:()=>{}}));});
            await vi.waitFor(()=>expect(document.querySelector('.voyage-reading-copy')?.textContent).toBe(body));
            const sheet=document.querySelector<HTMLElement>('[role=dialog]')!;
            expect(sheet.querySelector('[role=tab][aria-selected=true]')?.textContent).toBe('角色收到的行程');
            for (const hidden of [place,scene,alternateScene,'375','55','09:00','2090-04-12','强度轻松','虚拟旅行提案','行程尚未发生']) expect(sheet.textContent).not.toContain(hidden);
            if (process.env.VOYAGE_RECEIPT_CAPTURE && edition.version===1)
                writeFileSync(process.env.VOYAGE_RECEIPT_CAPTURE,JSON.stringify({letter:delivered[0],markup:sheet.parentElement!.outerHTML}));
        }
    } finally { await act(async()=>root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
