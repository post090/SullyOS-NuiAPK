import { MAX_VOYAGE_SOURCES, readItinerary, type VoyageBranch, type VoyageOffer, type VoyageStop } from './itinerary';
import { voyageStationByIndex, voyageStationCount } from './route';
import { calendarDay, readTravelDates } from './reviewDates';
import { parseModelCalls, type AmsgModelCall } from '../amsgApiCallRecords';

export const VOYAGE_STOP_KIND = 'voyage-stop';
export const VOYAGE_EXPERIENCE_KIND = 'voyage-experience';
export const voyageRunNamespace = (charId: string, jobId: string) => {
    const ns = 'amsg:voyage:' + encodeURIComponent(charId) + ':' + jobId;
    return ns.length <= 128 ? ns : 'amsg:voyage:' + jobId;
};
// The scheduling endpoint accepts RFC-shaped UUIDs only. jobId already contains 256 bits of
// SHA-256; keep 101 bits of identity plus the stop number for the primary station task.
export function voyageTaskUuid(jobId:string, i:number):string {
    return jobId.slice(0,8)+'-'+jobId.slice(8,12)+'-8'+jobId.slice(13,16)+'-a'+jobId.slice(17,20)+'-'+jobId.slice(20,30)+i.toString(16).padStart(2,'0');
}
export async function voyageAdjustedUuid(jobId:string,i:number,when:number):Promise<string> {
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([jobId,i,when])));
    const hex = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    // -1 is the review mailbox before departure. Its UUID suffix still needs two
    // hexadecimal digits; no real station can use 0xff.
    return voyageTaskUuid(hex,i===-1 ? 255 : i);
}
export const voyageExperienceId = (jobId: string, index: number) => jobId + ':' + index;

export interface VoyageExecutionJob {
    v: 1;
    jobId: string;
    letterId: string;
    charId: string;
    planDigest: string;
    destination: string;
    timeZone: string;
    startDate: string;
    endDate: string;
    identityContext: string;
    useVision?: true;
    companions?: string;
    funding?: {mode:'self'; currency:string; budget:number; offerPrices?:number[][]};
    changeDesk?: {origin:string;pass:string};
    stops: VoyageStop[];
    branches?: VoyageBranch[];
}
export interface VoyageExperience {
    v: 1;
    resultKind: 'voyage-experience';
    jobId: string;
    letterId: string;
    charId: string;
    planDigest: string;
    experienceId: string;
    stopIndex: number;
    scheduledAt: number;
    timestamp: number;
    action: 'visit' | 'stay' | 'skip' | 'rest' | 'return';
    origin?: 'schedule';
    reason?: 'missed' | 'schedule-skip' | 'model-unavailable';
    reply: string;
    share?: {kind: 'postcard' | 'photo'; caption: string; photoIndex?: number};
    collectedPhotoIndexes?: number[];
    purchase?: VoyageOffer;
    extraMinutes?: number;
    branchChoice?: string;
    changeRequest?: string;
    usage?: {promptTokens?:number;completionTokens?:number};
    apiAttempt?: VoyageApiAttempt;
}

export interface VoyageApiAttempt { key: string; call: AmsgModelCall }
export function readVoyageAttempt(raw: unknown): VoyageApiAttempt | undefined {
    if (!record(raw) || typeof raw.key !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(raw.key)) return;
    const call = parseModelCalls([raw.call])?.[0];
    if (call && Number.isSafeInteger(call.completedAt) && call.completedAt > 0) return {key: raw.key, call};
}

