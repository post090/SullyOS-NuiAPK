import type { Message, StoryTheaterEntry } from '../types';
import type { RemoteVectorConfig } from './memoryPalace/types';
import { DB, openDB } from './db';
import { isStoryTheaterFloor, readStoryMirrors, storyTheaterMemoryRecipientIds, storyTheaterThreadId } from './storyTheater';
import { deleteStoryVectorMemory, listStoryVectorMemories } from './storyTheaterVectorMemory';

export interface DeleteStoryTheaterResult {
    deletedMessageCount: number;
    deletedVectorCount: number;
    remoteVectorDeleteFailures: number;
}

async function deleteChecked(rows: Map<number, Message>) {
    await DB.deleteMessages([...rows.keys()], undefined, row => {
        const seen = rows.get(row.id)!;
        return !row.groupId && row.charId === seen.charId && row.role === seen.role
            && row.timestamp === seen.timestamp && row.content === seen.content
            && row.metadata?.source === seen.metadata?.source && row.metadata?.theaterId === seen.metadata?.theaterId
            && row.metadata?.theaterCentralId === seen.metadata?.theaterCentralId
            && JSON.stringify(row.metadata?.theaterMirrorIds) === JSON.stringify(seen.metadata?.theaterMirrorIds);
    });
}

export async function deleteStoryFloors(threadId: string, floors: Message[]): Promise<void> {
    const db = await openDB();
    const rows = new Map<number, Message>();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('messages', 'readonly');
        const store = tx.objectStore('messages');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error('剧情楼层已变更，请刷新后重试'));
        for (const floor of floors) {
            const read = store.get(floor.id);
            read.onsuccess = () => {
                const current = read.result as Message | undefined;
                if (!current || !isStoryTheaterFloor(current, threadId) || current.role !== floor.role
                    || current.content !== floor.content) return tx.abort();
                rows.set(current.id, current);
                readStoryMirrors(store, current, mirror => rows.set(mirror.id, mirror));
            };
        }
    });
    await deleteChecked(rows);
}

export async function deleteStoryTheaterData(
    entry: StoryTheaterEntry,
    remoteVectorConfig?: RemoteVectorConfig,
): Promise<DeleteStoryTheaterResult> {
    const threadId = storyTheaterThreadId(entry.id);
    const vectorNodes = await listStoryVectorMemories(entry.id);
    let remoteVectorDeleteFailures = 0;
    for (const node of vectorNodes) {
        const result = await deleteStoryVectorMemory(entry.id, node.id, remoteVectorConfig);
        if (result.remoteDeleted === false) remoteVectorDeleteFailures += 1;
    }

    const db = await openDB();
    const rows = new Map<number, Message>();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('messages', 'readonly');
        const store = tx.objectStore('messages');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const floors = store.index('charId').getAll(threadId);
        floors.onsuccess = () => {
            for (const row of floors.result as Message[]) {
                if (!isStoryTheaterFloor(row, threadId)) continue;
                rows.set(row.id, row);
                readStoryMirrors(store, row, mirror => rows.set(mirror.id, mirror));
            }
        };
        // 整剧删除还要清理没有中央引用的角色镜像。
        for (const charId of storyTheaterMemoryRecipientIds(entry)) {
            const mirrors = store.index('charId_source').getAll([charId, 'story_theater_memory']);
            mirrors.onsuccess = () => {
                for (const row of mirrors.result as Message[]) {
                    if (!row.groupId && row.metadata?.theaterId === entry.id) rows.set(row.id, row);
                }
            };
        }
    });

    if (rows.size > 0) await deleteChecked(rows);
    await DB.deleteStoryTheater(entry.id);
    try { localStorage.removeItem(`mp_lastMsgId_${threadId}`); } catch { /* storage unavailable */ }

    return {
        deletedMessageCount: rows.size,
        deletedVectorCount: vectorNodes.length,
        remoteVectorDeleteFailures,
    };
}
