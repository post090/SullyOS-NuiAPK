import {unpackStateValue} from '../amsgFirePack';
import {receiveHandoff,syncRevisionLetters} from './receiveHandoff';
import {voyageRouteIndexes,voyageStationCount,voyageSelections} from './route';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { ActiveMsgClient } from '../activeMsgClient';
import { parseVoyageExperience, voyageRunNamespace } from './execution';
import { cancelJourney, registerJourney } from './cloudJourney';
import { accountVoyageExperience, applyVoyageApiCall, applyVoyageResult, readJournalLetter } from './journal';
import { cacheJourneyPhoto } from './photoCache';
import { keptPhotos } from './journalPhotos';
import { listInvitations, updateVoyageStopAdjustment, writeLetter } from './invitations';
import { BEFORE_DEPARTURE, readScheduleWishNote, stationWish } from './journalTypes';
import { finishCancelledJourney } from './finance';
import type { TravelInvitation } from './letter';
import { refreshVoyageLives } from './life';
import { amendmentParent, arrangeAmendment } from './changeover';

export async function recoverJourney(letter: TravelInvitation) {
    const journal = letter.journey;
    if (!journal || journal.detached) return;
    const entries = await ActiveMsgClient.readClientStateEntries(voyageRunNamespace(letter.charId, journal.jobId));
    const known = new Set(journal.experiences.map(e => e.id));
    const frozen = entries.some(entry => entry.key === 'cancelled' && entry.value === letter.approvedPlan?.digest);
    const receipts = entries.filter(e => /^experience:\d+$/.test(e.key)).map(e => parseVoyageExperience(e.value));
    for (const e of receipts.sort((a,b) => (a?.scheduledAt ?? 0) - (b?.scheduledAt ?? 0) || (a?.stopIndex ?? 0) - (b?.stopIndex ?? 0))) {
        if (!e || e.jobId !== journal.jobId || e.charId !== letter.charId || e.letterId !== letter.id) throw new Error('云端到站记录与这趟旅行不匹配。');
        if (e.planDigest!==letter.approvedPlan?.digest) throw new Error('云端记录的旅行版本不匹配。');
        if (known.has(e.experienceId)) { await accountVoyageExperience(e); continue; }
        if (!await applyVoyageResult(e)) throw new Error('旅行回执尚未核对。');
    }
    for (const e of entries) {
        if (e.key.startsWith('api:')) await applyVoyageApiCall(JSON.parse(e.value));
    }
    const notes=entries.filter(row=>/^wish-note:(?:-1|\d+)$/.test(row.key)).flatMap(row=>{
        const note=readScheduleWishNote(row.value);
        return note ? [{index:Number(row.key.slice(10)),note}] : [];
    });
    if (notes.length) await writeLetter(letter.id,letter.charId,saved=>{
        if (!saved?.journey || saved.journey.detached || saved.journey.jobId!==journal.jobId) return;
        const verified=notes.filter(({index,note})=>(index===BEFORE_DEPARTURE ? note.at>=saved.journey!.registeredAt : saved.journey!.experiences.some(e=>e.stopIndex===index && !!e.reply && !e.changeRequest && e.timestamp<=note.at))
            && saved.journey!.scheduleWishes?.[index]?.text!==note.text);
        if (!verified.length) return;
        return {letter:{...saved,journey:{...saved.journey,scheduleWishes:{...saved.journey.scheduleWishes,
            ...Object.fromEntries(verified.map(({index,note})=>[index,note]))}}}};
    });
    await syncRevisionLetters(letter,entries);
    const handoff=entries.find(row=>/^handoff:\d+$/.test(row.key));
    if (handoff && !entries.some(row=>row.key==='handoff-sent')) throw new Error('新路线已排期，等待策划确认接续。');
    if (handoff) {
        const child=await receiveHandoff(letter,await unpackStateValue(handoff.value));
        if (child.journey && !child.journey.detached && child.journey.status!=='cancelled') await recoverJourney(child);
        return;
    }
    if (frozen) {
        await finishCancelledJourney(letter);
        return;
    }
    const route = letter.approvedPlan?.content.itinerary;
    const stopCount = route ? voyageStationCount(route) : 0;
    for (const entry of entries) {
        const key = /^adjust:(\d+)$/.exec(entry.key);
        if (!key) continue;
        const index = Number(key[1]);
        if (index >= stopCount || journal.experiences.some(e=>e.stopIndex===index) || receipts.some(e=>e?.stopIndex===index)) continue;
        const row:unknown = JSON.parse(entry.value);
        if (!row || typeof row !== 'object' || !('planDigest' in row) || row.planDigest !== letter.approvedPlan?.digest) continue;
        const old = journal.adjustments?.[index];
        if (old?.skip) continue;
        if ('skip' in row && row.skip === true) await updateVoyageStopAdjustment(letter.id,letter.charId,journal.jobId,index,{skip:true});
        else if ('scheduledAt' in row && typeof row.scheduledAt === 'number' && Number.isSafeInteger(row.scheduledAt)
            && (old?.scheduledAt===undefined || row.scheduledAt>old.scheduledAt)) {
            if (row.scheduledAt > Date.now()) await ActiveMsgClient.queueAdjustedVoyageStop(letter.charId,journal.jobId,index,row.scheduledAt);
            await updateVoyageStopAdjustment(letter.id,letter.charId,journal.jobId,index,{scheduledAt:row.scheduledAt});
        }
    }
}

