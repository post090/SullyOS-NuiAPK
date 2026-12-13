import {unpackStateValue} from '../../../utils/amsgFirePack';
import {AMSG_BACKGROUND_JOB_SUBTYPE} from '../../../utils/amsgTaskKinds';
import {isVoyageJobId,parseVoyageExecutionJob,voyageAdjustedUuid,voyageRegistrationStops,voyageRunNamespace,VOYAGE_STOP_KIND,type VoyageExecutionJob} from '../../../utils/voyage/execution';
import type {FireKindHandler,KindTransport} from './fireKinds';

export const VOYAGE_BOOKING_KIND='voyage-bookings';
// A scheduled task can outlive a failed or superseded handoff. Only the D1 winner may execute.
export async function continuationReady(ctx:Pick<KindTransport,'readState'>, charId:string, id:string, parent:string|undefined) {
    if (!parent) return true;
    if (!isVoyageJobId(parent)) return false;
    const rows=await ctx.readState!(voyageRunNamespace(charId,parent));
    const handoff=rows.find(r=>/^handoff:\d+$/.test(r.key));
    return !!handoff && JSON.parse(await unpackStateValue(handoff.value)).jobId===id;
}

export async function bookStations(ctx:KindTransport, job:VoyageExecutionJob, cursor:number) {
    await ctx.scheduleTask!({uuid:await voyageAdjustedUuid(job.jobId,cursor,-10000),
        firstSendTime:new Date(Date.now()+65_000).toISOString(),tzId:job.timeZone,recurrenceType:'none',messageType:'auto',
        messageSubtype:AMSG_BACKGROUND_JOB_SUBTYPE,metadata:{amsgKind:VOYAGE_BOOKING_KIND,amsgJobId:job.jobId,charId:job.charId,cursor}});
}
// The scheduling hook allows two bookings per fire. Stage the closest wake-up first and
// hand off the remaining bookings. A failed journal/model turn cannot strand a later branch.
export const voyageBookingHandler:FireKindHandler={
    async beforeFire({ctx,charId,taskMeta}) {
        const id=taskMeta.amsgJobId, cursor=taskMeta.cursor;
        if (!isVoyageJobId(id) || typeof cursor!=='number' || !Number.isInteger(cursor) || cursor<0) return {skip:true,reason:'invalid-booking'};
        const rows=await ctx.readState(voyageRunNamespace(charId,id));
        const plan=rows.find(r=>r.key==='plan')?.value;
        if (!plan || rows.some(r=>r.key==='cancelled' || r.key.startsWith('handoff:'))) return {skip:true,reason:'closed-booking'};
        const job=parseVoyageExecutionJob(await unpackStateValue(plan));
        if (!job || job.charId!==charId || job.jobId!==id) throw new Error('找不到要安排的后续行程。');
        if (!await continuationReady(ctx,charId,id,rows.find(r=>r.key==='prepared-for')?.value))
            return {skip:true,reason:'booking-not-selected'};
        const slots=voyageRegistrationStops(job);
        const slot=slots[cursor];
        if (!slot) return {skip:true,reason:'booking-complete'};
        await ctx.scheduleTask!({uuid:slot.uuid,firstSendTime:new Date(Math.max(Date.now()+65_000,slot.firstSendTime)).toISOString(),
            tzId:job.timeZone,recurrenceType:'none',messageType:'auto',messageSubtype:AMSG_BACKGROUND_JOB_SUBTYPE,
            metadata:{amsgKind:VOYAGE_STOP_KIND,amsgJobId:id,charId,voyageStopIndex:slot.stopIndex,...(slot.voyageWakeAt && {voyageWakeAt:slot.voyageWakeAt})}});
        if (cursor+1<slots.length) await bookStations(ctx,job,cursor+1);
        return {skip:true,reason:'voyage-booked'};
    },
    async llmOutput() {return {decision:'skip-push',reason:'voyage-booked'};}
};
