import type {KindTransport} from './fireKinds';
import {voyageRunNamespace,type VoyageExecutionJob,type VoyageExperience} from '../../../utils/voyage/execution';

export async function forwardVoyageWish(ctx:KindTransport, job:VoyageExecutionJob, result:VoyageExperience) {
    const desk = job.changeDesk;
    if (!desk || !result.changeRequest || !ctx.readState || !ctx.writeState) return;
    const ns = voyageRunNamespace(job.charId,job.jobId), key = 'wish:'+result.stopIndex;
    if ((await ctx.readState(ns,{key})).some(x=>x.key===key && x.value)) return;
    try {
        ctx.throwIfCancelled?.();
        if ((await ctx.readState(ns,{key:'cancelled'})).some(x=>x.key==='cancelled' && x.value)) return;
        const res = await fetch(desk.origin+'/travel-wish',{method:'POST', redirect:'error',credentials:'omit',signal:AbortSignal.timeout(5000),
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+desk.pass},
            body:JSON.stringify({planDigest:job.planDigest,stopIndex:result.stopIndex,wish:result.changeRequest})});
        if (!res.ok) return;
        const ack:unknown = await res.json();
        if (ack && typeof ack === 'object' && 'requestId' in ack && typeof ack.requestId === 'string' && /^[a-f0-9]{64}$/.test(ack.requestId))
            await ctx.writeState(ns,[{key,value:ack.requestId}]);
    } catch { /* The saved private journal stays deliverable. The device can repeat this exact request. */ }
}
