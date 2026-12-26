import type { CharacterProfile, DiaryEntry, MemoryFragment } from '../types';
import { openDB } from './db';
import { appendJournalMemory, journalPages, JOURNAL_ARCHIVED, type JournalArchiveEvent } from './journalEditor';
import { bm25Index } from './memoryPalace/bm25Index';
import { ensureFloat32, withAddedAt } from './memoryPalace/db';
import { notifyMemoryNodesChanged } from './memoryPalace/nodeChanges';
import { ingestDiaryToPalace, type DiaryIngestResult, type LightLLMConfig } from './memoryPalace/pipeline';
import type { MemoryNode, MemoryVector } from './memoryPalace/types';

type VectorEntry = { node: MemoryNode; vector: MemoryVector };

export async function commitJournalArchive(diary: DiaryEntry, summary: string, vectors?: VectorEntry[]) {
    const memory: MemoryFragment = {
        id: `mem-diary-${diary.id}`, date: diary.date, summary, mood: vectors ? 'diary_palace' : 'diary',
    };
    const db = await openDB();
    const stores = ['diaries', 'characters'];
    if (vectors?.length) stores.push('memory_nodes', 'memory_vectors');
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite');
        const diaries = tx.objectStore('diaries');
        const characters = tx.objectStore('characters');
        const request = diaries.get(diary.id);
        let matched = false;
        request.onsuccess = () => {
            const latest: DiaryEntry | undefined = request.result;
            // timestamp 是创建时间，编辑正文、纸张和贴纸都不会刷新它。
            if (!latest || latest.isArchived || latest.autoSync || latest.charId !== diary.charId
                || latest.date !== diary.date || latest.timestamp !== diary.timestamp
                || latest.chatCardMessageId !== diary.chatCardMessageId || journalPages(latest) !== journalPages(diary)) return;
            const owner = characters.get(diary.charId);
            owner.onsuccess = () => {
                const character: CharacterProfile | undefined = owner.result;
                if (!character) return;
                matched = true;
                diaries.put({ ...latest, isArchived: true });
                characters.put({ ...character, memories: appendJournalMemory(character.memories, memory) });
                for (const { node, vector } of vectors ?? []) {
                    const data = ensureFloat32(vector.vector);
                    tx.objectStore('memory_nodes').add(withAddedAt(node));
                    tx.objectStore('memory_vectors').add({ ...vector, vector: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
                }
            };
        };
        tx.oncomplete = () => matched ? resolve() : reject(new Error('日记或角色已变化，本次未归档'));
        tx.onabort = () => reject(tx.error || new Error('归档写入已中止'));
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<JournalArchiveEvent>(JOURNAL_ARCHIVED, {
        detail: { charId: diary.charId, memory },
    }));
    if (vectors?.length) {
        bm25Index.onNodesSaved(vectors.map(item => item.node));
        notifyMemoryNodesChanged(diary.charId);
    }
    return memory;
}

export async function archiveJournal(
    diary: DiaryEntry, character: CharacterProfile, userName: string,
    llm: LightLLMConfig, generateProse: () => Promise<string>,
    run?: { signal: AbortSignal; commit: () => void },
) {
    let palace: DiaryIngestResult | null = null;
    let committing = false;
    let memory: MemoryFragment | undefined;
    try {
        palace = await ingestDiaryToPalace(character, diary.date, diary.userPage.text,
            diary.charPage?.text || '', run ? { ...llm, signal: run.signal } : llm, userName, async (nodes, entries) => {
                run?.commit();
                committing = true;
                const summary = nodes.map(node => '- ' + node.content.replace(/\n/g, ' ').trim()).join('\n');
                memory = await commitJournalArchive(diary, summary, entries);
            });
    } catch (error) {
        // 旧日记提取失败沿用散文总结。进入写事务后禁止再次生成。
        if (committing || run?.signal.aborted) throw error;
    }
    if (!memory) {
        const summary = await generateProse();
        run?.commit();
        memory = await commitJournalArchive(diary, summary);
    }
    return { memory, palace };
}
