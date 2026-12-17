import {checkRevision,remainingStops} from './revisionStops';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { SESSION_SPACE_ID } from '../userSpaces';
import { voyageStopAt } from './execution';
import { AmendmentBudgetChanged, checkAmendmentFunding } from './finance';
import { DB } from '../db';
import { listInvitations, writeLetter } from './invitations';
import { matchesTripDigest, type TravelInvitation, type VoyageTransferReceipt } from './letter';
import { stationWish } from './journalTypes';

function clock(letter:TravelInvitation) {
    const dates = letter.approvedPlan?.travelDates;
    const stops = letter.approvedPlan?.content.itinerary?.stops;
    if (!dates || !stops?.length) throw new Error('请先确认这段行程的日期和站点。');
    return {...dates,stops};
}

export function amendmentParent(child:TravelInvitation, letters:TravelInvitation[]) {
    const origin = child.amendmentOrigin;
    if (!origin) return undefined;
    return letters.find(row => row.id === origin.id && row.charId === child.charId && row.approvedPlan?.digest === origin.digest);
}

function inspect(child:TravelInvitation, letters:TravelInvitation[]) {
    const parent = amendmentParent(child,letters);
    const origin = child.amendmentOrigin;
    if (!origin || !parent?.journey || parent.journey.detached || child.journey?.detached || child.id === parent.id
        || !stationWish(parent.journey,origin.stopIndex))
        throw new Error('这份心愿与原来的旅行记录不符，请重新打开原手帐。');
    if (!parent.continuedBy && (parent.journey.status==='cancelled' || parent.journey.cancellationRequested))
        throw new Error('原行程已收起，无法接续。');
    if (!child.approvedPlan || !child.approvedPlan.travelDates || child.reply?.decision !== 'accept')
        throw new Error('这段新行程需要旅行者先确认路线和日期。');
    if (!parent.continuedBy && parent.approvedPlan?.content.itinerary && child.approvedPlan.content.itinerary) {
        checkRevision(remainingStops(parent.approvedPlan.content.itinerary,origin.stopIndex,parent.journey.experiences),
            child.approvedPlan.content.itinerary.stops,child.approvedPlan.content.revisionStops);
    }
    if (child.proposal?.currency !== parent.proposal?.currency) throw new Error('新行程的付款方式与原旅行不符，请核对申请。');
    if (parent.continuedBy && (parent.continuedBy.letterId !== child.id || parent.continuedBy.digest !== child.approvedPlan.digest))
        throw new Error('原来的旅程已经接上另一份行程。');
    const parentActive = parent.journey.status === 'scheduled' || parent.journey.status === 'traveling';
    return { parent, overlaps:parentActive };
}

/** The same check guards UI, catch-up and direct registration. */
export function assertAmendmentReady(child:TravelInvitation, letters:TravelInvitation[]) {
    if (!child.amendmentOrigin) return;
    const {parent,overlaps} = inspect(child,letters);
    if (!parent.continuedBy || overlaps) throw new Error('请先在旅途手帐确认新的出发安排。');
}

async function markUnavailable(child:TravelInvitation,parent:TravelInvitation,kind:'missed_connection'|'insufficient_budget',funding?:TravelInvitation['proposal']) {
    const plan=child.approvedPlan!;
    if (!child.planningServiceHash || child.journeyReviewsAmendment || child.journey || parent.continuedBy || parent.journey?.cancellationRequested) return;
    const receipt:VoyageTransferReceipt={version:plan.version,digest:plan.digest,kind,...(funding && {funding})};
    await writeLetter(child.id,child.charId,saved=>{
        if (!saved || saved.journey || saved.journeyReviewsAmendment || saved.approvedPlan?.version!==plan.version || saved.approvedPlan.digest!==plan.digest) return;
        // The role's signed copy and reply remain in review history. This version can no longer depart.
        const next={...saved,amendmentTransfer:receipt};
        delete next.approvedPlan;
        return {letter:next};
    });
}

