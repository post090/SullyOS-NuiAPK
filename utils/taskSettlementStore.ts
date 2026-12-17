import type { BankFullState, BankTransaction, Message, TaskV2 } from '../types';
import type { TaskProposalMeta } from './chatParser';
import { clearStaleMemoryMirror, openDB, requestResult } from './db';
import { roundMoney } from './format';
import { toLocalDateStr } from './taskScheduler';

export interface TaskProposal {
    messageId: number;
    charId: string;
    metadata: TaskProposalMeta;
}

export interface TaskEvent {
    id: string;
    amount: number;
    note: string;
    message?: Pick<Message, 'charId' | 'content' | 'metadata'>;
}

export async function readTask(id: string, tx?: IDBTransaction): Promise<TaskV2> {
    const source = tx ?? (await openDB()).transaction('tasks_v2');
    const task = await requestResult(source.objectStore('tasks_v2').get(id));
    if (!task) throw new Error('契约已删除');
    return task;
}

// 回调只等待本事务的 IndexedDB 请求。生成台词在打开事务之前完成。
export async function writeTask<T>(work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const db = await openDB();
    const tx = db.transaction(['tasks_v2', 'bank_transactions', 'bank_data', 'messages', 'assets'], 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('契约保存失败'));
    });
    let result: T;
    try {
        result = await work(tx);
    } catch (error) {
        try { tx.abort(); } catch { /* 请求失败已触发回滚 */ }
        await done.catch(() => {});
        throw error;
    }
    await done;
    return result;
}

export async function saveTaskEvents(tx: IDBTransaction, task: TaskV2, events: TaskEvent[], now: Date) {
    tx.objectStore('tasks_v2').put(task);
    const dateStr = toLocalDateStr(now);
    let spent = 0;
    for (const { id, amount, note, message } of events) {
        if (amount !== 0) {
            const row: BankTransaction = {
                id, type: amount > 0 ? 'income' : 'expense', amount: Math.abs(amount),
                category: 'general', note, timestamp: now.getTime(), dateStr,
            };
            tx.objectStore('bank_transactions').add(row);
            if (amount < 0) spent -= amount;
        }
        if (message) {
            const request = tx.objectStore('messages').add({
                ...message, role: 'system', type: 'text', timestamp: Date.now(),
                metadata: { ...message.metadata, deliveryId: id },
            });
            request.onsuccess = () => {
                const newId = request.result as number;
                clearStaleMemoryMirror(tx, message.charId, newId);
                tx.addEventListener('complete', () => {
                    try {
                        const key = 'mp_lastMsgId_' + message.charId;
                        if (Number(localStorage.getItem(key)) >= newId) localStorage.removeItem(key);
                    } catch { /* 与 DB.saveMessage 一致，设备可能禁止本地偏好。 */ }
                });
            };
        }
    }
    if (spent) {
        const bank = tx.objectStore('bank_data');
        const state: BankFullState | undefined = await requestResult(bank.get('main_state'));
        // 跨日由存钱罐开店时按真实流水重算，当天记账不能改写昨日缓存。
        if (state?.lastLoginDate === dateStr) bank.put({ ...state, id: 'main_state', todaySpent: roundMoney(state.todaySpent + spent) });
    }
}

export async function dismissTaskProposal(messageId: number, charId: string) {
    return writeTask(async tx => {
        const messages = tx.objectStore('messages');
        const card: Message | undefined = await requestResult(messages.get(messageId));
        if (card?.type !== 'task_proposal' || card.charId !== charId) throw new Error('契约提议已变化');
        if (card.metadata?.status !== 'pending') return false;
        messages.put({ ...card, metadata: { ...card.metadata, status: 'dismissed' } });
        return true;
    });
}

export async function createTaskOnce(task: TaskV2, event: TaskEvent, proposal?: TaskProposal) {
    return writeTask(async tx => {
        const messages = tx.objectStore('messages');
        if (proposal) {
            const card: Message | undefined = await requestResult(messages.get(proposal.messageId));
            if (!card || card.type !== 'task_proposal' || card.charId !== proposal.charId ||
                card.charId !== task.supervisorId || card.metadata?.supervisorId !== task.supervisorId || proposal.metadata.supervisorId !== task.supervisorId) {
                throw new Error('契约提议已变化');
            }
            if (card.metadata.status === 'confirmed') return readTask(card.metadata.taskId, tx);
            if (card.metadata.status !== 'pending') throw new Error('契约提议已失效');
            messages.put({
                ...card,
                metadata: { ...card.metadata, ...proposal.metadata, status: 'confirmed', taskId: task.id },
            });
        }
        const existing = await requestResult(tx.objectStore('tasks_v2').get(task.id));
        if (existing) return existing as TaskV2;
        await saveTaskEvents(tx, task, [event], new Date());
        return task;
    });
}
