import { expect, it, vi } from 'vitest';
import type { DiaryEntry } from '../types';
import { canLeaveJournal, isCurrentJournalEdit, journalPages, startJournalEdit } from './journalEditor';

const entry: DiaryEntry = {
    id: 'entry', charId: 'a', date: '2026-12-12', timestamp: 1, isArchived: false,
    userPage: { text: '草稿', paperStyle: 'grid', stickers: [] },
    charPage: { text: '回复', paperStyle: 'plain', stickers: [] },
};

it('快捷切换与返回共用确认，取消后保留当前轮次，保存或生成时不触发确认', async () => {
    const started = startJournalEdit(entry);
    let current = started;
    const discard = vi.fn(async () => false);
    const draft = { ...entry, userPage: { ...entry.userPage, text: '新输入' } };
    const dirty = journalPages(entry) !== journalPages(draft);
    if (await canLeaveJournal(false, dirty, discard)) current = startJournalEdit({ ...entry, charId: 'b' });
    expect(isCurrentJournalEdit(current, started, entry)).toBe(true);
    expect(await canLeaveJournal(true, dirty, discard)).toBe(false);
    expect(await canLeaveJournal(true, false, discard)).toBe(false);
    expect(await canLeaveJournal(false, false, discard)).toBe(true);
    expect(discard).toHaveBeenCalledTimes(1);
    expect(await canLeaveJournal(false, dirty, async () => true)).toBe(true);
});

it('对方页纸张改变也算未保存，归档标记不算编辑', () => {
    expect(journalPages({ ...entry, charPage: { ...entry.charPage!, paperStyle: 'dot' } })).not.toBe(journalPages(entry));
    expect(journalPages({ ...entry, isArchived: true })).toBe(journalPages(entry));
});

it('同角色换日期、切角色、离开或重开同一篇，迟到回复均不得回填', () => {
    const started = startJournalEdit(entry);
    expect(isCurrentJournalEdit(started, started, entry)).toBe(true);
    for (const target of [{ ...entry, date: '2026-12-13' }, { ...entry, charId: 'b' }, { ...entry, id: 'other' }]) {
        expect(isCurrentJournalEdit(started, started, target)).toBe(false);
        expect(isCurrentJournalEdit(startJournalEdit(target), started, entry)).toBe(false);
    }
    expect(isCurrentJournalEdit(null, started, entry)).toBe(false);
    expect(isCurrentJournalEdit(startJournalEdit(entry), started, entry)).toBe(false);
});
