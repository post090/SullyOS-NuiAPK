import {continuationReady} from './voyageBookings';
import { amsgStateNamespace, unpackStateValue } from '../../../utils/amsgFirePack';
import { AMSG_BACKGROUND_JOB_SUBTYPE } from '../../../utils/amsgTaskKinds';
import { MIN_SCHEDULE_LEAD_MS } from '../../../utils/amsgFireSchedule';
import { readAssistantMessage, splitInlineThinking } from '../../../utils/assistantThinking';
import { makeModelCall } from '../../../utils/amsgApiCallRecords';
import {
    isVoyageJobId, parseVoyageExecutionJob, parseVoyageExperience, readVoyageChangeDesk, VOYAGE_EXPERIENCE_KIND, VOYAGE_STOP_KIND,
    voyageAdjustedUuid, voyageEffectiveStopAt, voyageExperienceId, voyageReturnAt, voyageRunNamespace, voyageStopAt, voyageTaskUuid,
    type VoyageExecutionJob, type VoyageExperience, type VoyageApiAttempt,
} from '../../../utils/voyage/execution';
import type { FireKindHandler, KindTransport } from './fireKinds';
import { forwardVoyageWish } from './voyageDesk';
import { voyageRejoinOption, voyageRouteIndexes, voyageRouteStop, voyageSelections, voyageStationByIndex, voyageStationCount } from '../../../utils/voyage/route';
import { voyageOptionAvailableOn } from '../../../utils/voyage/reviewDates';
import type { VoyageBranch, VoyageStop } from '../../../utils/voyage/itinerary';
import { AMSG_GLOBAL_NAMESPACE, AMSG_TOOL_CONFIG_KEY, parseToolConfig } from '../../../utils/amsgToolPack';
import { AMSG_WEATHER_SNAPSHOT_KEY, voyageWeatherObservation } from './realtimeWorld';

interface Station {
    job: VoyageExecutionJob;
    ns: string;
    i: number;
    nextIndex: number;
    stop?: VoyageStop;
    fork?: VoyageBranch;
    due: number;
    until: number;
    started: number;
    skip: boolean;
    history: VoyageExperience[];
    hasImageFallback?: boolean;
    attemptKey?: string;
    apiAttempt?: VoyageApiAttempt;
}

async function read(ctx:KindTransport, ns:string, key:string) {
    if (!ctx.readState) throw new Error('旅行服务缺少读取存储的能力');
    const rows = await ctx.readState(ns,{key});
    return rows.find(r=>r.key===key)?.value;
}
async function put(ctx:KindTransport, ns:string, key:string, value:string) {
    ctx.throwIfCancelled?.();
    if (!ctx.writeState) throw new Error('旅行服务缺少写入存储的能力');
    await ctx.writeState(ns,[{key,value}]);
}

