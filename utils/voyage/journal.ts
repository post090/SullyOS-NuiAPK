import type { CharacterProfile, CharHomeProfile, CharWalletProfile, WalletTransaction } from '../../types';
import { enqueueWalletOp } from '../walletOps';
import { releaseVoyageFunds, settleVoyageOffer } from './finance';
import { clearStaleMemoryMirror, DB, openDB } from '../db';
import { applyHomeLifeEvent } from '../homeOps';
import type { MemoryNode } from '../memoryPalace/types';
import { getLocalDateKey } from '../localDate';
import { nowInTimeZone } from '../timezone';
import { parseVoyageExperience, type VoyageExperience as Receipt } from './execution';
import { INVITATIONS_CHANGED, VOYAGE_INVITE_PREFIX, type TravelInvitation } from './letter';
import { trackVoyageResult } from './analytics';
import type { VoyageExperience, VoyageShareCard } from './journalTypes';
import type { VoyagePhoto } from './photos';
import { plannerHash } from './planner';

const requestValue = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
});

export async function readJournalLetter(letterId: string): Promise<TravelInvitation | undefined> {
    const db = await openDB();
    const row = await requestValue(db.transaction('assets').objectStore('assets').get(VOYAGE_INVITE_PREFIX + letterId));
    return row && JSON.parse(row.data);
}

type KeptPhoto = {photo:VoyagePhoto; photoRef:string};
async function selectedPhotos(receipt: Receipt, letter: TravelInvitation) {
    const photos = letter.approvedPlan?.content.itinerary?.stops[receipt.stopIndex]?.visuals?.photos ?? [];
    const indices = new Set(receipt.collectedPhotoIndexes);
    const sharedIndex = receipt.share?.photoIndex;
    if (sharedIndex !== undefined) indices.add(sharedIndex);
    const kept = new Map<number, KeptPhoto>();
    for (const index of indices) {
        const photo = photos[index];
        if (!photo) throw new Error('收到的照片未列在本站已批准的资料中。');
        kept.set(index, {photo, photoRef:'blobref:b_' + await plannerHash(photo.imageUrl)});
    }
    return { kept:[...kept.values()], shared: sharedIndex === undefined ? undefined : kept.get(sharedIndex) };
}

const downloads = new Map<string, Promise<void>>();
const photoLimit = 10 * 1024 * 1024;
async function storePhoto({photo, photoRef}: KeptPhoto) {
    const key = photoRef.slice('blobref:'.length);
    if (await DB.getBlobAsset(key)) return;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
        const res = await fetch(photo.imageUrl, {credentials:'omit', referrerPolicy:'no-referrer', signal:abort.signal});
        const type = res.headers.get('content-type')?.split(';')[0] || '';
        if (!res.ok || !/^image\/(png|jpeg|webp|avif|gif)$/i.test(type) || Number(res.headers.get('content-length')) > photoLimit || !res.body) return;
        const reader = res.body.getReader(), chunks: BlobPart[] = [];
        let total = 0;
        for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > photoLimit) { await reader.cancel(); return; }
            chunks.push(new Uint8Array(value).buffer);
        }
        if (total) await DB.putBlobAsset(key, new Blob(chunks, {type}));
    } finally { abort.abort(); clearTimeout(timer); }
}
export function cacheJourneyPhoto(photo: KeptPhoto) {
    let job = downloads.get(photo.photoRef);
    if (!job) {
        job = storePhoto(photo).catch(() => undefined).finally(() => downloads.delete(photo.photoRef));
        downloads.set(photo.photoRef, job);
    }
    return job;
}

