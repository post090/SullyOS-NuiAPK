import {voyageStationByIndex} from '../../../utils/voyage/route';
import {queueVoyageReview,travelProgress} from './voyageReviewQueue';
import type {KindTransport} from './fireKinds';
import {voyageRunNamespace,type VoyageExecutionJob,type VoyageExperience} from '../../../utils/voyage/execution';

export function fundingForWish(job:VoyageExecutionJob, history:VoyageExperience[]) {
    const funding = job.funding;
    if (!funding) return undefined;
    let spent = 0;
    for (const event of history) {
        const paid = event.purchase;
        if (!paid) continue;
        const index = voyageStationByIndex(job,event.stopIndex)?.offers?.findIndex(o => o.label===paid.label && o.kind===paid.kind &&
            o.amount===paid.amount && o.currency===paid.currency);
        const charge = index !== undefined && index >= 0 ? funding.offerPrices?.[event.stopIndex]?.[index] : undefined;
        if (charge === undefined && paid.currency !== funding.currency) return {currency:funding.currency};
        spent += charge ?? paid.amount;
    }
    const digits = new Intl.NumberFormat('en',{style:'currency',currency:funding.currency}).resolvedOptions().maximumFractionDigits ?? 2;
    return {currency:funding.currency,budget:Number(Math.max(0,funding.budget-spent).toFixed(digits))};
}

export async function forwardVoyageWish(ctx:KindTransport, job:VoyageExecutionJob, result:VoyageExperience, history:VoyageExperience[]) {
    const desk = job.changeDesk;
    if (!desk || !result.changeRequest || !ctx.readState || !ctx.writeState) return;
    const ns = voyageRunNamespace(job.charId,job.jobId), key = 'wish:'+result.stopIndex;
    const existing = (await ctx.readState(ns,{key})).find(x=>x.key===key)?.value;
    if (existing) {
        await queueVoyageReview(ctx,job,result.stopIndex,0);
        return;
    }
    // Queue first. A failed delivery can be retried by this one wish's own task even with the phone closed.
    await queueVoyageReview(ctx,job,result.stopIndex,0);
    try {
        ctx.throwIfCancelled?.();
        if ((await ctx.readState(ns,{key:'cancelled'})).some(x=>x.key==='cancelled' && x.value)) return;
        // Existing Workers support manual redirects. The non-2xx check below rejects the first hop.
        const res = await fetch(desk.origin+'/travel-wish',{method:'POST', redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(5000),
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+desk.pass},
            body:JSON.stringify({planDigest:job.planDigest,stopIndex:result.stopIndex,wish:result.changeRequest,progress:travelProgress(history),funding:fundingForWish(job,history)})});
        if (!res.ok) return;
        const ack:unknown = await res.json();
        if (ack && typeof ack === 'object' && 'requestId' in ack && typeof ack.requestId === 'string' && /^[a-f0-9]{64}$/.test(ack.requestId))
            await ctx.writeState(ns,[{key,value:ack.requestId}]);
    } catch { /* The saved private journal stays deliverable. The device can repeat this exact request. */ }
}
