import { expect, it, vi } from 'vitest';
import type { CharacterProfile, DiaryEntry, MemoryFragment } from '../types';
import { DB, openDB } from './db';
import { appendJournalMemory } from './journalEditor';
import { archiveJournal, commitJournalArchive } from './journalArchive';
import { extractMemoriesFromBuffer } from './memoryPalace/extraction';
import { getMemoryEmbeddings } from './memoryPalace/memoryEmbeddings';

vi.mock('./memoryPalace/extraction', () => ({ extractMemoriesFromBuffer: vi.fn() }));
vi.mock('./memoryPalace/memoryEmbeddings', () => ({ getMemoryEmbeddings: vi.fn() }));

const config = { baseUrl: 'https://invalid.test', apiKey: 'test', model: 'test', dimensions: 2 };

async function setup(id: string) {
    const diary: DiaryEntry = {
        id, charId: 'journal-' + id, date: '2026-12-11', timestamp: 1, isArchived: false,
        userPage: { text: '散步', paperStyle: 'grid', stickers: [] },
        charPage: { text: '晚霞', paperStyle: 'plain', stickers: [] },
    };
    const character = { id: diary.charId, name: '测试', memories: [] } as unknown as CharacterProfile;
    const db = await openDB();
    function saveCharacter(memories: MemoryFragment[]) {
        const tx = db.transaction('characters', 'readwrite');
        tx.objectStore('characters').put({ ...character, memories });
        return new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    }
    await saveCharacter([]);
    await DB.saveDiary(diary);
    const read = async () => ({
        diaries: await DB.getDiariesByCharId(diary.charId),
        memories: (await DB.getRawStoreData('characters')).find(c => c.id === character.id).memories,
    });
    const delayed = (during: () => Promise<unknown>) => archiveJournal(diary, character, '测试', config, async () => {
        await during();
        return '散步时看到了晚霞';
    });
    return { diary, character, saveCharacter, read, delayed };
}

it('生成期间保存了同时间戳的新稿，旧摘要不写入', async () => {
    const { diary, read, delayed } = await setup('edit');
    const draft = { ...diary, userPage: { ...diary.userPage, text: '爬山' } };
    await expect(delayed(() => DB.saveDiary(draft))).rejects.toThrow('未归档');
    expect(await read()).toEqual({ diaries: [draft], memories: [] });
});

it('生成期间删除日记，归档不能恢复日记或追加记忆', async () => {
    const { diary, read, delayed } = await setup('delete');
    await expect(delayed(() => DB.deleteDiary(diary))).rejects.toThrow('未归档');
    expect(await read()).toEqual({ diaries: [], memories: [] });
});

it('保留归档期间新增的记忆，并发提交和状态回填均幂等', async () => {
    const { diary, read, saveCharacter, delayed } = await setup('append');
    const other = { id: 'other', date: diary.date, summary: '另一条' };
    const first = delayed(() => saveCharacter([other]));
    const results = await Promise.allSettled([first, commitJournalArchive(diary, '摘要')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const { diaries, memories } = await read();
    expect(diaries).toEqual([{ ...diary, isArchived: true }]);
    expect(memories).toEqual([other, expect.objectContaining({ id: 'mem-diary-append' })]);
    expect(appendJournalMemory(memories, memories[1])).toBe(memories);
    expect(appendJournalMemory([other], memories[1])).toEqual(memories);
});

it('归档先提交，随后旧编辑页保存正文和同步卡片均保留归档', async () => {
    const { diary, read } = await setup('stale-save');
    await commitJournalArchive(diary, '摘要');
    const updated = { ...diary, userPage: { ...diary.userPage, text: '补记' } };
    expect((await DB.saveDiary(updated)).isArchived).toBe(true);
    const synced = await DB.saveDiary(updated, { type: 'diary_card', date: diary.date });
    expect(synced.isArchived).toBe(true);
    expect((await read()).diaries).toEqual([synced]);
});

it.each([true, false])('宫殿节点和向量与日记一起提交，提交前改回复=%s', async changed => {
    const { diary, character, read } = await setup('palace-' + changed);
    const node = {
        id: 'node-' + diary.id, charId: character.id, content: '一起散步', room: 'living_room' as const,
        tags: [], importance: 3, mood: 'happy', embedded: false, createdAt: 1, lastAccessedAt: 1, accessCount: 0,
    };
    vi.mocked(extractMemoriesFromBuffer).mockResolvedValueOnce({
        memories: [node], crossTimeLinks: [], eventBoxHints: [], unpinIds: [], corrections: [],
    });
    vi.mocked(getMemoryEmbeddings).mockImplementationOnce(async () => {
        if (changed) await DB.saveDiary({ ...diary, charPage: { ...diary.charPage!, text: '改写' } });
        return [new Float32Array([1, 0])];
    });
    const prose = vi.fn(async () => '散文');
    const result = archiveJournal(diary, { ...character, memoryPalaceEnabled: true, embeddingConfig: config }, '测试', config, prose);
    if (changed) await expect(result).rejects.toThrow('未归档');
    else await expect(result).resolves.toMatchObject({ memory: { mood: 'diary_palace', summary: '- 一起散步' } });
    expect(prose).not.toHaveBeenCalled();
    const { diaries, memories } = await read();
    expect(diaries[0].isArchived).toBe(!changed);
    expect(memories).toHaveLength(changed ? 0 : 1);
    for (const store of ['memory_nodes', 'memory_vectors']) {
        expect((await DB.getRawStoreData(store)).filter(row => row.charId === character.id)).toHaveLength(changed ? 0 : 1);
    }
});
