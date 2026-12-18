import type { BankTransaction, LifeRecord, Message } from '../types';
import { openDB } from './db';

export type LifePosting = { life: LifeRecord; entry?: BankTransaction };

export class LifeReviewError extends Error {}

export async function resolveLifeRecordCard(card: Message, action: 'confirmed' | 'rejected', expected?: LifeRecord): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(['messages', 'life_records', 'bank_transactions'], 'readwrite');
    const messages = tx.objectStore('messages');
    const records = tx.objectStore('life_records');
    const ledger = tx.objectStore('bank_transactions');
    return new Promise((resolve, reject) => {
        let issue: LifeReviewError | undefined;
        const fail = (reason: string) => { issue = new LifeReviewError(reason); tx.abort(); };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(issue ?? tx.error ?? new LifeReviewError('记录未更改，请重试'));
        const read = messages.get(card.id);
        read.onsuccess = () => {
            const current: Message | undefined = read.result;
            const meta = current?.metadata;
            if (current?.type !== 'life_card' || current.charId !== card.charId || !meta?.recordId
                || meta.recordId !== card.metadata?.recordId || meta.duplicate || (meta.reviewStatus ?? 'active') !== 'active') {
                return fail('卡片已变化，请重新核对');
            }
            const source = records.get(meta.recordId);
            source.onsuccess = () => {
                const original: LifeRecord | undefined = source.result;
                if (!original) return fail('本机没有原记录，请在代记的设备上核对');
                if (original.recordedBy !== current.charId || original.reviewStatus !== 'active'
                    || (expected && JSON.stringify(original) !== JSON.stringify(expected))
                    || original.module !== meta.module || (original.module !== 'expense' && original.kind !== meta.kind)) {
                    return fail('原记录已变化，请重新核对');
                }
                const commit = () => {
                    records.put(action === 'rejected' ? { ...original, reviewStatus: action, pendingFeedback: true }
                        : { ...original, reviewStatus: action });
                    messages.put({ ...current, metadata: { ...meta, reviewStatus: action, resolvedAt: Date.now() } });
                };
                if (original.module !== 'expense') return commit();
                if (!original.bankTxId) return fail('未找到对应流水，请核对账本');
                const linked = ledger.get(original.bankTxId);
                linked.onsuccess = () => {
                    const entry: BankTransaction | undefined = linked.result;
                    if (!entry && action === 'confirmed') return fail('本机没有对应流水，请核对账本');
                    if (entry && ((entry.type ?? 'expense') !== original.kind || entry.amount !== original.payload.amount
                        || entry.dateStr !== original.date)) return fail('流水已变化，请核对账本');
                    if (entry && action === 'rejected') ledger.delete(entry.id);
                    commit();
                };
            };
        };
    });
}

/** 停止回复只回滚本轮尚未展示且未经编辑的代记。平时清聊天不动账本。 */
export async function discardUnseenLifeCard(id: number, { life, entry }: LifePosting) {
    const db = await openDB();
    const tx = db.transaction(['messages', 'life_records', 'bank_transactions'], 'readwrite');
    const messages = tx.objectStore('messages');
    const records = tx.objectStore('life_records');
    const ledger = tx.objectStore('bank_transactions');
    const card = messages.get(id);
    const source = records.get(life.id);
    const linked = entry && ledger.get(entry.id);
    return new Promise<void>((resolve, reject) => {
        (linked || source).onsuccess = () => {
            const msg: Message | undefined = card.result;
            if (msg?.type !== 'life_card' || msg.charId !== life.recordedBy || msg.metadata?.recordId !== life.id
                || msg.metadata.reviewStatus !== 'active' || JSON.stringify(source.result) !== JSON.stringify(life)
                || JSON.stringify(linked?.result) !== JSON.stringify(entry)) return;
            messages.delete(id);
            records.delete(life.id);
            if (entry) ledger.delete(entry.id);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('未能撤回代记'));
    });
}
