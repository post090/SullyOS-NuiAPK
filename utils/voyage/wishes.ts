import {ActiveMsgClient} from '../activeMsgClient';
import {voyageRunNamespace} from './execution';
import {writeLetter} from './invitations';
import type {TravelInvitation} from './letter';
import {BEFORE_DEPARTURE,stationWish,type VoyageExperience} from './journalTypes';
import {remainingVoyageBudget} from './finance';
import {DB} from '../db';
import {readJournalLetter} from './journal';
import {plannerHash,plannerRequestId,postTravelWish,readConnection,readPlan,requestWishPass} from './planner';

export async function setTravelWishes(letter:TravelInvitation, enabled:boolean) {
    if (letter.journey?.detached || !letter.approvedPlan) throw new Error('请先查看已定稿的原行程。');
    const c = readConnection();
    if (enabled && !c) throw new Error('请先到旅行策划连接 Dot。');
    if (enabled && letter.journey && !await ActiveMsgClient.supportsVoyageExecution({characterRevisions:true}))
        throw new Error('请先到主动消息 2.0 更新 Worker，再开启途中策划。');
    const desk = enabled && c ? await requestWishPass(c,letter) : undefined;
    if (letter.journey) await ActiveMsgClient.writeClientStateValue(voyageRunNamespace(letter.charId,letter.journey.jobId),
        'wish_desk',desk ? JSON.stringify(desk) : 'off');
    return writeLetter(letter.id,letter.charId,saved => {
        if (!saved || saved.approvedPlan?.digest !== letter.approvedPlan?.digest || saved.journey?.jobId !== letter.journey?.jobId)
            throw new Error('出发安排刚刚更新，请再试一次。');
        return {letter:{...saved,sendTravelWishes:enabled}};
    });
}

export async function openTravelWish(parent:TravelInvitation, entry:VoyageExperience | typeof BEFORE_DEPARTURE) {
    const latest = await readJournalLetter(parent.id);
    if (!latest || latest.charId !== parent.charId || latest.approvedPlan?.digest !== parent.approvedPlan?.digest)
        throw new Error('原来的旅行记录有变，请重新打开手帐。');
    if (parent.sendTravelWishes && !latest.sendTravelWishes) throw new Error('自动寄送已关闭，心愿留在手帐里。');
    parent = latest;
    const index=entry===BEFORE_DEPARTURE ? BEFORE_DEPARTURE : entry.stopIndex;
    const journal=parent.journey;
    const saved=entry===BEFORE_DEPARTURE ? undefined : journal?.experiences.find(e=>e.id===entry.id && e.stopIndex===index);
    const wish=journal && stationWish(journal,index);
    const laterNote=journal?.scheduleWishes?.[index];
    const wishAt=laterNote?.at ?? saved?.timestamp;
    if (!wish || !wishAt || !parent.approvedPlan || journal?.detached || (!saved && entry!==BEFORE_DEPARTURE))
        throw new Error('没有可以寄出的策划心愿。');
    const c = readConnection();
    if (!c) throw new Error('请先到旅行策划连接 Dot。');
    const origin = {id:parent.id,stopIndex:index,digest:parent.approvedPlan.digest,
        ...(parent.amendmentOrigin && {parentRequestId:await plannerRequestId(parent)})};
    const id = await plannerHash(JSON.stringify(['voyage-wish',parent.charId,{id:origin.id,stopIndex:origin.stopIndex,digest:origin.digest}]));
    const expected = await plannerRequestId({id,charId:parent.charId,amendmentOrigin:origin});
    const proposal = parent.proposal && remainingVoyageBudget(parent,await DB.getWalletProfile(parent.charId),true);
    const existing = await readPlan(c,expected,AbortSignal.timeout(20000));
    const checkSource = async () => {
        const current = await readJournalLetter(parent.id);
        return current && current.charId === parent.charId && current.approvedPlan?.digest === origin.digest &&
            current.journey && current.journey.jobId === journal.jobId && !current.journey.detached &&
            !current.journey.cancellationRequested && current.journey.status !== 'cancelled' &&
            !current.continuedBy && (!parent.sendTravelWishes || current.sendTravelWishes) &&
            stationWish(current.journey,index) === wish;
    };
    if (!await checkSource()) throw new Error('寄送设置或旅程已变化，心愿未寄出。');
    // A second device may already have proposed a different change at this stop. Compare on the server.
    if ((!existing || laterNote) && await postTravelWish(c,parent,index,wish,proposal) !== expected) throw new Error('收到的策划回执与这页手帐不符。');
    const journeyReviewsAmendment = !!parent.sendTravelWishes && !!parent.journey &&
        await ActiveMsgClient.supportsVoyageExecution({characterRevisions:true}) && !!await checkSource();
    if (journeyReviewsAmendment && parent.journey) {
        if (laterNote) await ActiveMsgClient.writeClientStateValue(voyageRunNamespace(parent.charId,parent.journey.jobId),'wish-note:'+index,JSON.stringify(laterNote));
        await ActiveMsgClient.queueVoyageReview(parent.charId,parent.journey.jobId,index);
    }
    const serviceHash = await plannerHash(c.origin);
    return writeLetter(id,parent.charId,current => {
        if (current) {
            if (current.proposal?.currency !== proposal?.currency) throw new Error('补查申请的付款方式与原行程不符。');
            if (proposal && current.proposal && !current.journey && proposal.budget < current.proposal.budget)
                return {letter:{...current,proposal}};
            if (journeyReviewsAmendment && !current.journeyReviewsAmendment) return {letter:{...current,journeyReviewsAmendment}};
            return;
        }
        return {letter:{
            id,charId:parent.charId,occasion:parent.occasion,companion:parent.companion,amendmentOrigin:origin,
            note:wish,sentAt:wishAt,reply:{decision:'accept',at:wishAt,text:wish},planningServiceHash:serviceHash,journeyReviewsAmendment,
            ...(proposal && {proposal}),
        }};
    });
}

