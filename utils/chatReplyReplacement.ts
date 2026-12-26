// 私聊「重新生成」期间等着被替换的旧回复。
// 旧回复一直留在库里，新回复完整落库后才删；在那之前界面不画它、模型上下文和云端快照也不带它
// （读上下文统一经 chatContextRange）。停止、失败时只要不再「等着被替换」，旧回复就原样回来。
// 这里是叶子模块：chatContextRange 要用它，不能反过来引用 amsgInstantChat。
import { DB } from './db';
import type { Message } from '../types';
import { sha256 } from 'js-sha256';

/** 即时对话待收记录的落盘位置和变动广播（读写在 amsgInstantChat）。云端那一轮要替换哪几条就记在这条记录上，跨得过刷新。 */
import { AMSG_INSTANT_CHAT_PENDING_EVENT, AMSG_INSTANT_CHAT_PENDING_LS_KEY, getInstantChatPending } from './instantChatPending';
export { AMSG_INSTANT_CHAT_PENDING_EVENT, AMSG_INSTANT_CHAT_PENDING_LS_KEY };

const held = new Map<string, number[]>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

/** 本页正在跑的那一轮：开始时登记。换下来以后不用撤，留着只是让还没重读的界面别把已删的画回来。 */
export const holdReplacedReplies = (charId: string, ids: number[]): void => { held.set(charId, ids); notify(); };
export const releaseReplacedReplies = (charId: string): void => { if (held.delete(charId)) notify(); };

export const parseReplacesMessageIds = (value: unknown): number[] =>
    Array.isArray(value) ? value.filter((id): id is number => typeof id === 'number') : [];

export function getReplacedReplyIds(charId?: string): number[] {
    if (!charId) return [];
    const local = held.get(charId);
    if (local) return local;
    return parseReplacesMessageIds(getInstantChatPending(charId)?.replacesMessageIds);
}

export function subscribeReplacedReplies(listener: () => void): () => void {
    listeners.add(listener);
    window.addEventListener(AMSG_INSTANT_CHAT_PENDING_EVENT, listener);
    window.addEventListener('storage', listener);
    return () => {
        listeners.delete(listener);
        window.removeEventListener(AMSG_INSTANT_CHAT_PENDING_EVENT, listener);
        window.removeEventListener('storage', listener);
    };
}

const version = (row: Message) => sha256(JSON.stringify([
    row.id, row.charId, row.timestamp, row.role, row.type, row.content, row.replyTo, row.metadata?.chatTurnId,
]));

export const replacementVersions = (rows: Message[]): Record<number, string> =>
    Object.fromEntries(rows.map(row => [row.id, version(row)]));

// 同一事务核对旧回复和新回复。重生成期间另一端若改过原文，保留整轮。
export async function deleteReplacedReplies(charId: string, ids: number[], versions: Record<number, string> | undefined, newId: number): Promise<boolean> {
    if (!versions) return false;
    try {
        await DB.deleteMessages(ids, undefined, row =>
            row.charId === charId && !row.groupId && row.role !== 'user' && versions[row.id] === version(row),
            { id: newId, charId });
        return true;
    } catch (error) {
        console.error('[Chat] 重新生成后旧回复没有换下来，新旧两份都保留', { error });
        return false;
    }
}
