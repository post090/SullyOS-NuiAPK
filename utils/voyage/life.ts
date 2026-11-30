import { voyageRouteIndexes, voyageStationByIndex, voyageSelections } from './route';
import type { DailySchedule, ScheduleSlot } from '../../types';
import { nowInTimeZone } from '../timezone';
import { SESSION_SPACE_ID } from '../userSpaces';
import { voyageEffectiveStopAt, voyageReturnAt, voyageRunNamespace, voyageStopAt } from './execution';
import { listInvitations, updateVoyageStopAdjustment } from './invitations';
import { INVITATIONS_CHANGED, type TravelInvitation } from './letter';
import { activeVoyageAt, replaceVoyageRegistrations, voyageLocalDate } from './lifeClock';

let loaded: Promise<void> | undefined;
let generation = 0;
let channel: BroadcastChannel | undefined;

export function refreshVoyageLives(): Promise<void> {
    const version = ++generation;
    return loaded = listInvitations().then(letters => {
        if (version === generation) replaceVoyageRegistrations(letters);
    }).catch(error => {
        if (version === generation) loaded = undefined;
        throw error;
    });
}

if (typeof window !== 'undefined') {
    if (typeof window.BroadcastChannel === 'function') {
        channel = new window.BroadcastChannel('sully-voyage-life:' + SESSION_SPACE_ID);
        channel.onmessage = () => { void refreshVoyageLives().catch(() => {}); };
    }
    window.addEventListener(INVITATIONS_CHANGED, () => {
        void refreshVoyageLives().catch(() => {});
        channel?.postMessage('changed');
    });
}

function itineraryClock(letter: TravelInvitation) {
    const dates = letter.approvedPlan?.travelDates;
    const stops = letter.approvedPlan?.content.itinerary?.stops;
    return dates && stops && { ...dates, stops, branches:letter.approvedPlan?.content.itinerary?.branches };
}

interface ScheduledStop { stopIndex: number; scheduledAt: number; skip: boolean }
const computedStops = new WeakMap<TravelInvitation, ScheduledStop[]>();
export function scheduledVoyageStops(letter: TravelInvitation): ScheduledStop[] {
    const cached = computedStops.get(letter);
    if (cached) return cached;
    const job = itineraryClock(letter);
    if (!job) return [];
    const experiences = new Map(letter.journey?.experiences.map(item => [item.stopIndex, item]));
    const adjustments = letter.journey?.adjustments ?? {};
    const selections = voyageSelections(letter.journey?.experiences ?? []);
    const order = voyageRouteIndexes(job,selections);
    const stops = order.map((stopIndex, position) => {
        const experience = experiences.get(stopIndex);
        const prior = experiences.get(order[position-1]);
        const scheduledAt = experience?.scheduledAt ?? voyageEffectiveStopAt(job, stopIndex, adjustments, prior && {
            stopIndex: prior.stopIndex, scheduledAt: prior.scheduledAt, extraMinutes: prior.delayMinutes,
        }, order[position-1] ?? -1);
        return { stopIndex, scheduledAt, skip: experience ? experience.action === 'skip' : !!adjustments[stopIndex]?.skip };
    });
    computedStops.set(letter, stops);
    return stops;
}