function adjustment(raw:string|undefined, job:VoyageExecutionJob, i:number, nextIndex:number) {
    if (!raw || i>=voyageStationCount(job)) return {};
    try {
        const v = JSON.parse(raw);
        if (v?.planDigest !== job.planDigest) return {};
        if (v.skip === true) return {skip:true as const};
        const due = v.scheduledAt;
        return Number.isSafeInteger(due) && due>=voyageStopAt(job,i) && due<voyageStopAt(job,nextIndex) ? {scheduledAt:due as number} : {};
    } catch { return {}; }
}
async function station(ctx:KindTransport, charId:string, meta:Record<string,unknown>, now:number):Promise<Station|null> {
    const {amsgJobId:id,voyageStopIndex:registeredIndex} = meta;
    if (!isVoyageJobId(id) || typeof registeredIndex !== 'number' || !Number.isInteger(registeredIndex) || registeredIndex<0 || registeredIndex>48) return null;
    let i = registeredIndex;
    const ns = voyageRunNamespace(charId,id);
    if (!ctx.readState) throw new Error('旅行服务缺少读取存储的能力');
    const rows = await ctx.readState(ns);
    const values = new Map(rows.map(r=>[r.key,r.value]));
    if (!values.get('plan') || values.get('cancelled') || rows.some(row=>row.key.startsWith('handoff:'))) return null;
    if (!await continuationReady(ctx,charId,id,values.get('prepared-for'))) return null;
    const job = parseVoyageExecutionJob(await unpackStateValue(values.get('plan')!));
    if (!job || job.jobId!==id || job.charId!==charId || i>voyageStationCount(job)) return null;
    if (values.has('wish_desk')) {
        try {job.changeDesk=readVoyageChangeDesk(JSON.parse(values.get('wish_desk')!));}
        catch {delete job.changeDesk;}
    }
    const roster=values.get('companions');
    if (roster) {
        try {
            const {planDigest,names}=JSON.parse(roster);
            if (planDigest===job.planDigest && Array.isArray(names) && names.length<=12
                && names.every(name=>typeof name==='string' && !!name.trim() && name.length<=80))
                job.companions=names.length ? [...new Set(names)].join('、') : '独自旅行';
        } catch { /* Keep the approved roster when an update cannot be authenticated to this plan. */ }
    }
    const receipts = new Map<number,VoyageExperience>();
    for (const [key, raw] of values) {
        if (!key.startsWith('experience:')) continue;
        const exp = parseVoyageExperience(raw);
        if (exp && exp.jobId===id && exp.charId===charId && exp.planDigest===job.planDigest && key==='experience:'+exp.stopIndex)
            receipts.set(exp.stopIndex,exp);
    }
    const selections = voyageSelections([...receipts.values()]);
    const terminal = voyageStationCount(job);
    const path = [...voyageRouteIndexes(job,selections),terminal];
    if (meta.voyageWakeAt !== undefined) {
        if (!job.branches?.length || voyageStopAt(job,i)!==meta.voyageWakeAt) return null;
        // Keep an acknowledgement for mobile registration retries even if this clock time
        // corresponds exclusively to an unselected branch. It carries no experience.
        if (!values.has('wake:'+i)) await put(ctx,ns,'wake:'+i,id);
        const wall = voyageStationByIndex(job,i);
        const actual = path.find(index => {
            const stop = voyageStationByIndex(job,index);
            return stop?.day===wall?.day && stop?.startLocal===wall?.startLocal;
        });
        if (actual === undefined) return null;
        i = actual;
    }
    const position = path.indexOf(i);
    if (position < 0) return null;
    const predecessors = path.slice(0,position);
    // Ignore early, stale or replayed tasks for the default route until its fork has
    // a committed outcome. Only the chosen continuation can see scenes or settle.
    if (job.branches?.some(b=>predecessors.includes(b.atStop) && !receipts.has(b.atStop))) return null;
    const history = predecessors.flatMap(n=>receipts.get(n) ?? []);
    const nextIndex = path[position+1] ?? terminal;
    const adjust = adjustment(values.get('adjust:'+i),job,i,nextIndex);
    const due = voyageEffectiveStopAt(job,i,{[i]:adjust},history.at(-1),path[position-1] ?? -1);
    const next = adjustment(values.get('adjust:'+nextIndex),job,nextIndex,path[position+2] ?? terminal);
    const until = Math.max(voyageStopAt(job,nextIndex), next.scheduledAt ?? 0);
    const fork = job.branches?.find(b=>b.atStop===i);
    return {job,ns,i,stop:voyageRouteStop(job,i,selections),fork,nextIndex,due,until,started:now,history,skip:!!adjust.skip};
}

async function cancelled(ctx:KindTransport, s:Station) {
    ctx.throwIfCancelled?.();
    if (!ctx.readState) throw new Error('旅行服务缺少读取存储的能力');
    return (await ctx.readState(s.ns)).some(row=>row.key==='cancelled' || row.key.startsWith('handoff:'));
}
async function schedule(ctx:KindTransport, s:Station, i:number, when:number, uuid:string) {
    if (!ctx.scheduleTask) throw new Error('旅行服务尚未支持预约下一站');
    if (await cancelled(ctx,s)) return;
    const firstSendTime = new Date(Math.max(when, Date.now() + MIN_SCHEDULE_LEAD_MS + 1000)).toISOString();
    await ctx.scheduleTask({ firstSendTime, recurrenceType:'none', messageType:'auto',
        messageSubtype:AMSG_BACKGROUND_JOB_SUBTYPE, uuid, tzId:s.job.timeZone,
        metadata:{amsgKind:VOYAGE_STOP_KIND,amsgJobId:s.job.jobId,charId:s.job.charId,voyageStopIndex:i} });
}
async function bookChangedTime(ctx:KindTransport,s:Station,when:number) {
    // Changing the nominal occurrence is necessary: AMSG expires deferrals >1h after the original.
    await schedule(ctx,s,s.i,when,await voyageAdjustedUuid(s.job.jobId,s.i,when));
}
function base(s:Station,time:number) {
    return {v:1,resultKind:VOYAGE_EXPERIENCE_KIND, jobId:s.job.jobId,charId:s.job.charId,letterId:s.job.letterId,
        planDigest:s.job.planDigest,stopIndex:s.i,scheduledAt:s.due,timestamp:time,
        experienceId:voyageExperienceId(s.job.jobId,s.i)} as const;
}
const systemOutcome = (s:Station, now:number):VoyageExperience => ({...base(s,now), action:s.stop?'skip':'return',reply:'',origin:'schedule',
    reason:s.skip?'schedule-skip':'missed'});
