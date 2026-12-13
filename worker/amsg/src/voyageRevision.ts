import {checkRevision,remainingStops} from '../../../utils/voyage/revisionStops';
import {bookStations} from './voyageBookings';
import {packStateValue,unpackStateValue} from '../../../utils/amsgFirePack';
import {makeModelCall} from '../../../utils/amsgApiCallRecords';
import type {VoyageApiAttempt} from '../../../utils/voyage/execution';
import {readAssistantMessage,splitInlineThinking} from '../../../utils/assistantThinking';
import {isVoyageJobId,parseVoyageExecutionJob,parseVoyageExperience,readVoyageChangeDesk,voyageRunNamespace,voyageStopAt,
    type VoyageExecutionJob,type VoyageExperience} from '../../../utils/voyage/execution';
import {continuationIds,type RevisionReply,type VoyageHandoff} from '../../../utils/voyage/handoff';
import {reviewCalendarContext} from '../../../utils/voyage/reviewDates';
import {matchesTripDigest,type TripDraft} from '../../../utils/voyage/letter';
import {readScheduleWishNote} from '../../../utils/voyage/journalTypes';
import {parseDraft,readCharacterDecision,type CharacterReviewBody} from '../../../utils/voyage/reviewProtocol';
import {planSelfFunding} from '../../../utils/voyage/prices';
import type {FireKindHandler,KindTransport} from './fireKinds';
import {fundingForWish} from './voyageDesk';
import {queueVoyageReview,travelProgress} from './voyageReviewQueue';

interface Inbox {
    ns:string; job:VoyageExecutionJob; index:number; desk:NonNullable<VoyageExecutionJob['changeDesk']>;
    history:VoyageExperience[]; wish:string; values:Map<string,string>;
}
interface ReviewTurn {charId:string;jobId:string;index:number;draft:TripDraft;roleText:string;requestId:string;attemptKey:string;previousFeedback?:string;manualNonce?:string;apiAttempt?:VoyageApiAttempt}
const done = {decision:'skip-push' as const,reason:'voyage-revision'};
const quiet = (reason:string) => ({skip:true as const,reason});
const livedStops = (history:VoyageExperience[]) => history.filter(e=>!e.origin && !!e.reply && ['visit','stay','rest'].includes(e.action)).length;

async function load(ctx:KindTransport,charId:string,id:unknown,index:unknown):Promise<Inbox|undefined> {
    if (!isVoyageJobId(id) || typeof index!=='number' || !Number.isInteger(index) || index< -1 || index>=48) return;
    const ns=voyageRunNamespace(charId,id);
    const rows=await ctx.readState!(ns);
    const values=new Map(rows.map(row=>[row.key,row.value]));
    if (values.has('cancelled') || !values.has('plan')) return;
    const job=parseVoyageExecutionJob(await unpackStateValue(values.get('plan')!));
    if (!job || job.charId!==charId || job.jobId!==id) return;
    const updated=values.get('wish_desk');
    const desk=updated===undefined ? job.changeDesk : updated==='off' ? undefined : readVoyageChangeDesk(JSON.parse(updated));
    if (!desk) return;
    const history=rows.filter(r=>/^experience:\d+$/.test(r.key)).map(r=>parseVoyageExperience(r.value))
        .filter((r):r is VoyageExperience=>!!r && r.jobId===id && r.planDigest===job.planDigest && r.charId===charId);
    const anchor=history.find(r=>r.stopIndex===index && !r.origin && r.reply);
    const note=readScheduleWishNote(values.get('wish-note:'+index) ?? '');
    const wish=index===-1 ? note?.text : anchor && (anchor.changeRequest || (note && note.at>=anchor.timestamp ? note.text : undefined));
    if (wish?.trim() && wish.length<=600) return {ns,values,job,index,desk,history,wish};
}