export const isVoyageJobId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const index = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const stamp = (v: unknown): v is number => typeof v === 'number' && v > 0 && Number.isSafeInteger(v) && Number.isFinite(new Date(v).getTime());
export function readVoyageChangeDesk(desk:unknown):VoyageExecutionJob['changeDesk'] {
    if (!record(desk) || !text(desk.origin,300) || !text(desk.pass,1024) || !/^[\w-]+(?:\.[\w-]+){1,2}$/.test(desk.pass)) return undefined;
    try {
        const url=new URL(desk.origin);
        if (url.protocol!=='https:' || url.username || url.password || url.port || url.pathname!=='/' || url.search || url.hash
            || !/^[a-z\d][a-z\d-]*\.[a-z\d][a-z\d-]*\.workers\.dev$/i.test(url.hostname)) return undefined;
        return {origin:url.origin,pass:desk.pass};
    } catch { return undefined; }
}
export function parseVoyageExecutionJob(raw: unknown): VoyageExecutionJob | null {
    try {
        const v: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!record(v) || v.v !== 1 || !isVoyageJobId(v.jobId) || !isVoyageJobId(v.planDigest)
            || !text(v.charId, 256) || !text(v.letterId, 256) || !text(v.destination, 2000) || !text(v.identityContext, 256 * 1024)) return null;
        const itinerary = readItinerary(v, MAX_VOYAGE_SOURCES);
        const dates = readTravelDates(v.startDate, v.endDate, itinerary);
        const changeDesk=readVoyageChangeDesk(v.changeDesk);
        if (v.changeDesk!==undefined && !changeDesk) return null;
        let funding: VoyageExecutionJob['funding'];
        if (v.funding !== undefined) {
            const f=v.funding;
            if (!record(f) || f.mode !== 'self' || typeof f.currency!=='string' || !/^[A-Z]{3}$/.test(f.currency)
                || typeof f.budget!=='number' || !Number.isFinite(f.budget) || f.budget<0) return null;
            funding={mode:'self',currency:f.currency,budget:f.budget};
            if (f.offerPrices !== undefined) {
                const rows = f.offerPrices;
                if (!Array.isArray(rows) || rows.length !== voyageStationCount(itinerary) ||
                    !rows.every((prices,i) => Array.isArray(prices) && prices.length === (voyageStationByIndex(itinerary,i)?.offers?.length ?? 0) &&
                        prices.every((n:unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0))) return null;
                funding.offerPrices = rows;
            }
        }
        return { v: 1, jobId: v.jobId, charId: v.charId, letterId: v.letterId, planDigest: v.planDigest,
            identityContext: v.identityContext, destination: v.destination, ...dates, stops: itinerary.stops, ...(itinerary.branches && {branches:itinerary.branches}),
            ...(v.useVision===true && {useVision:true}), ...(text(v.companions,1000) && {companions:v.companions}), ...(funding && {funding}),
            ...(changeDesk && {changeDesk}) };
    } catch { return null; }
}

export function parseVoyageExperience(raw: unknown): VoyageExperience | null {
    try {
        const v: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!record(v) || v.v !== 1 || v.resultKind !== VOYAGE_EXPERIENCE_KIND || !isVoyageJobId(v.jobId) || !isVoyageJobId(v.planDigest)
            || !text(v.letterId, 256) || !text(v.charId, 256) || !index(v.stopIndex, 48) || v.experienceId !== voyageExperienceId(v.jobId, v.stopIndex)
            || !stamp(v.scheduledAt) || !stamp(v.timestamp) || !['visit','stay','skip','rest','return'].includes(String(v.action))) return null;
        const action = v.action as VoyageExperience['action'];
        if (v.origin !== undefined && (v.origin !== 'schedule' || !['skip', 'return'].includes(action))) return null;
        if (v.origin === 'schedule' ? v.reply !== '' : !text(v.reply, 2000)) return null;
        const result: VoyageExperience = { v: 1, resultKind: VOYAGE_EXPERIENCE_KIND, jobId:v.jobId, charId:v.charId,
            letterId:v.letterId, planDigest:v.planDigest, stopIndex:v.stopIndex, experienceId:v.experienceId as string,
            scheduledAt:v.scheduledAt, timestamp:v.timestamp, action, reply:v.reply as string };
        if (v.origin === 'schedule') {
            const reason=v.reason;
            return { ...result, origin:'schedule', ...((reason==='missed' || reason==='schedule-skip' || reason==='model-unavailable') && {reason}) };
        }
        result.apiAttempt = readVoyageAttempt(v.apiAttempt);
        if (v.branchChoice !== undefined) {
            if (!text(v.branchChoice,64) || action === 'return') return null;
            result.branchChoice = v.branchChoice;
        }
        if (record(v.usage)) {
            const {promptTokens,completionTokens}=v.usage;
            if (index(promptTokens,Number.MAX_SAFE_INTEGER) || index(completionTokens,Number.MAX_SAFE_INTEGER))
                result.usage={...(index(promptTokens,Number.MAX_SAFE_INTEGER) && {promptTokens}),
                    ...(index(completionTokens,Number.MAX_SAFE_INTEGER) && {completionTokens})};
        }
        if (v.share !== undefined) {
            const s = v.share;
            if (!record(s) || (s.kind !== 'postcard' && s.kind !== 'photo') || !text(s.caption, 400)
                || (s.photoIndex !== undefined && !index(s.photoIndex, 2)) || (s.kind === 'photo' && s.photoIndex === undefined)) return null;
            result.share = {kind:s.kind, caption:s.caption, ...(s.photoIndex !== undefined && {photoIndex:s.photoIndex})};
        }
        if (v.purchase !== undefined) {
            const p = v.purchase;
            if (!record(p) || !text(p.label,120) || typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency)
                || typeof p.amount !== 'number' || !Number.isFinite(p.amount) || p.amount <= 0 || p.amount > Number.MAX_SAFE_INTEGER
                || (p.kind !== 'souvenir' && p.kind !== 'consumable')) return null;
            result.purchase = { label:p.label, currency:p.currency, amount:p.amount, kind:p.kind };
        }
        if (v.changeRequest !== undefined) {
            if (!text(v.changeRequest, 600)) return null;
            result.changeRequest = v.changeRequest;
        }
        if (v.extraMinutes !== undefined) {
            if (!index(v.extraMinutes, 2880) || action !== 'stay') return null;
            result.extraMinutes = v.extraMinutes;
        }
        if (v.collectedPhotoIndexes !== undefined) {
            if (!Array.isArray(v.collectedPhotoIndexes) || v.collectedPhotoIndexes.length > 3 || !v.collectedPhotoIndexes.every(k=>index(k,2))) return null;
            result.collectedPhotoIndexes = [...new Set(v.collectedPhotoIndexes)];
        }
        return result;
    } catch { return null; }
}

