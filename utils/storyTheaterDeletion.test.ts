import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoryTheaterEntry } from '../types';
import type { MemoryNode } from './memoryPalace/types';
import { MemoryLinkDB, MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
import { DB } from './db';
import { storyTheaterThreadId } from './storyTheater';
import { deleteStoryFloors, deleteStoryTheaterData } from './storyTheaterDeletion';
import { listStoryVectorMemories } from './storyTheaterVectorMemory';

const ENTRY_A = 'story-delete-a';
const ENTRY_B = 'story-delete-b';
const ACTOR_ID = 'story-delete-char';
const NODE_A = 'story-node-a';
const NODE_B = 'story-node-b';
const LINK_A = 'story-link-a';

const entry = (id: string): StoryTheaterEntry => ({
    id,
    title: id,
    premise: '',
    openingMode: 'user',
    mask: { type: 'user' },
    characterIds: [ACTOR_ID],
    writesToCharacterMemory: true,
    characterMemoryDates: {},
    carryCharacterMemory: true,
    characterContextLimits: { [ACTOR_ID]: 100 },
    archiveAfter: 20,
    archiveKeepRecent: 5,
    archiveStrategy: 'vector',
    archives: [],
    selectedWorldbookIds: [],
    createdAt: 1,
    updatedAt: 1,
});

const node = (id: string, entryId: string): MemoryNode => ({
    id,
    charId: storyTheaterThreadId(entryId),
    content: id,
    room: 'living_room',
    tags: ['剧情'],
    importance: 5,
    mood: 'neutral',
    embedded: true,
    createdAt: 1,
    lastAccessedAt: 1,
    accessCount: 0,
});

describe('删除整个剧情', () => {
    const messageIds: number[] = [];

    afterEach(async () => {
        if (messageIds.length > 0) await DB.deleteMessages(messageIds.splice(0));
        await DB.deleteStoryTheater(ENTRY_A);
        await DB.deleteStoryTheater(ENTRY_B);
        await Promise.all([
            MemoryLinkDB.delete(LINK_A),
            MemoryVectorDB.delete(NODE_A),
            MemoryVectorDB.delete(NODE_B),
            MemoryNodeDB.delete(NODE_A),
            MemoryNodeDB.delete(NODE_B),
        ]);
    });

    it('重导入后保留旧编号指向的同文私聊和别剧镜像，清理已离场角色的旧镜像', async () => {
        const row = { role: 'assistant', type: 'text', content: '同文' } as const;
        const chat = await DB.saveMessage({ ...row, charId: ACTOR_ID });
        const other = await DB.saveMessage({ ...row, charId: 'other', metadata: { source: 'story_theater_memory', theaterId: ENTRY_B } });
        const left = await DB.saveMessage({ ...row, charId: 'left', metadata: { source: 'story_theater_memory', theaterId: ENTRY_A } });
        const charId = storyTheaterThreadId(ENTRY_A);
        const unrelated = await DB.saveMessage({ ...row, charId });
        const floor = await DB.saveMessage({ ...row, charId, metadata: { source: 'story_theater', theaterId: ENTRY_A, theaterMirrorIds: { [ACTOR_ID]: chat, other, left } } });
        messageIds.push(chat, other, left, unrelated, floor);
        await deleteStoryTheaterData(entry(ENTRY_A));
        for (const id of [chat, other, unrelated]) expect((await DB.getMessageById(id))?.content).toBe(row.content);
        for (const id of [left, floor]) expect(await DB.getMessageById(id)).toBeNull();
    });

    it('核对后再发生编辑时回滚整次删除，保留原楼层和后来编辑的镜像', async () => {
        const threadId = storyTheaterThreadId(ENTRY_A);
        const mirror = await DB.saveMessage({ charId: ACTOR_ID, role: 'assistant', type: 'text', content: '台词', metadata: { source: 'story_theater_memory', theaterId: ENTRY_A } });
        const floor = await DB.saveMessage({ charId: threadId, role: 'assistant', type: 'text', content: '台词', metadata: { source: 'story_theater', theaterId: ENTRY_A, theaterMirrorIds: { [ACTOR_ID]: mirror } } });
        messageIds.push(floor, mirror);
        const remove = DB.deleteMessages;
        const spy = vi.spyOn(DB, 'deleteMessages').mockImplementationOnce(async (...args) => {
            await DB.updateMessage(mirror, '刚刚修改');
            return remove(...args);
        });
        try {
            await expect(deleteStoryFloors(threadId, [(await DB.getMessageById(floor))!])).rejects.toThrow('消息已变化');
            expect((await DB.getMessageById(floor))?.content).toBe('台词');
            expect((await DB.getMessageById(mirror))?.content).toBe('刚刚修改');
        } finally { spy.mockRestore(); }
    });

    it('只清理选中剧情的条目、楼层、角色镜像与向量分区', async () => {
        const entryA = entry(ENTRY_A);
        const entryB = entry(ENTRY_B);
        await DB.saveStoryTheater(entryA);
        await DB.saveStoryTheater(entryB);

        const mirrorA = await DB.saveMessage({ charId: ACTOR_ID, role: 'assistant', type: 'text', content: 'mirror-a', metadata: { source: 'story_theater_memory', theaterId: entryA.id } });
        const centralA = await DB.saveMessage({ charId: storyTheaterThreadId(entryA.id), role: 'assistant', type: 'text', content: 'central-a', metadata: { source: 'story_theater', theaterId: entryA.id, theaterMirrorIds: { actor: mirrorA } } });
        const mirrorB = await DB.saveMessage({ charId: ACTOR_ID, role: 'assistant', type: 'text', content: 'mirror-b', metadata: { source: 'story_theater_memory', theaterId: entryB.id } });
        messageIds.push(mirrorA, centralA, mirrorB);

        await MemoryNodeDB.save(node(NODE_A, entryA.id));
        await MemoryNodeDB.save(node(NODE_B, entryB.id));
        await MemoryVectorDB.save({ memoryId: NODE_A, charId: storyTheaterThreadId(entryA.id), vector: [0.1], dimensions: 1, model: 'test' });
        await MemoryVectorDB.save({ memoryId: NODE_B, charId: storyTheaterThreadId(entryB.id), vector: [0.2], dimensions: 1, model: 'test' });
        await MemoryLinkDB.save({ id: LINK_A, sourceId: NODE_A, targetId: NODE_B, type: 'temporal', strength: 0.5 });

        const result = await deleteStoryTheaterData(entryA);

        expect(result).toEqual({ deletedMessageCount: 2, deletedVectorCount: 1, remoteVectorDeleteFailures: 0 });
        expect((await DB.getStoryTheaters()).map(item => item.id)).not.toContain(entryA.id);
        expect((await DB.getStoryTheaters()).map(item => item.id)).toContain(entryB.id);
        expect(await DB.getMessagesByCharId(storyTheaterThreadId(entryA.id), true)).toHaveLength(0);
        expect((await DB.getMessagesByCharId(ACTOR_ID, true)).some(message => message.id === mirrorA)).toBe(false);
        expect((await DB.getMessagesByCharId(ACTOR_ID, true)).some(message => message.id === mirrorB)).toBe(true);
        expect(await listStoryVectorMemories(entryA.id)).toHaveLength(0);
        expect(await listStoryVectorMemories(entryB.id)).toHaveLength(1);
        expect(await MemoryLinkDB.getByNodeId(NODE_B)).toHaveLength(0);
    });
});