const activeKey = 'voyage:active';
export function readCloudJourney(raw:string|undefined, now:number):{jobId:string;timeZone:string;text:string;destination?:string}|null {
    try {
        const v = JSON.parse(raw ?? '');
        if (!v || !isVoyageJobId(v.jobId) || typeof v.timeZone!=='string' || typeof v.text!=='string' || !v.text
            || !Number.isSafeInteger(v.from) || !Number.isSafeInteger(v.until) || v.from>now || v.until<=now) return null;
        new Intl.DateTimeFormat('zh',{timeZone:v.timeZone});
        return {jobId:v.jobId,timeZone:v.timeZone, text:v.text,...(typeof v.destination==='string' && v.destination.length<=100 && {destination:v.destination})};
    } catch { return null; }
}

async function save(ctx:KindTransport,s:Station, proposed:VoyageExperience) {
    if (await cancelled(ctx,s)) return;
    const key='experience:'+s.i;
    const old=parseVoyageExperience(await read(ctx,s.ns,key));
    if (!old) await put(ctx,s.ns,key,JSON.stringify(proposed));
    const result=old ?? parseVoyageExperience(await read(ctx,s.ns,key));
    if (!result) {
        if (await cancelled(ctx,s)) return;
        throw new Error('旅行记录尚未写入，请重试');
    }
    if (await cancelled(ctx,s)) return;
    if (result.changeRequest && s.job.changeDesk) await forwardVoyageWish(ctx,s.job,result,[...s.history,result]);
    if (s.stop) {
        const snapshots = [...s.history,result].filter(e=>e.reply && !e.origin);
        const latest = snapshots[snapshots.length-1];
        const isHere = latest?.action==='visit' || latest?.action==='stay';
        const recent = latest ? (isHere?'最近实际到过':'最近作出的选择')+'：'+voyageStationByIndex(s.job,latest.stopIndex)?.place+'。当时你的原话：'+latest.reply.slice(0,300) : '当前暂无已记录的到访。';
        const from=Math.max(result.scheduledAt,result.timestamp);
        const current=latest===result && isHere;
        await ctx.writeState!(amsgStateNamespace(s.job.charId),[{key:activeKey, updatedAt:result.timestamp, value:JSON.stringify({
            jobId:s.job.jobId,from,until:voyageReturnAt(s.job),timeZone:s.job.timeZone,destination:s.job.destination,
            text:'当前正在'+s.job.destination+'旅行。'+recent+' 旧的居家作息已暂停，后续计划须等实际到站才成为经历。',
            ...(current && {place:s.stop.place}),
        })}]);
    }
    if (await read(ctx,s.ns,'delivered:'+s.i) || await cancelled(ctx,s)) return;
    if (!ctx.emitResult) throw new Error('旅行服务缺少结果收件箱');
    // Stable message IDs protect both the outbox cursor and the OS notification tag on replay.
    await ctx.emitResult({...result, messageId:'voyage-'+result.experienceId, notification:{show:false}});
    if (result.share && !(await cancelled(ctx,s))) {
        await ctx.emitResult({resultKind:'voyage-share-ready', messageId:'voyage-share-'+result.experienceId,
            charId:result.charId,letterId:result.letterId,jobId:result.jobId,experienceId:result.experienceId,
            notification:{show:'always',title:'旅途来信',
                body:result.share.caption.slice(0,100),tag:'voyage-share-'+result.experienceId}});
    }
    await put(ctx,s.ns,'delivered:'+s.i,'1');
}

async function weatherAtFork(ctx:KindTransport,s:Station) {
    if (!s.fork || !ctx.readState) return;
    try {
        const raw=await read(ctx,AMSG_GLOBAL_NAMESPACE,AMSG_TOOL_CONFIG_KEY);
        const cfg=raw && parseToolConfig(await unpackStateValue(raw));
        if (!cfg || !cfg.weatherEnabled) return;
        const rows=await ctx.readState(AMSG_GLOBAL_NAMESPACE,{key:AMSG_WEATHER_SNAPSHOT_KEY});
        return await voyageWeatherObservation(cfg,s.job.destination,s.started,rows,AMSG_GLOBAL_NAMESPACE,ctx.writeState);
    } catch { /* Missing weather leaves the options available with their explicit conditions. */ }
}

