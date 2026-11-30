import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { SESSION_SPACE_ID } from '../userSpaces';
import { voyageReturnAt, voyageStopAt } from './execution';
import { checkAmendmentFunding } from './finance';
import { DB } from '../db';
import { listInvitations, writeLetter } from './invitations';
import { matchesTripDigest, type TravelInvitation } from './letter';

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
        || !parent.journey.experiences.some(entry => entry.stopIndex === origin.stopIndex && entry.changeRequest))
        throw new Error('这份心愿与原来的旅行记录不符，请重新打开原手帐。');
    if (!child.approvedPlan || !child.approvedPlan.travelDates || child.reply?.decision !== 'accept')
        throw new Error('这段新行程需要双方先确认路线和日期。');
    if (child.proposal?.currency !== parent.proposal?.currency) throw new Error('新行程的付款方式与原旅行不符，请核对申请。');
    if (parent.continuedBy && (parent.continuedBy.letterId !== child.id || parent.continuedBy.digest !== child.approvedPlan.digest))
        throw new Error('原来的旅程已经接上另一份行程。');
    const next = clock(child), first = voyageStopAt(next,0);
    if ((!child.journey || child.journey.registrationPending) && first <= Date.now()) throw new Error('这段新行程的第一站已经过时，请先收取已寄出的回执，再确认未来的出发日期。');
    const old = clock(parent);
    const overlaps = first < voyageReturnAt(old) && voyageStopAt(old,0) < voyageReturnAt(next);
    const parentActive = parent.journey.status === 'scheduled' || parent.journey.status === 'traveling';
    return { parent, overlaps:overlaps && parentActive };
}

/** The same check guards UI, catch-up and direct registration. */
export function assertAmendmentReady(child:TravelInvitation, letters:TravelInvitation[]) {
    if (!child.amendmentOrigin) return;
    const {parent,overlaps} = inspect(child,letters);
    if (!parent.continuedBy || overlaps) throw new Error('请先在旅途手帐确认新的出发安排。');
}

export async function arrangeAmendment(child:TravelInvitation,actor:CharacterProfile,user:UserProfile,config:APIConfig,confirmed:boolean) {
    const run = async () => {
        const letters = await listInvitations();
        const fresh = letters.find(row => row.id === child.id && row.charId === actor.id);
        if (!fresh || child.charId !== actor.id || !child.approvedPlan || fresh.approvedPlan?.digest !== child.approvedPlan.digest)
            throw new Error('新行程刚刚更新，请重新看一遍。');
        let {parent,overlaps} = inspect(fresh,letters);
        if (!await matchesTripDigest(fresh.approvedPlan)) throw new Error('这份新行程的内容不完整，请重新同步。');
        if (fresh.proposal && !fresh.journey && overlaps && (confirmed || parent.continuedBy)) {
            // Collect receipts that arrived while the phone was away before offering to stop
            // the original route. Any final receipt racing cancellation is still checked at debit.
            const {recoverJourney} = await import('./catchUp');
            await recoverJourney(parent);
            ({parent,overlaps} = inspect(fresh,await listInvitations()));
        }
        if (fresh.proposal && !fresh.journey) checkAmendmentFunding(fresh,parent,await DB.getWalletProfile(actor.id),overlaps);
        if (!parent.continuedBy) {
            if (!confirmed) throw new Error('等待确认新的出发安排。');
            await writeLetter(parent.id,actor.id,current => {
                if (!current?.journey || current.journey.jobId !== parent.journey!.jobId || current.journey.detached
                    || current.approvedPlan?.digest !== fresh.amendmentOrigin?.digest) throw new Error('原行程已变更，请重新查看。');
                if (current.continuedBy && (current.continuedBy.letterId !== fresh.id || current.continuedBy.digest !== fresh.approvedPlan!.digest))
                    throw new Error('已经确认了另一份后续行程。');
                if (current.continuedBy) return undefined;
                return {letter:{...current,continuedBy:{letterId:fresh.id,digest:fresh.approvedPlan!.digest,approvedAt:Date.now()}}};
            });
        }
        const {cancelJourney,registerJourney} = await import('./cloudJourney');
        if (overlaps) await cancelJourney(parent);
        return registerJourney(fresh,actor,user,config);
    };
    return navigator.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-change/' + actor.id,run) : run();
}