export async function arrangeAmendment(child:TravelInvitation,actor:CharacterProfile,user:UserProfile,config:APIConfig,confirmed:boolean) {
    const run = async () => {
        const letters = await listInvitations();
        const fresh = letters.find(row => row.id === child.id && row.charId === actor.id);
        if (!fresh || child.charId !== actor.id || !child.approvedPlan || fresh.approvedPlan?.digest !== child.approvedPlan.digest)
            throw new Error('新行程刚刚更新，请重新看一遍。');
        if (fresh.journeyReviewsAmendment) throw new Error('这封心愿随旅程自动接续，请在手帐收取回信。');
        let {parent,overlaps} = inspect(fresh,letters);
        if (!await matchesTripDigest(fresh.approvedPlan)) throw new Error('这份新行程的内容不完整，请重新同步。');
        if (fresh.proposal && !fresh.journey && overlaps && (confirmed || parent.continuedBy)) {
            // Collect receipts that arrived while the phone was away before offering to stop
            // the original route. Any final receipt racing cancellation is still checked at debit.
            const {recoverJourney} = await import('./catchUp');
            await recoverJourney(parent);
            ({parent,overlaps} = inspect(fresh,await listInvitations()));
        }
        // Recheck immediately before accepting the handoff, after syncing any outstanding receipts.
        // A persisted handoff must finish the same registration even if that registration timed out.
        if (!fresh.journey && !parent.continuedBy && voyageStopAt(clock(fresh),0)<=Date.now()) {
            if (confirmed) await markUnavailable(fresh,parent,'missed_connection');
            throw new Error('这段新行程的第一站已经过时，需要策划重新核对接驳。');
        }
        if (fresh.proposal && !fresh.journey) {
            try { checkAmendmentFunding(fresh,parent,await DB.getWalletProfile(actor.id),overlaps); }
            catch(error) {
                if (confirmed && error instanceof AmendmentBudgetChanged) await markUnavailable(fresh,parent,'insufficient_budget',error.available);
                throw error;
            }
        }
        if (!parent.continuedBy && !confirmed) throw new Error('等待确认新的出发安排。');
        const {prepareJourney,cancelJourney,registerJourney}=await import('./cloudJourney');
        const prepared=!fresh.journey && !parent.continuedBy ? await prepareJourney(fresh,actor,user,config,letters) : undefined;
        if (!parent.continuedBy) {
            const latest=await listInvitations();
            const currentChild=latest.find(row=>row.id===fresh.id && row.charId===fresh.charId);
            if (currentChild?.approvedPlan?.digest!==fresh.approvedPlan.digest || currentChild.journey ||
                currentChild.journeyUseVision!==fresh.journeyUseVision || currentChild.sendTravelWishes!==fresh.sendTravelWishes ||
                voyageStopAt(clock(fresh),0)<=Date.now()) throw new Error('出发安排已变更，请重新核对接驳。');
            ({parent,overlaps}=inspect(fresh,latest));
            if (fresh.proposal) checkAmendmentFunding(fresh,parent,await DB.getWalletProfile(actor.id),overlaps);
            await writeLetter(parent.id,actor.id,current => {
                if (!current?.journey || current.journey.jobId !== parent.journey!.jobId || current.journey.detached
                    || current.journey.experiences.length!==parent.journey!.experiences.length || current.journey.cancellationRequested || current.journey.status==='cancelled'
                    || current.approvedPlan?.digest !== fresh.amendmentOrigin?.digest) throw new Error('原行程已变更，请重新查看。');
                if (current.continuedBy && (current.continuedBy.letterId !== fresh.id || current.continuedBy.digest !== fresh.approvedPlan!.digest))
                    throw new Error('已经确认了另一份后续行程。');
                if (current.continuedBy) return undefined;
                return {letter:{...current,continuedBy:{letterId:fresh.id,digest:fresh.approvedPlan!.digest,approvedAt:Date.now()}}};
            });
        }
        if (overlaps) await cancelJourney(parent);
        return registerJourney(fresh,actor,user,config,prepared);
    };
    return navigator.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-change/' + actor.id,run) : run();
}