// Resolve a wall clock without depending on the device timezone. In a fall-back fold take the first
// occurrence. In a spring-forward gap use the same minute on the other side of the gap.
function wallClock(day: number, time: string, timeZone: string): number {
    const [hours, minutes] = time.split(':').map(Number);
    const target = (day * 1440 + hours * 60 + minutes) * 60000;
    const fmt = new Intl.DateTimeFormat('en-GB', { timeZone, year:'numeric', month:'2-digit', day:'2-digit',
        hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
    const wall = (ms:number) => {
        const fields = Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,Number(p.value)]));
        return Date.UTC(fields.year, fields.month-1, fields.day, fields.hour, fields.minute);
    };
    const probes = [target-36*3600000, target, target+36*3600000];
    const candidates = [...new Set(probes.map(p=>target-(wall(p)-p)))].sort((a,b)=>a-b);
    return candidates.find(c=>wall(c)===target) ?? candidates.find(c=>wall(c)>target) ?? candidates[0];
}
type ItineraryClock = Pick<VoyageExecutionJob, 'startDate' | 'endDate' | 'timeZone' | 'stops' | 'branches'>;
export function voyageStopAt(job: ItineraryClock, i: number): number {
    const stop = voyageStationByIndex(job,i);
    return stop ? wallClock(calendarDay(job.startDate)+stop.day-1, stop.startLocal, job.timeZone) : voyageReturnAt(job);
}

/** A forked itinerary registers clock times, not mutually exclusive destinations. One
 * wake can serve multiple alternatives at the same instant. Only the committed path
 * can open its station; a model/provider failure cannot strand later days of the trip. */
export function voyageRegistrationStops(job: ItineraryClock & {jobId:string}) {
    const wallSlots = new Set<string>();
    return Array.from({length:voyageStationCount(job)+1},(_,stopIndex) => {
        const firstSendTime = voyageStopAt(job,stopIndex);
        return {uuid:voyageTaskUuid(job.jobId,stopIndex), stopIndex, firstSendTime,
            ...(job.branches?.length && {voyageWakeAt:firstSendTime})};
    }).sort((a,b)=>a.firstSendTime-b.firstSendTime || a.stopIndex-b.stopIndex).filter(slot => {
        if (!slot.voyageWakeAt) return true;
        const stop = voyageStationByIndex(job,slot.stopIndex);
        const wallSlot = stop ? stop.day+':'+stop.startLocal : 'return';
        if (wallSlots.has(wallSlot)) return false;
        wallSlots.add(wallSlot);
        return true;
    });
}
export function voyageReturnAt(job: ItineraryClock): number {
    return wallClock(calendarDay(job.endDate)+1, '00:00', job.timeZone);
}
export function voyageEffectiveStopAt(job: ItineraryClock, i:number, adjustments: Record<number,{scheduledAt?:number;skip?:true}>,
    previous?: {stopIndex:number;scheduledAt:number;extraMinutes?:number}, previousIndex = i-1): number {
    const stop = voyageStationByIndex(job,i);
    if (!stop) return voyageReturnAt(job);
    const nominal = voyageStopAt(job,i);
    let due = Math.max(nominal, adjustments[i]?.scheduledAt ?? nominal);
    const prior = voyageStationByIndex(job,previousIndex);
    if (prior && previous?.stopIndex === previousIndex && previous.extraMinutes && prior.day === stop.day) {
        due = Math.max(due, previous.scheduledAt + (prior.durationMinutes + previous.extraMinutes)*60000);
    }
    return due;
}