export async function applyVoyageResult(raw: unknown): Promise<boolean> {
    const event = parseVoyageExperience(raw);
    if (!event) return false;
    const preview = await readJournalLetter(event.letterId);
    if (!preview || preview.charId !== event.charId || preview.journey?.jobId !== event.jobId || preview.journey.detached
        || preview.approvedPlan?.digest !== event.planDigest) return false;
    const { kept, shared } = await selectedPhotos(event, preview);
    return enqueueWalletOp(async () => {
    const db = await openDB();
    const tx = db.transaction(['assets','characters','messages','char_homes','char_wallets','wallet_transactions','memory_nodes'], 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('这页手帐暂时没有保存。'));
    });
    let changed = false;
    let messageId: number | undefined;
    let fragment: CharacterProfile['memories'][number] | undefined;
    try {
        const assets = tx.objectStore('assets'), chars = tx.objectStore('characters');
        const key = VOYAGE_INVITE_PREFIX + event.letterId;
        const [row, actor, home, wallet] = await Promise.all([
            requestValue(assets.get(key)), requestValue<CharacterProfile | undefined>(chars.get(event.charId)),
            requestValue<CharHomeProfile | undefined>(tx.objectStore('char_homes').get(event.charId)),
            requestValue<CharWalletProfile | undefined>(tx.objectStore('char_wallets').get(event.charId)),
        ]);
        const letter: TravelInvitation | undefined = row && JSON.parse(row.data);
        const journal = letter?.journey, plan = letter?.approvedPlan;
        if (!letter || !actor || !plan || !journal || journal.jobId !== event.jobId || journal.detached || letter.charId !== event.charId
            || plan.digest !== event.planDigest || !plan.content.itinerary || !plan.travelDates) { await done; return false; }
        if (journal.cancelledAt && event.timestamp > journal.cancelledAt || journal.experiences.some(item => item.id === event.experienceId)
            || event.action === 'return' && journal.completedAt) { await done; return true; }
        const stop = plan.content.itinerary.stops[event.stopIndex];
        if (event.action === 'return' ? event.stopIndex !== plan.content.itinerary.stops.length : !stop) { await done; return false; }
        const place = stop?.place ?? plan.content.destination;
        const localDate = getLocalDateKey(nowInTimeZone(plan.travelDates.timeZone, new Date(event.scheduledAt)));
        const purchase = event.purchase;
        if (purchase && !stop?.offers?.some(p => p.kind === purchase.kind && p.currency === purchase.currency
            && p.amount === purchase.amount && p.label === purchase.label)) throw new Error('本站消费没有可核对的定价。');
        const paid = purchase && settleVoyageOffer(letter,purchase,wallet,event.timestamp);
        delete journal.registrationPending;
        if (event.action === 'return') {
            if (journal.status !== 'cancelled') journal.status = 'completed';
            journal.completedAt = event.timestamp;
            if (event.reply) journal.returnReply = event.reply;
        } else {
            const entry: VoyageExperience = {id:event.experienceId, stopIndex:event.stopIndex, scheduledAt:event.scheduledAt, timestamp:event.timestamp,
                place, localDate, action:event.action, reply:event.reply, ...(kept.length && {photos:kept}),
                ...(event.share && {share:{kind:event.share.kind,caption:event.share.caption}}), ...(shared && shared),
                ...(event.extraMinutes && {delayMinutes:event.extraMinutes}), ...(event.changeRequest && {changeRequest:event.changeRequest}),
                ...(paid && {purchase:paid})};
            journal.experiences.push(entry);
            journal.experiences.sort((a,b) => a.stopIndex - b.stopIndex);
            if (journal.status === 'scheduled') journal.status = 'traveling';
        }
        if (purchase && paid) {
            const record: WalletTransaction = { id:'voyage/' + event.experienceId, charId:actor.id, timestamp:event.timestamp, dateStr:localDate,
                amount:paid.charged ? -paid.charged : 0, category:'voyage', note:purchase.label + '　' + purchase.currency + ' ' + purchase.amount
                    + (letter.proposal ? '（实付 ' + paid.charged + ' ' + letter.proposal.currency + '）' : '（旅行赠礼，实付 0）') };
            tx.objectStore('wallet_transactions').put(record);
            if (purchase.kind === 'souvenir' && home) {
                const result = applyHomeLifeEvent(home, {type:'buy',name:purchase.label,roomName:'旅行纪念品',kind:'durable'},
                    {source:'voyage', now:event.timestamp, eventId:record.id});
                if (result.changed) tx.objectStore('char_homes').put(result.profile);
            }
        }
        if (event.share) {
            const card: VoyageShareCard = {letterId:letter.id, experienceId:event.experienceId, kind:event.share.kind, place, localDate, ...shared};
            const messages = tx.objectStore('messages'), deliveryId = 'voyage/mail/' + event.experienceId;
            const exists = await requestValue(messages.index('charId_deliveryId').getKey([actor.id, deliveryId]));
            if (exists === undefined) {
                messageId = Number(await requestValue(messages.add({charId:actor.id, role:'assistant', type:'text', timestamp:event.timestamp,
                    content:event.share.caption, metadata:{ deliveryId, voyageShare:card }})));
                clearStaleMemoryMirror(tx, actor.id, messageId);
            }
        }
        if (event.reply && actor.memoryPalaceEnabled && actor.autoArchiveEnabled) {
            const id = 'voyage/' + event.experienceId;
            const content = localDate + '，' + place + '。' + ({ return:'返程时写道', skip:'决定跳过时写道',
                rest:'休息时写道', stay:'决定多停留时写道', visit:'在手帐中写道' }[event.action]) + '：「' + event.reply + '」';
            const node:MemoryNode = {id,charId:actor.id,content,room:'self_room',tags:['旅迹',place],importance:5,mood:'',
                embedded:false,createdAt:event.timestamp,lastAccessedAt:event.timestamp,accessCount:0,origin:'system'};
            const memories = tx.objectStore('memory_nodes');
            if (await requestValue(memories.getKey(id)) === undefined) memories.add(node);
            if (!actor.memories?.some(m => m.palaceMemoryId === id)) {
                fragment = {id:'mp_link_' + id,date:localDate,summary:content,mood:'palace',palaceMemoryId:id};
                chars.put({...actor, memories:[...(actor.memories || []), fragment]});
            }
        }
        if (letter.proposal && wallet) {
            // The return notice can arrive ahead of earlier receipts. Keep their money reserved.
            if (journal.completedAt && journal.experiences.length === plan.content.itinerary.stops.length) releaseVoyageFunds(wallet,journal.jobId);
            tx.objectStore('char_wallets').put(wallet);
        }
        assets.put({id:key,data:JSON.stringify(letter)});
        changed = true;
        await done;
    } catch (error) {
        try { tx.abort(); } catch { /* already settled */ }
        await done.catch(() => undefined);
        throw error;
    }
    if (changed && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED, {detail:{charId:event.charId,messageId}}));
        if (messageId !== undefined) window.dispatchEvent(new Event('sully-scheduled-message-saved'));
        if (fragment) window.dispatchEvent(new CustomEvent('memory-auto-archive-synced',{detail:{charId:event.charId,fragments:[fragment]}}));
        if (messageId !== undefined) trackVoyageResult('mail', true);
        if (event.action === 'return') trackVoyageResult('home', true);
    }
    for (const photo of kept) void cacheJourneyPhoto(photo);
    return true;
    });
}