function messages(s:Station,imageUrl?:string,weather?:Awaited<ReturnType<typeof weatherAtFork>>) {
    const past = s.history.filter(e=>!!e.reply && !e.origin).map(e=>({
        place:voyageStationByIndex(s.job,e.stopIndex)?.place, action:e.action, reply:e.reply.slice(0,420),
    }));
    const stop=s.stop;
    const system = s.job.identityContext+'\n\n你正在'+s.job.destination+'旅行。'+(s.job.companions?'同行安排：'+s.job.companions+'。':'')
        +(s.job.funding?'自费旅行，只能从已预留的 '+s.job.funding.budget+' '+s.job.funding.currency+' 中选择已核实单价的商品。':'这趟旅行属于赠礼，旅费全免。')
        +'由你自己决定行动，用自己的第一人称原话回应眼前这一幕。'
        +(stop ? '你可以把这一刻留给自己，也可以寄一张照片或明信片给对方。' : '')
        +'只返回 JSON。reply 是留在私人旅行手账里的当场回答（1 至 2000 字）。';
    if (!stop) return [{role:'system' as const,content:system},{role:'user' as const,content:JSON.stringify({
        task:'这趟旅行结束了。只回顾你实际作出的选择，可以写一句返程感想。输出 {"action":"return","reply":"你的原话"}。',
        destination:s.job.destination, experiences:past, route:voyageRejoinOption(s.job,s.i,voyageSelections(s.history))?.rejoinRoute,
    })}];
    const content=JSON.stringify({
        destination:s.job.destination,localTime:new Intl.DateTimeFormat('zh-CN',{timeZone:s.job.timeZone,dateStyle:'full',timeStyle:'short'}).format(s.started),
        previous:past.slice(-4),place:stop.place,scene:stop.scene,facts:stop.placeNotes,options:stop.choices,route:stop.route,
        prices:stop.cost,weatherPlan:stop.weatherPlan,freeMinutes:stop.flexibleMinutes??0,
        photos:stop.visuals?.photos.map((photo,index)=>({index,caption:photo.caption}))??[], offers:stop.offers??[],
        ...(s.fork && {destinationWeather:weather ?? '暂无已核实的目的地天气。不能据此认定不适合出行或已经停航。',
            routeOptions:[{id:'default',label:s.fork.defaultLabel,condition:s.fork.defaultCondition},
            ...s.fork.options.filter(option=>voyageOptionAvailableOn(option,s.job.startDate)).map(({id,label,condition})=>({id,label,condition}))],
            routeDecision:'这一刻由你决定接下来怎么走。回复里用 branchChoice 填你选的路线 id。考虑实际条件和自己的心意；想沿原行程、暂缓决定或不改路线，填 default。'}),
        task:'action 选 visit（体验）、stay（多留片刻）、skip（主动跳过）或 rest（休息）。不想分享就省略 share。可选 share:{kind:"postcard"或"photo",caption:"给对方的原话",photoIndex:本站照片序号}，照片必须有图，明信片可纯文字。可用 collectedPhotoIndexes 收藏图片。只有亲自体验才可选本站所列实际买下的一件商品，purchaseIndex 从 0 起。stay 可用 extraMinutes 指定自由停留分钟。想改到没预设的时间、换日期或目的地、重排接驳，可在 changeRequest 写给策划，请对方查好再交给你确认。天气只采用已核实的实况；若不适合出行，由你自己决定改期、休息或跳过。',
    });
    return [{role:'system' as const,content:system},{role:'user' as const,content:imageUrl
        ? [{type:'text' as const,text:content},{type:'image_url' as const,image_url:{url:imageUrl}}] : content}];
}

