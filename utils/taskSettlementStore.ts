import { sha256 } from 'js-sha256';
import type { BankFullState, BankTransaction, Message, TaskV2 } from '../types';
import type { TaskProposalMeta } from './chatParser';
import { clearStaleMemoryMirror, openDB, requestResult } from './db';
import { roundMoney } from './format';
import { toLocalDateStr } from './taskScheduler';

export function taskForProposal(message: Pick<Message, 'id' | 'timestamp' | 'charId' | 'metadata'>) {
    const proposal = message.metadata?.proposalId ?? message.timestamp + '/' + message.id;
    return 'task-proposal-' + sha256(JSON.stringify([message.charId, proposal]));
}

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
            const id = taskForProposal(card);
            if (task.id !== id) throw new Error('契约提议已变化，请重新打开');
            messages.put({
                ...card,
                metadata: { ...card.metadata, ...proposal.metadata, proposalId: card.metadata.proposalId, status: 'confirmed', taskId: id },
            });
        }
        const existing = await requestResult(tx.objectStore('tasks_v2').get(task.id));
        if (existing) {
            if (proposal) {
                const terms = (v: TaskV2) => [v.title, v.supervisorId, v.type, v.frequency, v.customDays,
                    v.deadline, v.rewardCoins, v.penaltyCoins, v.reminderEnabled, v.reminderTime];
                if (JSON.stringify(terms(existing)) !== JSON.stringify(terms(task))) {
                    throw new Error('这份提议已有不同设置，请在时光契约核对');
                }
            }
            return existing as TaskV2;
        }
        await saveTaskEvents(tx, task, [event], new Date());
        return task;
    });
}
