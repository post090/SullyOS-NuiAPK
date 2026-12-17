import { sha256 } from 'js-sha256';
import type { CharacterProfile, MemoryFragment, Message } from '../types';
import { scheduleCharacterSafetySnapshot } from './characterSafetySnapshots';
import { openDB } from './db';
import { buildSARMemoryBoundaryInstruction, formatMessageWithTime } from './messageFormat';
import { toLocalDateStr } from './taskScheduler';
import { isReplacedByForceArchive } from './memoryArchiveIndex';
import { SESSION_SPACE_ID } from './userSpaces';

export const MEMORY_SUMMARY_COMMITTED = 'sully:memory-summary-committed';

type Change =
    | { kind: 'month'; key: string; expected: string | undefined; summary: string }
    | { kind: 'replace'; expected: MemoryFragment[]; memory: MemoryFragment }
    | { kind: 'day'; prefix: string; memory: MemoryFragment }
    | { kind: 'import'; memories: MemoryFragment[] }
    | { kind: 'hide'; before: number };

export type MemorySummaryEvent = { charId: string; change: Change };

export function archivePrompt(template: string, dateStr: string, character: string, user: string, rawLog: string) {
    const boundary = buildSARMemoryBoundaryInstruction(rawLog);
    const body = template.replace(/\$\{(dateStr|char\.name|userProfile\.name|rawLog.*?)\}/g, (_, key) => {
        switch (key) {
            case 'dateStr': return dateStr;
            case 'char.name': return character;
            case 'userProfile.name': return user;
            default: return rawLog;
        }
    });
    return boundary ? boundary + '\n\n' + body : body;
}

// 相同日期可以有多份不同来源、范围或模板的总结。正文指纹用来识别后来手改过的结果。
export function dailySummary(
    character: CharacterProfile, mood: 'auto' | 'archive', date: string,
    messageIds: number[], rawLog: string, template: string, format?: (message: Message) => string,
) {
    const hash = sha256.create().update(JSON.stringify([character.id, date, messageIds, template])).update(rawLog).hex();
    const prefix = `mem-${mood}-${hash}-`;
    const previous = character.memories?.find(m => m.id.startsWith(prefix) && m.date === date && m.mood === mood && !m.palaceMemoryId);
    return {
        prefix, previous,
        async save(summary: string) {
            const memory = { id: prefix + sha256(summary), date, mood, summary };
            const saved = await commitMemorySummary(character.id, { kind: 'day', prefix, memory }, format && {
                ids: messageIds,
                matches: (_, rows) => rows.map(format).join('\n') === rawLog,
            });
            if (!saved) throw new Error(`${date} 的原文已变化，未保存该日总结`);
            return memory;
        },
    };
}

export function summaryDays(messages: Message[], range: { start: string; end: string }) {
    const days: Record<string, Message[]> = {};
    for (const message of messages) {
        const date = toLocalDateStr(new Date(message.timestamp));
        if (range.start && date < range.start || range.end && date > range.end) continue;
        (days[date] ??= []).push(message);
    }
    return days;
}

export function summaryInput(character: CharacterProfile, userName: string, date: string, messages: Message[], template: string) {
    const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const format = (m: Message) => formatMessageWithTime(m, character.name, userName, clock);
    const rawLog = messages.map(format).join('\n');
    return { rawLog, ...dailySummary(character, 'auto', date, messages.map(m => m.id), rawLog, template, format) };
}

export function editedDailySummary(memory: MemoryFragment) {
    return !memory.id.endsWith('-' + sha256(memory.summary));
}

export function forceArchiveTargets(character: CharacterProfile, date: string) {
    return (character.memories || []).filter(m => !m.palaceMemoryId && isReplacedByForceArchive(m, date));
}

function stillPresent(memories: MemoryFragment[], expected: MemoryFragment[]) {
    const byId = new Map(memories.map(m => [m.id, m]));
    return expected.every(m => {
        const current = byId.get(m.id);
        return current && current.date === m.date && current.summary === m.summary
            && current.mood === m.mood && current.palaceMemoryId === m.palaceMemoryId;
    });
}

