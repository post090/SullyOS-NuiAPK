import {recordLetterEvents} from './events';
import { clearStaleMemoryMirror, openDB } from '../db';
import { invitationText, INVITATIONS_CHANGED, PLANNER_INBOX_CHANGED, matchesTripDigest, VOYAGE_INVITE_PREFIX, type InvitationOccasion, type InvitationCompanion, type InvitationReply, type TravelInvitation, type TripDraft, type PendingCharacterReview } from './letter';
import type { Message } from '../../types';

const letterRange = () => IDBKeyRange.bound(VOYAGE_INVITE_PREFIX, VOYAGE_INVITE_PREFIX + '\uffff');
type Change = {
    letter: TravelInvitation;
    snapshot?: { id: string; data: string };
    message?: Pick<Message, 'role' | 'content'> & { metadata?: Record<string, unknown>; timestamp?: number };
};

export async function listInvitations(): Promise<TravelInvitation[]> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const request = db.transaction('assets').objectStore('assets').getAll(letterRange());
        request.onsuccess = () => {
            try {
                const letters: TravelInvitation[] = request.result.map(row => JSON.parse(row.data));
                resolve(letters.sort((a, b) => b.sentAt - a.sentAt));
            } catch { reject(new Error('邀请记录读取失败')); }
        };
        request.onerror = () => reject(request.error);
    });
}

/** A letter and its corresponding chat message commit together, including after a retry or a second tab. */
export async function writeLetter(id: string, charId: string, change: (current?: TravelInvitation) => Change | undefined): Promise<TravelInvitation> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(['characters', 'assets', 'messages'], 'readwrite');
        const assets = tx.objectStore('assets');
        const key = VOYAGE_INVITE_PREFIX + id;
        let result: TravelInvitation;
        let failure: unknown;
        let messageId: number | undefined;
        let changed = false;
        let inboxChanged = false;
        const character = tx.objectStore('characters').getKey(charId);
        const get = assets.get(key);
        get.onsuccess = () => {
            try {
                if (!character.result) throw new Error('收件角色已不存在。');
                const current: TravelInvitation | undefined = get.result && JSON.parse(get.result.data);
                if (current && current.charId !== charId) throw new Error('邀请与收件角色不匹配。');
                const next = change(current);
                if (!next && current) { result = current; return; }
                if (!next) throw new Error('邀请已不存在。');
                result = next.letter;
                inboxChanged = result.planningServiceHash !== current?.planningServiceHash || result.planningPaused !== current?.planningPaused
                    || !!result.planningServiceHash && (!!result.approvedPlan !== !!current?.approvedPlan
                        || !!result.amendmentTransfer && !result.amendmentTransfer.delivered && JSON.stringify(result.amendmentTransfer)!==JSON.stringify(current?.amendmentTransfer)
                        || !!result.planningPaused && !!result.pendingCharacterReview !== !!current?.pendingCharacterReview);
                changed = true;
                const reply = result.reply;
                assets.put({ id: key, data: JSON.stringify(result) });
                if (next.snapshot) assets.put(next.snapshot);
                recordLetterEvents(tx,current,result);
                if (!next.message) return;
                const save = tx.objectStore('messages').add({
                    charId, type: 'text', ...next.message, timestamp: next.message.timestamp ?? reply?.at ?? result.sentAt,
                    metadata: next.message.metadata ?? { voyageInvitationId: id, voyageOccasion: result.occasion, ...(result.proposal && { voyageFunding:'self' }),
                        ...(reply && !result.proposal && {voyageInvitationDecision:reply.decision}), deliveryId: `voyage/${id}/${reply ? 'reply/' + reply.at : 'gift'}` }
                });
                save.onsuccess = () => {
                    messageId = Number(save.result);
                    clearStaleMemoryMirror(tx, charId, messageId);
                };
            } catch (error) { failure = error; tx.abort(); }
        };
        tx.onabort = tx.onerror = () => reject(failure || tx.error || new Error('邀请未能保存。'));
        tx.oncomplete = () => {
            if (messageId !== undefined) {
                try {
                    const watermark = 'mp_lastMsgId_' + charId;
                    if (Number(localStorage.getItem(watermark)) >= messageId) localStorage.removeItem(watermark);
                } catch { /* IndexedDB has already committed. */ }
            }
            if (changed && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED, { detail: { charId, messageId } }));
            if (inboxChanged && typeof window !== 'undefined') window.dispatchEvent(new Event(PLANNER_INBOX_CHANGED));
            resolve(result);
        };
    });
}

export function sendInvitation(id: string, charId: string, occasion: InvitationOccasion, rawNote: string, companion: InvitationCompanion = 'recipient', journeyConsent = false, journeyUseVision = false, sendTravelWishes = false) {
    const note = rawNote.trim();
    if (!id || !charId || note.length > 600) throw new Error('请选择收件角色，留言限 600 字。');
    return writeLetter(id, charId, current => {
        if (current) {
            if (current.note !== note || current.occasion !== occasion || (current.companion ?? 'recipient') !== companion) throw new Error('这封邀请已送出，请重新写一封。');
            return undefined;
        }
        return { letter: { id, charId, occasion, note, companion, ...(sendTravelWishes && {sendTravelWishes}), sentAt: Date.now(), ...(journeyConsent && { journeyConsent: true }), ...(journeyUseVision && { journeyUseVision:true }) }, message: { role: 'user', content: invitationText(occasion, note, companion) } };
    });
}

