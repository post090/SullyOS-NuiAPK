import type { DiaryEntry, MemoryFragment } from '../types';

export const JOURNAL_ARCHIVED = 'sully:journal-archived';
export type JournalArchiveEvent = { charId: string; memory: MemoryFragment };

export function appendJournalMemory(memories: MemoryFragment[] = [], memory: MemoryFragment) {
    return memories.some(item => item.id === memory.id) ? memories : [...memories, memory];
}

export class JournalConflict extends Error {
    constructor() { super('日记已被修改或删除，请保留草稿后重新打开'); }
}

export function mergeJournalEntry(base: DiaryEntry | null, draft: DiaryEntry, latest: DiaryEntry | undefined, reply = false): DiaryEntry {
    if (!base && !latest) return draft;
    if (!base || !latest || base.id !== draft.id || base.charId !== latest.charId || base.date !== latest.date
        || base.timestamp !== latest.timestamp || draft.charId !== latest.charId || draft.date !== latest.date) throw new JournalConflict();

    const merge = <T,>(before: T, local: T, current: T): T => {
        const previous = JSON.stringify(before);
        const written = JSON.stringify(current);
        if (previous === written) return local;
        const edited = JSON.stringify(local);
        if (edited === previous || edited === written) return current;
        throw new JournalConflict();
    };
    if (reply && (base.userPage.text !== latest.userPage.text || JSON.stringify(base.charPage) !== JSON.stringify(latest.charPage))) {
        throw new JournalConflict();
    }
    const page = (before: DiaryEntry['userPage'], local: DiaryEntry['userPage'], current: DiaryEntry['userPage']) => ({
        ...current,
        text: merge(before.text, local.text, current.text),
        paperStyle: merge(before.paperStyle, local.paperStyle, current.paperStyle),
        stickers: merge(before.stickers, local.stickers, current.stickers),
    });
    return {
        ...latest,
        userPage: page(base.userPage, draft.userPage, latest.userPage),
        charPage: base.charPage && draft.charPage && latest.charPage
            ? page(base.charPage, draft.charPage, latest.charPage)
            : merge(base.charPage, draft.charPage, latest.charPage),
    };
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