// 同一份增量也用于 React。若状态已被用户再次修改，保留较新的版本。
export function mergeMemorySummary(character: CharacterProfile, change: Change): CharacterProfile {
    const memories = character.memories || [];
    switch (change.kind) {
        case 'month':
            if (character.refinedMemories?.[change.key] !== change.expected) return character;
            return { ...character, refinedMemories: { ...character.refinedMemories, [change.key]: change.summary } };
        case 'replace': {
            const targets = forceArchiveTargets(character, change.memory.date);
            if (targets.length !== change.expected.length || !stillPresent(targets, change.expected)) return character;
            const removed = new Set(targets);
            return { ...character, memories: [...memories.filter(m => !removed.has(m)), change.memory] };
        }
        case 'day':
            if (memories.some(m => m.id.startsWith(change.prefix))) return character;
            return { ...character, memories: [...memories, change.memory] };
        case 'import': {
            const ids = new Set(memories.map(m => m.id));
            if (change.memories.some(m => ids.has(m.id))) return character;
            return { ...character, memories: [...memories, ...change.memories] };
        }
        case 'hide':
            if ((character.hideBeforeMessageId || 0) >= change.before) return character;
            return { ...character, hideBeforeMessageId: change.before };
    }
}

type Commit = Exclude<Change, { kind: 'hide' }>
    | { kind: 'hide'; before: number; processed: MemoryFragment[]; total: number; editsConfirmed: boolean;
        sources: Message[]; format: (message: Message) => string };

export interface SummarySource {
    ids: number[];
    matches: (current: CharacterProfile, messages: Message[]) => boolean;
}

export async function commitMemorySummary(charId: string, command: Commit, source?: SummarySource) {
    const db = await openDB();
    const change: Change = command.kind === 'hide' ? { kind: 'hide', before: command.before } : command;
    const saved = await new Promise<CharacterProfile | undefined>((resolve, reject) => {
        const tx = db.transaction(command.kind === 'hide' || source ? ['characters', 'messages'] : 'characters', 'readwrite');
        const store = tx.objectStore('characters');
        const request = store.get(charId);
        let updated: CharacterProfile | undefined;
        let conflict = '角色已删除，本次未保存';
        request.onsuccess = () => {
            const current: CharacterProfile | undefined = request.result;
            if (!current) return;
            conflict = '记忆已变化，已保留最新内容';
            if (command.kind === 'hide') {
                conflict = '归档结果不完整或已变化，未隐藏聊天记录';
                if (new Set(command.processed.map(m => m.date)).size !== command.total
                    || (!command.editsConfirmed && command.processed.some(editedDailySummary))
                    || !stillPresent(current.memories || [], command.processed)) return;
                conflict = '';
            }
            const next = mergeMemorySummary(current, change);
            if (next === current) return;
            delete next.memoryPalaceInjection;
            delete next.roomPlatesInjection;
            delete next.memoryPalaceRecalled;
            const persist = () => {
                updated = next;
                store.put(next);
            };
            if (source && command.kind === 'day') {
                // 只读这次用过的原文。签收上一天时，下一天可能已经被编辑或撤回。
                const messages = tx.objectStore('messages');
                const reads = source.ids.map(id => messages.get(id));
                reads[reads.length - 1].onsuccess = () => {
                    const rows: Message[] = reads.map(req => req.result);
                    if (rows.some(m => !m || m.groupId || m.charId !== charId || toLocalDateStr(new Date(m.timestamp)) !== command.memory.date)
                        || !source.matches(current, rows)) {
                        conflict = '';
                        return;
                    }
                    persist();
                };
                return;
            }
            if (command.kind !== 'hide') return persist();

            // 只核对将隐藏的记录。游标按 ID 前进，期间收到的新消息不参与本次归档。
            conflict = '整理期间原文有变化，未隐藏聊天记录';
            const start = current.hideBeforeMessageId || 0;
            const expected = command.sources.filter(m => m.id >= start && m.id < command.before);
            let i = 0;
            const scan = tx.objectStore('messages').index('charId').openCursor(charId);
            scan.onsuccess = () => {
                const cursor = scan.result;
                if (!cursor || (cursor.primaryKey as number) >= command.before) {
                    if (i === expected.length) persist();
                    return;
                }
                if ((cursor.primaryKey as number) < start) return cursor.continuePrimaryKey(charId, start);
                const actual: Message = cursor.value;
                if (!actual.groupId) {
                    const snapshot = expected[i++];
                    if (!snapshot || snapshot.id !== actual.id || snapshot.timestamp !== actual.timestamp
                        || command.format(snapshot) !== command.format(actual)) return;
                }
                cursor.continue();
            };
        };
        tx.oncomplete = () => !updated && conflict ? reject(new Error(conflict)) : resolve(updated);
        tx.onabort = () => reject(tx.error || new Error('记忆写入已中止'));
    });
    if (!saved) return false;
    scheduleCharacterSafetySnapshot(SESSION_SPACE_ID, saved);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<MemorySummaryEvent>(MEMORY_SUMMARY_COMMITTED, {
        detail: { charId, change },
    }));
    return true;
}
