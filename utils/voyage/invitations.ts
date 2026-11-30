import { clearStaleMemoryMirror, openDB } from '../db';
import { invitationText, INVITATIONS_CHANGED, matchesTripDigest, VOYAGE_INVITE_PREFIX, type InvitationOccasion, type InvitationCompanion, type InvitationReply, type TravelInvitation, type TripDraft, type PendingCharacterReview } from './letter';
import type { Message } from '../../types';

const letterRange = () => IDBKeyRange.bound(VOYAGE_INVITE_PREFIX, VOYAGE_INVITE_PREFIX + '\uffff');
type Change = { letter: TravelInvitation; message?: Pick<Message, 'role' | 'content'> };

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
async function writeLetter(id: string, charId: string, change: (current?: TravelInvitation) => Change | undefined): Promise<TravelInvitation> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(['characters', 'assets', 'messages'], 'readwrite');
        const assets = tx.objectStore('assets');
        const key = VOYAGE_INVITE_PREFIX + id;
        let result: TravelInvitation;
        let failure: unknown;
        let messageId: number | undefined;
        let changed = false;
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
                changed = true;
                const reply = result.reply;
                assets.put({ id: key, data: JSON.stringify(result) });
                if (!next.message) return;
                const save = tx.objectStore('messages').add({
                    charId, type: 'text', ...next.message, timestamp: reply?.at ?? result.sentAt,
                    metadata: { voyageInvitationId: id, voyageOccasion: result.occasion, deliveryId: `voyage/${id}/${reply ? 'reply/' + reply.at : 'gift'}` }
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
            resolve(result);
        };
    });
}

export function sendInvitation(id: string, charId: string, occasion: InvitationOccasion, rawNote: string, companion: InvitationCompanion = 'recipient') {
    const note = rawNote.trim();
    if (!id || !charId || note.length > 600) throw new Error('请选择收件角色，留言限 600 字。');
    return writeLetter(id, charId, current => {
        if (current) {
            if (current.note !== note || current.occasion !== occasion || (current.companion ?? 'recipient') !== companion) throw new Error('这封邀请已送出，请重新写一封。');
            return undefined;
        }
        return { letter: { id, charId, occasion, note, companion, sentAt: Date.now() }, message: { role: 'user', content: invitationText(occasion, note, companion) } };
    });
}

export function saveInvitationReply(id: string, charId: string, reply: InvitationReply, reconsiderAt?: number) {
    return writeLetter(id, charId, current => {
        if (!current || current.reply && (current.reply.decision !== 'later' || current.reply.at !== reconsiderAt)) return undefined;
        const at = Math.max(Date.now(), (current.reply?.at ?? 0) + 1);
        return { letter: { ...current, reply: { ...reply, at } }, message: { role: 'assistant', content: reply.text } };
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

export async function saveApprovedPlan(id: string, charId: string, approved: TripDraft) {
    const verified = await matchesTripDigest(approved);
    return writeLetter(id, charId, current => {
        if (current?.reply?.decision !== 'accept') throw new Error('这封邀请尚未被接受。');
        const previous = current.approvedPlan;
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
