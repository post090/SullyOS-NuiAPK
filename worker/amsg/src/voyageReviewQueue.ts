import {AMSG_BACKGROUND_JOB_SUBTYPE} from '../../../utils/amsgTaskKinds';
import {voyageAdjustedUuid,type VoyageExecutionJob,type VoyageExperience} from '../../../utils/voyage/execution';
import type {KindTransport} from './fireKinds';

export const VOYAGE_REVISION_KIND = 'voyage-revision';
export function travelProgress(history:VoyageExperience[]) {
    return history.filter(e=>e.action!=='return').map(({stopIndex,action,branchChoice})=>({
        stopIndex,action,...(branchChoice && {branchChoice})
    }));
}

export async function queueVoyageReview(ctx:KindTransport, job:VoyageExecutionJob, index:number, attempt:number) {
    if (!ctx.scheduleTask || attempt > 320) return;
    const delayMinutes = [2,5,10,20,30,60][Math.min(5,attempt)];
    await ctx.scheduleTask({firstSendTime:new Date(Date.now()+delayMinutes*60_000).toISOString(),
        uuid:await voyageAdjustedUuid(job.jobId,index,-1-attempt),tzId:job.timeZone,recurrenceType:'none',
        messageType:'auto',messageSubtype:AMSG_BACKGROUND_JOB_SUBTYPE,
        metadata:{amsgKind:VOYAGE_REVISION_KIND,amsgJobId:job.jobId,charId:job.charId,voyageStopIndex:index,attempt}});
}
