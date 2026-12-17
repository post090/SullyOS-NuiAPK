import type {JobPosition, JobRound, JobStage} from '../types';
import {getCalendarDayDifference, getLocalDateKey} from './localDate';

type EventKind='deadline'|'interview'|'written';
export type JobEvent={kind:EventKind; at:number; label:string; round?:string};
export const isOpenJob=(p:JobPosition)=>p.stage!=='rejected' && p.stage!=='offer';
const activeRound=(r:JobRound)=>r.status==='scheduled'||r.status==='pending';

export function rescheduleInterview(p:JobPosition, at:number|undefined) {
    const previous=p.interviewAt;
    const rounds=previous && previous!==at && p.rounds?.some(r=>r.kind==='interview' && r.at===previous && activeRound(r))
        ? p.rounds.map(r=>r.kind==='interview' && r.at===previous && activeRound(r) ? {...r,at} : r)
        : p.rounds;
    return {interviewAt:at,rounds};
}

export function jobEvents(p:JobPosition) {
    if(!isOpenJob(p)) return [];
    const events=new Map<string,JobEvent>();
    for(const r of p.rounds ?? []) {
        if(!r.at || !activeRound(r)) continue;
        events.set(r.kind+'/'+r.at,{kind:r.kind,at:r.at,label:r.kind==='written' ? '笔试' : '面试',round:r.id});
    }
    if(p.interviewAt && !p.rounds?.some(r=>r.kind==='interview' && r.at===p.interviewAt)) {
        events.set('interview/'+p.interviewAt,{kind:'interview',at:p.interviewAt,label:'面试'});
    }
    if(p.deadlineAt && !p.submittedAt) events.set('deadline',{kind:'deadline',at:p.deadlineAt,label:'投递截止'});
    return [...events.values()].sort((a,b)=>a.at-b.at);
}

export function nextInterviewTs(p:JobPosition,now=Date.now()){
    return jobEvents(p).find(e=>e.kind==='interview' && e.at>now-3600000)?.at ?? null;
}

export function waitingDays(p:JobPosition,now=Date.now()){
    if(!p.waitingSince || p.waitingSince>now || !isOpenJob(p)) return null;
    return getCalendarDayDifference(getLocalDateKey(new Date(p.waitingSince)),getLocalDateKey(new Date(now)))!+1;
}

const suggestions:Partial<Record<JobStage,string>>={
    watching:'核对要求，准备投递',applied:'确认投递回执',written:'做一套笔试练习',
    interview:'准备一段项目经历',offer_talk:'核对录用条件',
};
export function jobAction(p:JobPosition,now=Date.now(),selected?:JobEvent|null){
    if(!isOpenJob(p)) return;
    const events=selected===undefined ? jobEvents(p) : [];
    const upcoming=events.find(e=>e.at>now);
    const past=events.filter(e=>e.at<=now && e.kind!=='deadline').at(-1);
    const deadline=events.find(e=>e.kind==='deadline');
    const days=waitingDays(p,now);
    const event=selected ?? upcoming ?? past ?? deadline;
    const suggested=event?.kind==='deadline' ? event.at<=now ? '核对是否已投递' : '核对简历并投递'
        : event ? event.at<=now ? '记录'+event.label+'结果' : '准备'+event.label
        : days ? days>=3 ? '跟进反馈' : '等待反馈'
        : p.submittedAt && p.stage==='watching' ? '确认投递回执' : suggestions[p.stage]!;
    const text=event ? suggested : p.nextStep?.trim() || suggested;
    const key=[p.stage,event?.kind,event?.at,p.waitingSince,p.submittedAt,text].join('/');
    if(!event && p.finishedStep?.key===key) return;
    return {event,text,days,key};
}

export function jobAgenda(positions:JobPosition[],now=Date.now()){
    return positions.flatMap(p=>{
        const events=jobEvents(p);
        const rows=events.map(event=>({position:p,action:jobAction(p,now,event)!}));
        if(!events.length || p.nextStep?.trim()){
            const action=jobAction(p,now,null);
            if(action) rows.push({position:p,action});
        }
        return rows;
    }).sort((a,b)=>{
        const priority=(action:NonNullable<ReturnType<typeof jobAction>>)=>action.event
            ? action.event.at>now ? action.event.at : Number.MAX_SAFE_INTEGER/2-action.event.at
            : Infinity;
        return priority(a.action)-priority(b.action) || (b.action.days ?? 0)-(a.action.days ?? 0)
            || Number(!!b.position.nextStep)-Number(!!a.position.nextStep) || b.position.updatedAt-a.position.updatedAt;
    });
}

export function finishAction(p:JobPosition,now=Date.now(),key?:string):JobPosition {
    const action=key ? jobAgenda([p],now).find(row=>row.action.key===key)?.action : jobAction(p,now);
    if(!action) throw new Error('当前安排已变化，请重新核对');
    const next={...p,updatedAt:Math.max(now,p.updatedAt+1)};
    if (action.event?.kind==='deadline') {
        next.submittedAt=now;
        if(p.stage==='watching'){
            next.stage='applied';
            next.timeline=[...p.timeline,{ts:now,stage:'applied'}];
        }
    } else if(action.event){
        const {at,kind}=action.event;
        if(kind==='interview' && p.interviewAt===at) next.interviewAt=undefined;
        if(p.rounds) next.rounds=p.rounds.map(r=>r.kind===kind && r.at===at && activeRound(r) ? {...r,status:'awaiting'} : r);
        next.waitingSince=now;
    } else if (p.nextStep) next.nextStep=undefined;
    const doneKey=action.event ? action.key : jobAction(next,now,null)?.key ?? action.key;
    next.finishedStep={key:doneKey,text:action.text,at:now};
    return next;
}

export function jobCalendar(positions:JobPosition[]) {
    return positions.flatMap(p=>jobEvents(p).map(({at,label})=>{
        const date=new Date(at);
        return {id:p.id+'/'+label+'/'+at,kind:'job' as const,date:getLocalDateKey(date),personal:true,
            title:date.toTimeString().slice(0,5)+' '+label,characterId:''};
    }));
}