export function saveInvitationReply(id: string, charId: string, reply: InvitationReply, reconsiderAt?: number) {
    return writeLetter(id, charId, current => {
        if (!current || current.reply && (current.reply.decision !== 'later' || current.reply.at !== reconsiderAt)) return undefined;
        const at = Math.max(Date.now(), (current.reply?.at ?? 0) + 1);
        return { letter: { ...current, reply: { ...reply, at } }, message: { role: 'assistant', content: reply.text } };
    });
}

export async function proposeSelfFundedTravel(charId:string, budget:number, idea:string, source:string, at:number) {
    const { DB } = await import('../db');
    const { plannerHash } = await import('./planner');
    const wallet = await DB.getWalletProfile(charId);
    if (!wallet) throw new Error('角色需要先建立钱包档案才能申请自费旅行。');
    const currency = wallet.currency ?? 'CNY';
    if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(budget) || budget <= 0 || budget > Number.MAX_SAFE_INTEGER
        || !idea.trim() || idea.trim().length > 600) throw new Error('请核对旅行想法和预算。');
    const id = 'proposal-' + await plannerHash(JSON.stringify([charId,source,idea.trim(),budget,currency]));
    return writeLetter(id,charId,current => current ? undefined : {
        letter:{ id,charId,occasion:'gift',note:idea.trim(), sentAt:at, proposal:{budget,currency},
            reply:{decision:'accept',text:idea.trim(),at} },
        message:{ role:'assistant',content:idea.trim() },
    });
}

export function rememberCharacterReview(id: string, charId: string, pending: PendingCharacterReview) {
    return writeLetter(id, charId, current => {
        if (current?.reply?.decision !== 'accept') throw new Error('这封邀请尚未被接受。');
        const previous = current.pendingCharacterReview;
        if (previous?.requestId === pending.requestId && previous.serviceHash === pending.serviceHash) {
            if (previous.version > pending.version || (previous.version === pending.version && previous.digest !== pending.digest)) {
                throw new Error('这份行程已更新，请重新查看。');
            }
            if (previous.version === pending.version) return undefined;
        }
        if (current.approvedPlan && current.approvedPlan.version >= pending.version) throw new Error('这份行程已定稿。');
        return { letter: { ...current, pendingCharacterReview: pending } };
    });
}

export function clearCharacterReview(id: string, charId: string, pending: PendingCharacterReview) {
    return writeLetter(id, charId, current => {
        const previous = current?.pendingCharacterReview;
        if (!current || !previous || previous.requestId !== pending.requestId || previous.serviceHash !== pending.serviceHash
            || previous.version !== pending.version || previous.digest !== pending.digest || previous.decision !== pending.decision
            || previous.feedback !== pending.feedback || previous.previousFeedback !== pending.previousFeedback
            || previous.startDate !== pending.startDate || previous.endDate !== pending.endDate) return undefined;
        const letter = { ...current };
        delete letter.pendingCharacterReview;
        return { letter };
    });
}

export function updateVoyageStopAdjustment(id: string, charId: string, jobId: string, stopIndex: number, adjustment: { scheduledAt: number } | { skip: true }) {
    return writeLetter(id, charId, current => {
        const journey = current?.journey;
        if (!current || !journey || journey.jobId !== jobId || journey.detached || !['scheduled','traveling'].includes(journey.status)
            || journey.experiences.some(item => item.stopIndex === stopIndex)) throw new Error('最新的旅程已有变化，请刷新。');
        const previous=journey.adjustments?.[stopIndex];
        if (previous?.skip || ('scheduledAt' in adjustment && previous?.scheduledAt!==undefined && adjustment.scheduledAt<=previous.scheduledAt)) return;
        return { letter: { ...current, journey: { ...journey, adjustments: { ...journey.adjustments, [stopIndex]: adjustment } } } };
    });
}

export async function saveApprovedPlan(id: string, charId: string, approved: TripDraft) {
    const verified = await matchesTripDigest(approved);
    return writeLetter(id, charId, current => {
        if (current?.reply?.decision !== 'accept') throw new Error('这封邀请尚未被接受。');
        const previous = current.approvedPlan;
        const transfer=current.amendmentTransfer;
        if (transfer && transfer.kind!=='applied' && approved.version<=transfer.version) return;
        if (current.journey && previous && previous.digest !== approved.digest)
            throw new Error('这段旅程已登记。请通过途中变更调整剩余行程。');
        if (previous && approved.version < previous.version) return undefined;
        if (previous && approved.version === previous.version) {
            if (previous.digest !== approved.digest) throw new Error('行程版本不一致，请核对连接的服务。');
            const dates = previous.travelDates;
            if (dates && approved.travelDates && (dates.startDate !== approved.travelDates.startDate || dates.endDate !== approved.travelDates.endDate
                || dates.timeZone !== approved.travelDates.timeZone)) throw new Error('同一版行程的已确认日期不一致。');
            const sameContent = JSON.stringify(previous.content) === JSON.stringify(approved.content);
            if (!sameContent && !verified) throw new Error('收到的行程内容与已批准的摘要不一致，请刷新后再试。');
            const travelDates = dates ?? approved.travelDates;
            const characterFeedback = previous.characterFeedback ?? approved.characterFeedback;
            if (sameContent && travelDates === dates && characterFeedback === previous.characterFeedback) return undefined;
            approved = { ...approved, ...(travelDates && { travelDates }), ...(characterFeedback && { characterFeedback }) };
        }
        return { letter: { ...current, approvedPlan: approved } };
    });
}