const clockLabel = (date: Date) => [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
const actionLabels = { visit: '到访', stay: '多留一会儿', rest: '休息', skip: '跳过' } as const;

export function projectVoyageDay(letter: TravelInvitation, at = new Date()): DailySchedule | null {
    const plan = letter.approvedPlan;
    const dates = plan?.travelDates;
    const journal = letter.journey;
    if (!plan || !dates || !journal || journal.detached || journal.registrationPending || ['completed', 'cancelled'].includes(journal.status)) return null;
    const date = voyageLocalDate(dates.timeZone, at);
    if (date < dates.startDate || date > dates.endDate) return null;
    const destination = plan.content.destination;
    const slots: ScheduleSlot[] = [
        { startTime: '00:00', activity: '旅途中的自由时间', location: destination, homePosition: { kind: 'away' } },
    ];
    const actual = journal.experiences.filter(item => item.timestamp <= at.getTime());
    const recent = actual.filter(item=>item.reply).sort((a,b) => b.timestamp - a.timestamp).slice(0,2).reverse()
        .map(item => item.localDate + ' ' + item.place + '（' + actionLabels[item.action] + '）：' + item.reply.slice(0,450)).join('\n');
    const upcoming: string[] = [];
    for (const {stopIndex, scheduledAt, skip} of scheduledVoyageStops(letter)) {
        const stop = voyageStationByIndex(plan.content.itinerary!,stopIndex)!;
        const experience = actual.find(item => item.stopIndex === stopIndex);
        const place = experience?.reply ? stop.place : stop.reviewLabel ?? stop.place;
        const startsOn = voyageLocalDate(dates.timeZone, new Date(scheduledAt));
        if (startsOn !== date) {
            const endAt = scheduledAt + (stop.durationMinutes + (experience?.delayMinutes ?? 0)) * 60_000;
            if (startsOn < date && !skip && voyageLocalDate(dates.timeZone, new Date(endAt - 1)) >= date) {
                slots[0] = { ...slots[0], activity: '跨日行程 ' + place, location: place };
                if (voyageLocalDate(dates.timeZone, new Date(endAt)) === date) slots.push({
                    startTime: clockLabel(nowInTimeZone(dates.timeZone, new Date(endAt))), activity: '旅途中的自由时间',
                    location: destination, homePosition: { kind:'away' },
                });
            }
            continue;
        }
        const activity = experience ? actionLabels[experience.action] : skip ? '已取消安排' : '计划到访';
        slots.push({ voyageStopIndex: stopIndex, startTime: clockLabel(nowInTimeZone(dates.timeZone, new Date(scheduledAt))),
            activity: activity + ' ' + place, location: place, homePosition: { kind: 'away' } });
        if (!experience && !skip) upcoming.push(place);
    }
    return {
        id: letter.charId + '_' + date, charId: letter.charId, date, generatedAt: journal.registeredAt,
        slots: slots.sort((a,b) => a.startTime.localeCompare(b.startTime)),
        voyage: { letterId: letter.id, destination, timeZone: dates.timeZone, recent,
            outline: upcoming.slice(0,4).join('、') + (upcoming.length > 4 ? '等' : '') },
    };
}

export async function loadVoyageLives(): Promise<void> {
    if (typeof indexedDB !== 'undefined') {
        // A refresh can overtake a pending cold read when a scene comes in.
        let pending: Promise<void>;
        do {
            pending = loaded ?? refreshVoyageLives();
            await pending;
        } while (loaded && loaded !== pending);
    }
}

export class VoyageNeedsPlanning extends Error {}
export async function getVoyageDailySchedule(charId: string, at = new Date()): Promise<DailySchedule | null> {
    try { await loadVoyageLives(); } catch { /* The last known registration still applies while offline. */ }
    const letter = activeVoyageAt(charId, at);
    return letter ? projectVoyageDay(letter, at) : null;
}

export function hasOccupiedVoyageStop(letter: TravelInvitation, now = Date.now()): boolean {
    return scheduledVoyageStops(letter).some(({stopIndex, scheduledAt, skip}) => {
        const stop = voyageStationByIndex(letter.approvedPlan!.content.itinerary!,stopIndex)!;
        const exp = letter.journey?.experiences.find(item => item.stopIndex === stopIndex);
        return !skip && exp?.action !== 'rest' && scheduledAt <= now
            && now < scheduledAt + (stop.durationMinutes + (exp?.delayMinutes ?? 0)) * 60_000;
    });
}

export type VoyageStopAdjustment = { scheduledAt: number } | { skip: true };

export async function reviseVoyageStop(letter: TravelInvitation, stopIndex: number, adjustment: VoyageStopAdjustment): Promise<TravelInvitation> {
    const run = () => submitVoyageAdjustment(letter, stopIndex, adjustment);
    return globalThis.navigator?.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-adjust/' + letter.id, run) : run();
}

async function submitVoyageAdjustment(letter: TravelInvitation, stopIndex: number, adjustment: VoyageStopAdjustment): Promise<TravelInvitation> {
    const fresh = (await listInvitations()).find(row => row.id === letter.id && row.charId === letter.charId);
    const job = fresh && itineraryClock(fresh);
    const journey = fresh?.journey;
    if (!fresh || !job || !journey || journey.detached || journey.registrationPending || !['scheduled','traveling'].includes(journey.status)
        || journey.jobId !== letter.journey?.jobId || fresh.approvedPlan?.digest !== letter.approvedPlan?.digest) throw new Error('旅程已更新，请重新打开行程。');
    const stops = scheduledVoyageStops(fresh);
    const position = stops.findIndex(item=>item.stopIndex===stopIndex);
    const target = stops[position];
    if (!target || journey.experiences.some(item => item.stopIndex === stopIndex) || Date.now() >= target.scheduledAt)
        throw new Error('这一站已经开始，不能再调整。');
    const previous = journey.adjustments?.[stopIndex];
    if (('skip' in adjustment && previous?.skip) || ('scheduledAt' in adjustment && !previous?.skip && previous?.scheduledAt === adjustment.scheduledAt)) return fresh;
    if (target.skip) throw new Error('这一站已经跳过。');
    if ('scheduledAt' in adjustment) {
        const next = stops.slice(position + 1).find(stop => !stop.skip);
        if (!Number.isSafeInteger(adjustment.scheduledAt) || adjustment.scheduledAt <= Date.now()) throw new Error('请选择还来得及到达的时间。');
        const stop = voyageStationByIndex(job,stopIndex)!;
        const nominal = voyageStopAt(job,stopIndex);
        const when = adjustment.scheduledAt;
        const endsAt = when + stop.durationMinutes * 60000;
        if (next && endsAt > next.scheduledAt || endsAt > voyageReturnAt(job))
            throw new VoyageNeedsPlanning('这个时间会影响下一站或返程，需要旅行者请 Dot 重排接驳。');
        if (when < target.scheduledAt || when > nominal + (stop.flexibleMinutes ?? 0) * 60000 ||
            voyageLocalDate(job.timeZone,new Date(when)) !== voyageLocalDate(job.timeZone,new Date(nominal)))
            throw new VoyageNeedsPlanning('这个时间超出本站预留的余量，需要旅行者请 Dot 核对接驳。');
    }
    const { ActiveMsgClient } = await import('../activeMsgClient');
    await ActiveMsgClient.writeClientStateValue(voyageRunNamespace(fresh.charId, journey.jobId), 'adjust:' + stopIndex,
        JSON.stringify({ planDigest: fresh.approvedPlan!.digest, ...adjustment }));
    if ('scheduledAt' in adjustment) await ActiveMsgClient.queueAdjustedVoyageStop(fresh.charId,journey.jobId,stopIndex,adjustment.scheduledAt);
    return updateVoyageStopAdjustment(fresh.id, fresh.charId, journey.jobId, stopIndex, adjustment);
}
