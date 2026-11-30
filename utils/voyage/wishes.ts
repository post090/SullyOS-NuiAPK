import {ActiveMsgClient} from '../activeMsgClient';
import {voyageRunNamespace} from './execution';
import {writeLetter} from './invitations';
import type {TravelInvitation} from './letter';
import type {VoyageExperience} from './journalTypes';
import {remainingVoyageBudget} from './finance';
import {DB} from '../db';
import {readJournalLetter} from './journal';
import {plannerHash,plannerRequestId,postTravelWish,readConnection,readPlan,requestWishPass} from './planner';

export async function setTravelWishes(letter:TravelInvitation, enabled:boolean) {
    if (letter.journey?.detached || !letter.approvedPlan || letter.amendmentOrigin) throw new Error('请先查看已定稿的原行程。');
    const c = readConnection();
    if (enabled && !c) throw new Error('请先到旅行策划连接 Dot。');
    const desk = enabled && c ? await requestWishPass(c,letter) : undefined;
    if (letter.journey) await ActiveMsgClient.writeClientStateValue(voyageRunNamespace(letter.charId,letter.journey.jobId),
        'wish_desk',desk ? JSON.stringify(desk) : 'off');
    return writeLetter(letter.id,letter.charId,saved => {
        if (!saved || saved.approvedPlan?.digest !== letter.approvedPlan?.digest || saved.journey?.jobId !== letter.journey?.jobId)
            throw new Error('出发安排刚刚更新，请再试一次。');
        return {letter:{...saved,sendTravelWishes:enabled}};
    });
}

export async function openTravelWish(parent:TravelInvitation, entry:VoyageExperience) {
    const latest = await readJournalLetter(parent.id);
    if (!latest || latest.charId !== parent.charId || latest.approvedPlan?.digest !== parent.approvedPlan?.digest)
        throw new Error('原来的旅行记录有变，请重新打开手帐。');
    parent = latest;
    const saved = parent.journey?.experiences.find(e=>e.id===entry.id && e.stopIndex===entry.stopIndex);
    if (!saved?.changeRequest || !parent.approvedPlan || parent.journey?.detached || parent.amendmentOrigin) throw new Error('没有可以寄出的策划心愿。');
    const c = readConnection();
    if (!c) throw new Error('请先到旅行策划连接 Dot。');
    const origin = {id:parent.id,stopIndex:entry.stopIndex,digest:parent.approvedPlan.digest};
    const id = await plannerHash(JSON.stringify(['voyage-wish',parent.charId,origin]));
    const expected = await plannerRequestId({id,charId:parent.charId,amendmentOrigin:origin});
    const proposal = parent.proposal && remainingVoyageBudget(parent,await DB.getWalletProfile(parent.charId),true);
    const existing = await readPlan(c,expected,AbortSignal.timeout(20000));
    if (!existing && await postTravelWish(c,parent,entry.stopIndex,saved.changeRequest,proposal) !== expected) throw new Error('收到的策划回执与这页手帐不符。');
    const serviceHash = await plannerHash(c.origin);
    return writeLetter(id,parent.charId,current => {
        if (current) {
            if (current.proposal?.currency !== proposal?.currency) throw new Error('补查申请的付款方式与原行程不符。');
            if (proposal && current.proposal && !current.journey && proposal.budget < current.proposal.budget)
                return {letter:{...current,proposal}};
            return;
        }
        return {letter:{
            id,charId:parent.charId,occasion:parent.occasion,companion:parent.companion,amendmentOrigin:origin,
            note:saved.changeRequest!,sentAt:saved.timestamp,reply:{decision:'accept',at:saved.timestamp,text:saved.changeRequest!},planningServiceHash:serviceHash,
            ...(proposal && {proposal}),
        }};
    });
}
