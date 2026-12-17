import type {CharacterProfile,JobPosition} from '../types';
import {getLocalDateKey} from './localDate';
import {activePlan,type JobAccess} from './jobPlans';
import {jobAgenda} from './jobActions';
import {readAwayQuietHours,awayQuietHoursEndAt} from './awayMessageCore';
import {resolveCharTimeZone} from './timezone';

export function canMentionJobs(char:CharacterProfile,access:JobAccess,now:number) {
    if (!char.jobHuntEnabled || !access.enabled || !access.inject.positions || !access.checkIn || (access.pauseUntil ?? 0)>now) return false;
    const hour=new Date(now).getHours();
    if (hour<9 || hour>=21) return false;
    const userTzId=Intl.DateTimeFormat().resolvedOptions().timeZone;
    return !awayQuietHoursEndAt(now,readAwayQuietHours(char.awayMessage?.quietHours),{
        userTzId,charTzId:resolveCharTimeZone(char) ?? userTzId,
    });
}

function checkIns(positions:JobPosition[],role:string,now:number) {
    const candidates:{position:JobPosition; event:string; at?:number; days?:number; key:string}[]=[];
    for(const {position,action} of jobAgenda(positions.filter(p=>p.charId===role),now)){
        const {event,days}=action;
        if(event && event.at>now && event.at-now<=86400000) {
            candidates.push({position,event:event.label,at:event.at,key:position.id+'/'+event.kind+'/'+event.at});
        }
        if(!event && days && days>=3 && !position.nextStep) {
            candidates.push({position,event:'等反馈',days,key:position.id+'/waiting/'+position.waitingSince});
        }
    }
    return candidates;
}

export function nextJobCheckIn(positions:JobPosition[],role:string,now:number) {
    return checkIns(positions,role,now)[0];
}

// 只占用正常私聊的这次机会。记下已提示的事项，未收到回信也不额外重发。
export async function claimJobCheckIn(db:IDBDatabase,char:CharacterProfile,plan:string,access:JobAccess,positions:JobPosition[],now=Date.now()) {
    if(!canMentionJobs(char,access,now)) return;
    const candidates=checkIns(positions,char.id,now);
    if(!candidates.length) return;
    const date=getLocalDateKey(new Date(now));
    const tx=db.transaction(['job_profile','job_positions'],'readwrite');
    const store=tx.objectStore('job_profile');
    const id='check-in/'+plan+'/'+encodeURIComponent(char.id);
    return new Promise<(typeof candidates)[number]|undefined>((resolve,reject)=>{
        let claimed:(typeof candidates)[number]|undefined;
        tx.onabort=()=>reject(tx.error);
        tx.oncomplete=()=>resolve(claimed);
        const plans=store.get('plans');
        const last=store.get(id);
        last.onsuccess=()=>{
            if(last.result?.date===date || !plans.result) return;
            const current=activePlan(plans.result);
            if(current.id!==plan || current.roles[char.id]?.revision!==access.revision) return;
            const seen=new Set<string>(last.result?.seen);
            const next=candidates.find(c=>!seen.has(c.key));
            if(!next) return;
            const stored=tx.objectStore('job_positions').get(next.position.id);
            stored.onsuccess=()=>{
                const p=stored.result;
                if(!p || (p.planId ?? 'main')!==plan || p.charId!==char.id || p.updatedAt!==next.position.updatedAt) return;
                seen.add(next.key);
                store.put({id,date,seen:candidates.map(c=>c.key).filter(k=>seen.has(k))});
                claimed=next;
            };
        };
    });
}