export async function receiveJourneyMailNotice(raw: unknown) {
    if (!raw || typeof raw !== 'object' || !('letterId' in raw) || typeof raw.letterId !== 'string'
        || !('charId' in raw) || !('jobId' in raw) || !('experienceId' in raw)) return false;
    const letter = await readJournalLetter(raw.letterId);
    if (!letter?.journey || letter.charId !== raw.charId || letter.journey.jobId !== raw.jobId || letter.journey.detached) return false;
    if (letter.journey.experiences.some(e => e.id === raw.experienceId && e.share)) return true;
    await recoverJourney(letter);
    const fresh = await readJournalLetter(raw.letterId);
    return fresh?.journey?.experiences.some(e => e.id === raw.experienceId && e.share) === true;
}

/** Called only on launch/return/network recovery. Stations execute independently of this reader. */
export async function catchUpJourneys(actors: CharacterProfile[], user: UserProfile, config: APIConfig) {
    const issues=new Map<string,string>();
    await refreshVoyageLives();
    const letters = await listInvitations();
    for (const letter of letters) {
        const actor = actors.find(a => a.id === letter.charId);
        if (!actor || !letter.approvedPlan || letter.journey?.detached) continue;
        try {
            if (letter.journey?.cancellationRequested && letter.journey.status !== 'cancelled' && letter.journey.status !== 'completed') {
                await cancelJourney(letter);
                continue;
            }
            if ((!letter.journey || letter.journey.registrationPending) && letter.journey?.status !== 'cancelled') {
                if (letter.amendmentOrigin) {
                    if (letter.journey?.registrationPending) await recoverJourney(letter);
                    const parent = amendmentParent(letter,letters);
                    if (!letter.journeyReviewsAmendment && parent && (parent.continuedBy
                        ? parent.continuedBy.letterId === letter.id && parent.continuedBy.digest === letter.approvedPlan.digest
                        : parent.journey?.status !== 'cancelled' && !parent.journey?.cancellationRequested))
                        await arrangeAmendment(letter,actor,user,config,true);
                } else if (letter.journeyConsent) await registerJourney(letter, actor, user, config);
            }
            if (!letter.journey) continue;
            const route = letter.approvedPlan.content.itinerary;
            const count = route && voyageRouteIndexes(route,voyageSelections(letter.journey.experiences)).length;
            if (letter.journey.status !== 'cancelled' && (letter.journey.status !== 'completed' || letter.journey.experiences.length !== count || letter.sendTravelWishes && !letter.continuedBy && (stationWish(letter.journey,BEFORE_DEPARTURE) || letter.journey.experiences.some(e=>stationWish(letter.journey!,e.stopIndex))))) {
                await recoverJourney(letter);
            }
        } catch (e) { issues.set(letter.id,(e as Error).message); }
    }
    if (typeof window!=='undefined') window.dispatchEvent(new CustomEvent('voyage-sync-result',{detail:issues}));
    // A slow remote image must never delay receipt processing for the next traveler.
    if (!photosPending) photosPending=refreshPhotos(letters,actors).finally(()=>{photosPending=undefined;});
}

let photosPending: Promise<void> | undefined;
async function refreshPhotos(letters: TravelInvitation[], actors: CharacterProfile[]) {
    const seen=new Set<string>();
    let fetched=0;
    for (const letter of letters) {
        if (!letter.journey || letter.journey.detached || !actors.some(actor=>actor.id===letter.charId)) continue;
        for (const entry of letter.journey.experiences) {
            for (const kept of keptPhotos(entry)) {
                if (!kept.photoRef || seen.has(kept.photoRef)) continue;
                seen.add(kept.photoRef);
                if (await cacheJourneyPhoto({photo:kept.photo,photoRef:kept.photoRef})==='attempted' && ++fetched>=4) return;
            }
        }
    }
}