export const voyageHandler:FireKindHandler = {
    async beforeFire({ctx,charId,taskMeta}) {
        const s=await station(ctx,charId,taskMeta,ctx.now.getTime());
        if (!s) return {skip:true,reason:'voyage-inactive'};
        if (await cancelled(ctx,s)) return {skip:true,reason:'voyage-cancelled'};
        const prior=parseVoyageExperience(await read(ctx,s.ns,'experience:'+s.i));
        if (prior) {
            await save(ctx,s,prior);
            return {skip:true,reason:'voyage-already-recorded'};
        }
        // A station is also booked by the preceding one. This heals an interrupted initial
        // registration, and prevents a bad model response from cancelling the remaining journey.
        // The SDK allows two reservations per fire. A station with a photograph and
        // the planning desk enabled can need both for the text fallback and its wish.
        const needsBothSlots=s.job.changeDesk && s.job.useVision && s.stop?.visuals?.photos.length;
        if (s.stop && !s.job.branches?.length && !needsBothSlots)
            await schedule(ctx,s,s.nextIndex,s.until,voyageTaskUuid(s.job.jobId,s.nextIndex));
        if (s.started<s.due && !s.skip) {
            await bookChangedTime(ctx,s,s.due);
            return {skip:true,reason:'voyage-rescheduled'};
        }
        if (s.skip || (s.stop && s.started>=s.until)
            || (!s.stop && !s.history.some(e=>!!e.reply && !e.origin))) {
            await save(ctx,s,systemOutcome(s,s.started));
            return {skip:true,reason:'voyage-no-experience'};
        }
        if (await cancelled(ctx,s)) return {skip:true,reason:'voyage-cancelled'};
        if (s.i===0 && ctx.writeState) {
            // Make the approved trip visible to ordinary online chats while the very first
            // response is being generated. This states only departure, without claiming a visit.
            await ctx.writeState(amsgStateNamespace(s.job.charId),[{key:activeKey,updatedAt:s.due,value:JSON.stringify({
                jobId:s.job.jobId,from:s.due,until:voyageReturnAt(s.job),timeZone:s.job.timeZone,destination:s.job.destination,
                text:'当前正在'+s.job.destination+'旅行，尚无已记录的到访。旅途中原来的居家作息已经暂停。',
            })}]);
        }
        let imageUrl=s.job.useVision ? s.stop?.visuals?.photos[0]?.imageUrl:undefined;
        if (imageUrl) {
            if (await read(ctx,s.ns,'visual:'+s.i)) imageUrl=undefined;
            else {
                await put(ctx,s.ns,'visual:'+s.i,'1');
                // A rejected image can be a permanent provider error. This one text-only retry
                // checks the receipt first, so a successful visual turn never costs another call.
                const delay=Math.min(6*60000,Math.floor((s.until-s.started)/2));
                if (delay>MIN_SCHEDULE_LEAD_MS) {
                    await bookChangedTime(ctx,s,s.started+delay);
                    s.hasImageFallback=true;
                }
            }
        }
        if (await cancelled(ctx,s)) return {skip:true,reason:'voyage-cancelled'};
        const weather=await weatherAtFork(ctx,s);
        if (s.fork && await cancelled(ctx,s)) return {skip:true,reason:'voyage-cancelled'};
        s.attemptKey=crypto.randomUUID();
        return {messages:messages(s,imageUrl,weather),state:s};
    },
    async llmOutput({ctx,state}) {
        const s=state as Station;
        if (s.attemptKey) s.apiAttempt = {key:s.attemptKey,call:makeModelCall({index:1,causes:[],ok:true,
            completedAt:Date.now(),response:ctx.llmResponse})};
        const fresh=await station(ctx,s.job.charId,{amsgJobId:s.job.jobId,voyageStopIndex:s.i},s.started);
        const done={decision:'skip-push' as const,reason:'voyage-station'};
        if (!fresh || await cancelled(ctx,s)) return done;
        if (fresh.skip) { await save(ctx,fresh,systemOutcome(fresh,s.started)); return done; }
        if (fresh.due>s.started) { await bookChangedTime(ctx,fresh,fresh.due); return done; }
        const message = (ctx.llmResponse as {choices?:Array<{message?:Record<string,unknown>}>} | undefined)?.choices?.[0]?.message;
        const visible = message && 'content' in message ? readAssistantMessage(message).content : ctx.llmOutputText;
        const json = splitInlineThinking(visible || '').content.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'');
        let reply:Record<string,unknown>;
        try { reply=JSON.parse(json); } catch { throw new Error('旅行模型没有返回可保存的行动'); }
        if (!reply || typeof reply!=='object' || Array.isArray(reply)) throw new Error('旅行行动格式无效');
        const stop=s.stop;
        if (s.fork && reply.branchChoice!=='default'
            && !s.fork.options.some(option=>option.id===reply.branchChoice && voyageOptionAvailableOn(option,s.job.startDate)))
            throw new Error('请选择本站可走的一条路线');
        const photoCount=stop?.visuals?.photos.length??0;
        const acts=reply.action==='visit' || reply.action==='stay';
        const photoValid=(v:unknown):v is number=>typeof v==='number' && Number.isInteger(v) && v>=0 && v<photoCount;
        const requested=reply.share && typeof reply.share==='object' ? reply.share as Record<string,unknown>:null;
        const share=requested && typeof requested.caption==='string' && requested.caption.trim() && requested.caption.length<=400
            && (requested.kind==='postcard' || (acts && requested.kind==='photo' && photoValid(requested.photoIndex)))
            ? {kind:requested.kind,caption:requested.caption,...(acts && photoValid(requested.photoIndex) && {photoIndex:requested.photoIndex})}:undefined;
        const purchase=acts && typeof reply.purchaseIndex==='number' && Number.isInteger(reply.purchaseIndex) ? stop?.offers?.[reply.purchaseIndex]:undefined;
        const usage=(ctx.llmResponse as {usage?:{prompt_tokens?:number;completion_tokens?:number}}|undefined)?.usage;
        const value=parseVoyageExperience({...base(s,Math.max(s.started,Date.now())),action:reply.action,reply:reply.reply,apiAttempt:s.apiAttempt,
            ...(usage && {usage:{promptTokens:usage.prompt_tokens,completionTokens:usage.completion_tokens}}),
            ...(s.fork && {branchChoice:reply.branchChoice}),
            ...(stop && share && {share}), ...(purchase && {purchase}), ...(stop && typeof reply.changeRequest==='string' && reply.changeRequest.trim() && {changeRequest:reply.changeRequest}),
            ...(acts && Array.isArray(reply.collectedPhotoIndexes) && {collectedPhotoIndexes:[...new Set(reply.collectedPhotoIndexes.filter(photoValid))]}),
            ...(stop && reply.action==='stay' && typeof reply.extraMinutes==='number' && Number.isInteger(reply.extraMinutes)
                && {extraMinutes:Math.max(0,Math.min(stop.flexibleMinutes??0,reply.extraMinutes))})});
        if (!value || (value.action==='return')!==!stop) throw new Error('旅行模型缺少本站行动或角色原话');
        await save(ctx,fresh,value);
        return done;
    },
};