async function request(box:Inbox,path:string,extra:Record<string,unknown>={}) {
    const res=await fetch(box.desk.origin+path,{method:'POST',redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(12_000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+box.desk.pass},
        body:JSON.stringify({planDigest:box.job.planDigest,stopIndex:box.index,progress:travelProgress(box.history),...extra})});
    if (res.status===403) return null;
    if (!res.ok) throw new Error('策划回信暂未送达 ('+res.status+')');
    return res.json() as Promise<Record<string,unknown>>;
}
function budget(box:Inbox,draft:TripDraft) {
    const proposal=fundingForWish(box.job,box.history);
    if (!proposal) return;
    if (proposal.budget===undefined) throw new Error('有消费尚待核价。');
    return planSelfFunding({approvedPlan:draft,proposal:{currency:proposal.currency,budget:proposal.budget}});
}

async function startContinuation(ctx:KindTransport, box:Inbox, handoff:VoyageHandoff, pass:string) {
    const {draft}=handoff, itinerary=draft.content.itinerary!, dates=draft.travelDates!;
    const self=handoff.funding && planSelfFunding({proposal:handoff.funding,approvedPlan:draft});
    const next=parseVoyageExecutionJob({...box.job,...dates,...itinerary,letterId:handoff.letterId,jobId:handoff.jobId,
        planDigest:draft.digest,destination:draft.content.destination,
        stops:self?.stops ?? itinerary.stops,branches:self?.branches ?? itinerary.branches,funding:self?.funding,
        changeDesk:{origin:box.desk.origin,pass}});
    if (!next) throw new Error('后续行程无法登记。');
    const ns=voyageRunNamespace(next.charId,next.jobId);
    await ctx.writeState!(ns,[{key:'plan',value:await packStateValue(JSON.stringify(next))},
        {key:'prepared-for',value:box.job.jobId}]);
    const stored=(await ctx.readState!(ns)).find(row=>row.key==='plan');
    if (!stored || parseVoyageExecutionJob(await unpackStateValue(stored.value))?.planDigest!==draft.digest)
        throw new Error('后续行程尚未保存，原行程继续。');
    await bookStations(ctx,next,0);
}
async function receive(ctx:KindTransport,box:Inbox,row:Record<string,unknown>,draft:TripDraft,roleText?:string) {
    if (row.requestId!==box.values.get('wish:'+box.index) || !isVoyageJobId(row.requestId) || !draft.travelDates) return;
    const answer=readCharacterDecision(row.characterReview,draft);
    if (answer.decision!=='approve' || answer.startDate!==draft.travelDates.startDate || answer.endDate!==draft.travelDates.endDate) return;
    const prior=[...box.values.keys()].find(key=>/^handoff:\d+$/.test(key));
    let handoff:VoyageHandoff;
    if (prior) {
        handoff=JSON.parse(await unpackStateValue(box.values.get(prior)!));
        if (handoff.requestId!==row.requestId || handoff.draft.digest!==draft.digest) return;
    } else {
        checkRevision(remainingStops(box.job,box.index,box.history),draft.content.itinerary!.stops,draft.content.revisionStops);
        const revision={version:draft.version,digest:draft.digest};
        if (voyageStopAt({...draft.travelDates,stops:draft.content.itinerary!.stops},0)<=Date.now()+130_000) {
            await request(box,'/travel-wish/review',{unavailable:{...revision,kind:'missed_connection'}});
            return;
        }
        let self;
        try { self=budget(box,draft); }
        catch {
            await request(box,'/travel-wish/review',{unavailable:{...revision,kind:'insufficient_budget',funding:fundingForWish(box.job,box.history)}});
            return;
        }
        if (!readVoyageChangeDesk({origin:box.desk.origin,pass:row.nextPass})) throw new Error('尚未取得后续旅行的寄信凭据。');
        const ids=await continuationIds(box.job.charId,box.job.letterId,box.job.jobId,box.job.planDigest,box.index,draft.digest);
        handoff={...ids,at:Date.now(),requestId:row.requestId,stopIndex:box.index,draft,feedback:answer.feedback,roleText,
            ...(self && {funding:{budget:self.required,currency:self.funding.currency}})};
        await startContinuation(ctx,box,handoff,row.nextPass as string);
        // D1 accepts the handoff only while the old immutable receipt count is unchanged.
        const key='handoff:'+box.history.length;
        await ctx.writeState!(box.ns,[{key,value:await packStateValue(JSON.stringify(handoff))}]);
        const winner=(await ctx.readState!(box.ns,{key})).find(r=>r.key===key);
        if (!winner || JSON.parse(await unpackStateValue(winner.value)).jobId!==handoff.jobId) return;
    }
    if (prior) {
        if (typeof row.nextPass!=='string') throw new Error('尚未取得后续旅行的寄信凭据。');
        await startContinuation(ctx,box,handoff,row.nextPass);
    }
    const acknowledged=await request(box,'/travel-wish/review',{applied:{version:draft.version,digest:draft.digest}});
    if (acknowledged?.state==='approved') await ctx.writeState!(box.ns,[{key:'handoff-sent',value:handoff.jobId}]);
}