export async function requestVoyageScheduleWish(parent:TravelInvitation, text:string, at:number) {
    const wish=text.trim();
    if (!wish || wish.length>600) throw new Error('请用六百字以内写明想改的行程。');
    const updated=await writeLetter(parent.id,parent.charId,saved=>{
        const journal=saved?.journey;
        if (!saved || !journal || journal.detached || saved.continuedBy || journal.jobId!==parent.journey?.jobId ||
            saved.approvedPlan?.digest!==parent.approvedPlan?.digest || !['scheduled','traveling'].includes(journal.status))
            throw new Error('旅程已变更，请回手帐查看当前安排。');
        const anchor=journal.experiences.filter(entry=>entry.reply && entry.timestamp<=at).sort((a,b)=>b.timestamp-a.timestamp)[0];
        if (!anchor && (journal.status!=='scheduled' || journal.registeredAt>at)) throw new Error('请先收取第一站的回信，再寄出这封心愿。');
        const index=anchor?.stopIndex ?? BEFORE_DEPARTURE;
        const existing=stationWish(journal,index);
        if (existing===wish) return;
        if (existing) throw new Error('这一站已有一封心愿，先等策划回信，或在下一站再提。');
        return {letter:{...saved,journey:{...journal,scheduleWishes:{...journal.scheduleWishes,[index]:{text:wish,at}}}}};
    });
    if (!updated.sendTravelWishes) return '心愿已放进旅途手帐，点「寄给 Dot」即可寄出。原行程照常。';
    const entry=updated.journey?.experiences.filter(e=>e.reply && e.timestamp<=at).sort((a,b)=>b.timestamp-a.timestamp)[0];
    const letter=await openTravelWish(updated,entry ?? BEFORE_DEPARTURE);
    return letter.journeyReviewsAmendment ? '心愿已寄给 Dot，旅行者确认新稿前仍按原计划。'
        : '心愿已寄给 Dot。下次打开旅迹时，可让旅行者读回信。原行程照常。';
}