export async function recordStaleVoyage(ctx:KindTransport, meta:Record<string,unknown>, now:number) {
    if (typeof meta.charId!=='string') return;
    const s=await station(ctx,meta.charId,meta,now);
    if (s && (s.skip || now>=s.due)) await save(ctx,s,systemOutcome(s,now));
}

export async function settleFailedVoyage(ctx:KindTransport,state:unknown) {
    const s=state as Station;
    if (s.hasImageFallback || await cancelled(ctx,s)) return;
    // A provider that could not answer did not create a lived experience. A different task for a
    // later station still fires. Preserve a genuine receipt if only the push transport failed.
    await save(ctx,s,{...systemOutcome(s,Date.now()),reason:'model-unavailable'});
}

/** Preserve a real model request even if this attempt errored or produced an unusable action.
 * The accepted response already carries the same receipt in its private journal envelope. */
export async function settleVoyageApiCall(ctx:KindTransport & {llmCalls?:unknown;error?:unknown}, state:unknown) {
    const s=state as Station;
    if (!s.attemptKey || (!s.apiAttempt && !(typeof ctx.llmCalls === 'number' && ctx.llmCalls > 0))) return;
    if (await cancelled(ctx,s)) return;
    const saved = parseVoyageExperience(await read(ctx,s.ns,'experience:'+s.i));
    if (saved?.apiAttempt?.key === s.attemptKey) return;
    const status = ctx.error && typeof ctx.error==='object' && 'llmStatus' in ctx.error ? ctx.error.llmStatus : undefined;
    const attempt = s.apiAttempt ?? {key:s.attemptKey,call:makeModelCall({index:1,causes:[],ok:false,
        completedAt:Date.now(),...(typeof status==='number' && status>=100 && status<=599 && {status})})};
    const payload = {...base(s,attempt.call.completedAt), resultKind:'voyage-api-call', apiAttempt:attempt};
    await put(ctx,s.ns,'api:'+s.i+':'+attempt.key,JSON.stringify(payload));
    await ctx.emitResult?.({...payload,messageId:'voyage-api-'+payload.experienceId+'-'+attempt.key,notification:{show:false}});
}
