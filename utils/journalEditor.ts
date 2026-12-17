import type { DiaryEntry, MemoryFragment } from '../types';

export const JOURNAL_ARCHIVED = 'sully:journal-archived';
export type JournalArchiveEvent = { charId: string; memory: MemoryFragment };

export function appendJournalMemory(memories: MemoryFragment[] = [], memory: MemoryFragment) {
    return memories.some(item => item.id === memory.id) ? memories : [...memories, memory];
}

export function journalPages(entry: DiaryEntry) {
    return JSON.stringify([entry.userPage, entry.charPage]);
}

export function startJournalEdit({ id, charId, date }: DiaryEntry) {
    return { id, charId, date };
}

export type JournalEdit = ReturnType<typeof startJournalEdit>;

export function isCurrentJournalEdit(current: JournalEdit | null, started: JournalEdit | null, entry: DiaryEntry) {
    return current !== null && current === started && current.charId === entry.charId
        && current.id === entry.id && current.date === entry.date;
}

export async function canLeaveJournal(busy: boolean, dirty: boolean, confirmDiscard: () => Promise<boolean>) {
    return !busy && (!dirty || await confirmDiscard());
}
