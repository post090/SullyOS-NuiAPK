import {clearStaleMemoryMirror} from '../db';
import type {TravelInvitation} from './letter';

export const voyageEvents={
    departure:'出发登记', arrival:'到站', adjustment:'行程调整', wish:'旅途心愿',
    revision:'变更确认', purchase:'旅行小票', home:'返程手记', party:'确认同行',
};
type Kind=keyof typeof voyageEvents;

export function addVoyageEvent(tx:IDBTransaction, letter:Pick<TravelInvitation,'id'|'charId'>, kind:Kind, key:string, content:string, timestamp:number, experienceId?:string) {
    const messages=tx.objectStore('messages');
    const deliveryId=['voyage',letter.id,kind,key].join('/');
    const {charId}=letter;
    const existing=messages.index('charId_deliveryId').getKey([charId,deliveryId]);
    existing.onsuccess=()=>{
        if (existing.result!==undefined) return;
        const added=messages.add({charId,role:'assistant',type:'text',timestamp,content,
            metadata:{deliveryId,voyageEvent:{kind,letterId:letter.id,experienceId}}});
        added.onsuccess=()=>{
            const id=Number(added.result);
            clearStaleMemoryMirror(tx,charId,id);
            tx.addEventListener('complete',()=>{
                if (typeof window==='undefined') return;
                window.dispatchEvent(new Event('sully-scheduled-message-saved'));
                window.dispatchEvent(new CustomEvent('sully-voyage-invitations-changed',{detail:{charId,messageId:id}}));
            },{once:true});
        };
    };
}

export function recordLetterEvents(tx:IDBTransaction, old:TravelInvitation|undefined, letter:TravelInvitation) {
    const {approvedPlan:plan,journey,partyOrigin:party}=letter;
    const at=Date.now();
    if (letter.amendmentOrigin && !old)
        addVoyageEvent(tx,letter,'wish',letter.amendmentOrigin.digest,'已向 Dot 寄出改稿心愿。',letter.sentAt);
    if (party && letter.reply?.decision==='accept' && old?.reply?.decision!=='accept') {
        const names=party.hostName+' 和 '+party.guestName+' 已约好同行。';
        addVoyageEvent(tx,letter,'party',party.digest,names,at);
        addVoyageEvent(tx,party,'party',letter.id,names,at);
    }
    if (letter.amendmentOrigin && plan && old?.approvedPlan?.digest!==plan.digest)
        addVoyageEvent(tx,letter,'revision',plan.digest,plan.content.destination+' 的改稿已定稿。',at);
    if (!journey || !plan || journey.detached || journey.status==='cancelled' || journey.cancellationRequested) return;
    if (!journey.registrationPending && (!old?.journey || old.journey.registrationPending)) {
        addVoyageEvent(tx,letter,'departure',journey.jobId,
            plan.content.destination+' 的行程已登记。'+(plan.travelDates?.startDate ?? ''),at);
    }
    for (const [index,update] of Object.entries(journey.adjustments ?? {})) {
        const before=old?.journey?.adjustments?.[Number(index)];
        if (update.skip===before?.skip && update.scheduledAt===before?.scheduledAt) continue;
        const time=update.scheduledAt && plan.travelDates ? new Intl.DateTimeFormat('zh-CN',{timeZone:plan.travelDates.timeZone,
            month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(update.scheduledAt):'';
        addVoyageEvent(tx,letter,'adjustment',index+'/'+(update.skip?'skip':update.scheduledAt),
            update.skip?'已跳过一站。':'到站时间已调整为 '+time,at);
    }
}