export const voyageRevisionHandler:FireKindHandler={
    async beforeFire({ctx,charId,taskMeta}) {
        const box=await load(ctx,charId,taskMeta.amsgJobId,taskMeta.voyageStopIndex);
        const attempt=Number(taskMeta.attempt);
        if (!box || !Number.isSafeInteger(attempt) || attempt<0 || box.values.has('handoff-sent')) return quiet('voyage-revision-inactive');
        if (box.values.has('review-closed:'+box.index)) return quiet('voyage-revision-closed');
        await queueVoyageReview(ctx,box.job,box.index,attempt+1);
        const key='wish:'+box.index;
        if (!box.values.has(key)) {
            const ack=await request(box,'/travel-wish',{wish:box.wish,funding:fundingForWish(box.job,box.history)});
            if (!ack || !isVoyageJobId(ack.requestId)) return quiet('voyage-wish-unsent');
            await ctx.writeState!(box.ns,[{key,value:ack.requestId}]);
            box.values.set(key,ack.requestId);
        }
        const row=await request(box,'/travel-wish/review');
        if (!row || row.state==='superseded' || row.state==='declined') {
            await ctx.writeState!(box.ns,[{key:'review-closed:'+box.index,value:'1'}]);
            return quiet('voyage-revision-closed');
        }
        if (row.requestId!==box.values.get(key) || !['approved','character_review','character_later'].includes(String(row.state))) return quiet('voyage-revision-wait');
        const draft=parseDraft(row.draft);
        if (!draft?.content.itinerary || !await matchesTripDigest(draft)) throw new Error('策划回信的内容与版本不符。');
        const suffix=box.index+':'+draft.version+':'+draft.digest;
        const deferred = row.state==='character_later';
        const deferredReply=deferred ? readCharacterDecision(row.characterReview,draft) : undefined;
        let routeChanges='';
        if (![...box.values.keys()].some(key=>key.startsWith('handoff:'))) {
            try {
                routeChanges=checkRevision(remainingStops(box.job,box.index,box.history),draft.content.itinerary.stops,draft.content.revisionStops);
            } catch (error) {
                if (row.state==='approved') throw error;
                const feedback=(error as Error).message.slice(0,1000);
                await request(box,'/travel-wish/review',{decision:{version:draft.version,digest:draft.digest,decision:'return',feedback,
                    ...(deferredReply && {previousFeedback:deferredReply.feedback})}});
                return quiet('voyage-revision-incomplete');
            }
        }
        const rawManual=box.values.get('reread-wish:'+suffix);
        const manual=rawManual ? JSON.parse(rawManual) : undefined;
        const manualNonce=manual && typeof manual.nonce==='string' && /^[a-f\d-]{36}$/i.test(manual.nonce) &&
            manual.feedback===deferredReply?.feedback && box.values.get('reread-used:'+suffix)!==manual.nonce ? manual.nonce as string : undefined;
        const roleText=draft.content.outline;
        const receiptKey=(deferred?'reread:':'review:')+suffix;
        const rawPrevious=box.values.get(receiptKey);
        const previous=rawPrevious ? JSON.parse(rawPrevious) as RevisionReply : undefined;
        const saved=previous?.decision.version===draft.version ? previous : undefined;
        if (row.state==='approved') {
            const reread=box.values.get('reread:'+suffix);
            await receive(ctx,box,row,draft,reread?(JSON.parse(reread) as RevisionReply).roleText:saved?.roleText);
            return quiet('voyage-revision-confirmed');
        }
        if (saved && !(deferred && manualNonce && saved.decision.decision==='later')) {
            if (deferred && (saved.decision.previousFeedback!==deferredReply?.feedback ||
                saved.decision.decision==='later' && saved.decision.feedback===deferredReply?.feedback))
                return quiet('voyage-revision-reread-complete');
            await request(box,'/travel-wish/review',{decision:saved.decision});
            return quiet('voyage-revision-redelivered');
        }
        if (deferred && !manualNonce) {
            const heard=box.values.get('later-at:'+suffix);
            if (heard===undefined) await ctx.writeState!(box.ns,[{key:'later-at:'+suffix,value:String(livedStops(box.history))}]);
            if (heard===undefined || livedStops(box.history)<=Number(heard)) return quiet('voyage-revision-thinking');
        }
        const latest=box.history.filter(e=>e.reply && e.action!=='return').sort((a,b)=>a.timestamp-b.timestamp).slice(-5)
            .map(e=>e.reply.slice(0,320)).join('\n');
        let cost='';
        try {budget(box,draft);} catch(e) {cost=e instanceof Error?e.message:'旅费尚待核对';}
        const constraints=[reviewCalendarContext(draft.content.itinerary),draft.content.revisionBrief,routeChanges,
            draft.content.itinerary.estimatedBudget && '预计旅费 '+draft.content.itinerary.estimatedBudget.amount+' '+draft.content.itinerary.estimatedBudget.currency, '目的地当地日期时间：'+new Intl.DateTimeFormat('zh-CN',{timeZone:draft.content.itinerary.timeZone,dateStyle:'full',timeStyle:'short'}).format(ctx.now),
            '你提出的愿望：'+box.wish, deferredReply?.feedback ?? row.previousCharacterFeedback,
            latest && '最近的经历：\n'+latest, cost && '旅费需调整：'+cost].filter(Boolean).join('\n');
        const attemptsKey='attempts:'+receiptKey;
        const calls=Number(box.values.get(attemptsKey) ?? 0);
        // A broken model response or unavailable provider must not spend a new model
        // turn on every inbox poll. A new version can still be reviewed normally.
        if (calls>=(deferred?1:2) && !manualNonce) return quiet('voyage-revision-awaiting-reread');
        await ctx.writeState!(box.ns,[{key:attemptsKey,value:String(calls+1)},
            ...(manualNonce?[{key:'reread-used:'+suffix,value:manualNonce}]:[])]);
        return {messages:[{role:'system',content:box.job.identityContext+'\n这是旅行策划按你的愿望寄回的后续安排。原行程仍可继续。由你确认日期和接驳，可退回、稍候或婉拒。天气不合适可以改期或跳过。只输出 JSON：decision 为 approve/return/later/decline，feedback 是你给策划的简短原话，同意时填写目的地当地 startDate、endDate（YYYY-MM-DD）。\n'+constraints},
            {role:'user',content:roleText}],
            state:{charId,jobId:box.job.jobId,index:box.index,draft,roleText,requestId:String(row.requestId),attemptKey:crypto.randomUUID(),
                ...(deferredReply && {previousFeedback:deferredReply.feedback}),...(manualNonce && {manualNonce})} satisfies ReviewTurn};
    },
    async llmOutput({ctx,state}) {
        const turn=state as ReviewTurn;
        turn.apiAttempt={key:turn.attemptKey,call:makeModelCall({index:1,causes:[],ok:true,completedAt:Date.now(),response:ctx.llmResponse})};
        const box=await load(ctx,turn.charId,turn.jobId,turn.index);
        if (!box || [...box.values.keys()].some(k=>k.startsWith('handoff:'))) return done;
        const suffix=box.index+':'+turn.draft.version+':'+turn.draft.digest;
        const copyKey=(turn.previousFeedback?'reread-copy:':'review-copy:')+suffix;
        if (!box.values.has(copyKey) || turn.manualNonce) await ctx.writeState!(box.ns,[{key:copyKey,
            value:await packStateValue(JSON.stringify({draft:turn.draft,roleText:turn.roleText,at:Date.now(),requestId:turn.requestId}))}]);
        const msg=(ctx.llmResponse as {choices?:{message?:Record<string,unknown>}[]}|undefined)?.choices?.[0]?.message;
        const visible=msg && 'content' in msg?readAssistantMessage(msg).content:ctx.llmOutputText;
        const raw=splitInlineThinking(visible || '').content.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'');
        const decision:CharacterReviewBody=readCharacterDecision(JSON.parse(raw),turn.draft);
        if (turn.previousFeedback) decision.previousFeedback=turn.previousFeedback;
        const key=(turn.previousFeedback?'reread:':'review:')+suffix;
        const prior=box.values.get(key);
        const priorReply:RevisionReply|undefined=prior ? JSON.parse(prior) : undefined;
        const saved:RevisionReply=priorReply?.decision.version===turn.draft.version && !turn.manualNonce ? priorReply : {decision,roleText:turn.roleText};
        await ctx.writeState!(box.ns,[{key,value:JSON.stringify(saved)},
            ...(saved.decision.decision==='later' && !turn.previousFeedback && !box.values.has('later-at:'+suffix)
                ? [{key:'later-at:'+suffix,value:String(livedStops(box.history))}]:[])]);
        const row=await request(box,'/travel-wish/review',{decision:saved.decision});
        if (row?.state==='approved') {
            const draft=parseDraft(row.draft);
            if (draft?.digest===turn.draft.digest && await matchesTripDigest(draft)) await receive(ctx,box,row,draft,saved.roleText);
        }
        return done;
    }
};

export async function settleRevisionCall(ctx:KindTransport & {llmCalls?:unknown},state:unknown) {
    const turn=state as ReviewTurn;
    if (!turn.attemptKey || (!turn.apiAttempt && !(typeof ctx.llmCalls==='number' && ctx.llmCalls>0))) return;
    const ns=voyageRunNamespace(turn.charId,turn.jobId);
    const raw=(await ctx.readState?.(ns,{key:'plan'}))?.[0]?.value;
    const job=raw && parseVoyageExecutionJob(await unpackStateValue(raw));
    if (!job) return;
    const apiAttempt=turn.apiAttempt ?? {key:turn.attemptKey,call:makeModelCall({index:1,causes:[],ok:false,completedAt:Date.now()})};
    const payload={resultKind:'voyage-api-call',review:true,letterId:job.letterId,jobId:job.jobId,charId:job.charId,stopIndex:turn.index,
        planDigest:job.planDigest,experienceId:job.jobId+':'+turn.index,apiAttempt};
    await ctx.writeState?.(ns,[{key:'api:'+turn.index+':'+turn.attemptKey,value:JSON.stringify(payload)}]);
    await ctx.emitResult?.({...payload,messageId:'voyage-review-call-'+turn.attemptKey,notification:{show:false}});
}
