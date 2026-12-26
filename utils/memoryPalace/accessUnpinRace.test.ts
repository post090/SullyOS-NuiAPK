import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryNodeDB } from './db';
import * as extraction from './extraction';
import { processMessageRange } from './pipeline';
import * as range from './rangeMessagePage';
import * as related from './relatedMemories';
import type { MemoryNode } from './types';

function memory(id: string): MemoryNode {
    return {
        id, charId: 'access-unpin', content: '原文', room: 'living_room', tags: [],
        importance: 3, mood: '', embedded: false, createdAt: 1, addedAt: 1, lastAccessedAt: 1, accessCount: 0,
    };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('记忆访问与摘除便利贴的并发写入', () => {
    it('并发访问逐次累计，排在访问后的编辑和删除不会被旧记录覆盖', async () => {
        const counted = memory('counted');
        const edited = memory('edited');
        const deleted = memory('deleted');
        await MemoryNodeDB.saveMany([counted, edited, deleted]);
        const latest = { ...edited, content: '已编辑' };
        await Promise.all([
            MemoryNodeDB.touchAccess(counted.id),
            MemoryNodeDB.touchAccess(counted.id),
            MemoryNodeDB.touchAccess(edited.id),
            MemoryNodeDB.saveMany([latest]),
            MemoryNodeDB.touchAccess(deleted.id),
            MemoryNodeDB.delete(deleted.id),
        ]);
        const saved = await MemoryNodeDB.getById(counted.id);
        expect(saved?.accessCount).toBe(2);
        expect(saved?.lastAccessedAt).toBeGreaterThan(1);
        expect((await MemoryNodeDB.getById(edited.id))?.content).toBe(latest.content);
        expect(await MemoryNodeDB.getById(deleted.id)).toBeUndefined();
    });

    it('提取期间保留新访问和标签，跳过已删除、改写及续期的便利贴', async () => {
        const pinnedUntil = Date.now() + 60_000;
        const pins = ['keep', 'remove', 'rewrite', 'renew'].map(id => ({ ...memory(id), pinnedUntil }));
        const [keep, remove, rewrite, renew] = pins;
        await MemoryNodeDB.saveMany(pins);
        const updated = { ...keep, tags: ['新标签'] };
        const rewritten = { ...rewrite, content: '新正文' };
        const renewed = { ...renew, pinnedUntil: pinnedUntil + 60_000 };
        vi.spyOn(range, 'loadRangeMessageContents').mockResolvedValue([
            { id: 1, charId: keep.charId, role: 'user', type: 'text', content: '今天去公园', timestamp: 1 },
        ]);
        vi.spyOn(related, 'fetchRelatedMemoriesForExtraction').mockResolvedValue([]);
        vi.spyOn(extraction, 'extractMemoriesFromBuffer').mockImplementation(async () => {
            await MemoryNodeDB.delete(remove.id);
            await MemoryNodeDB.saveMany([updated, rewritten, renewed]);
            await MemoryNodeDB.touchAccess(keep.id);
            return {
                memories: [], crossTimeLinks: [], eventBoxHints: [], corrections: [],
                unpinIds: pins.map(node => node.id),
            };
        });
        const config = { baseUrl: 'https://test.invalid', apiKey: 'test', model: 'test', dimensions: 2 };
        const result = await processMessageRange(keep.charId, '角色', config, config, 1, 1);
        expect(result.batches).toMatchObject([{ ok: true }]);
        const saved = await MemoryNodeDB.getById(keep.id);
        expect(saved).toMatchObject({ pinnedUntil: null, tags: updated.tags, accessCount: 1 });
        expect(saved?.lastAccessedAt).toBeGreaterThan(1);
        expect(await MemoryNodeDB.getById(remove.id)).toBeUndefined();
        expect(await MemoryNodeDB.getById(rewrite.id)).toEqual(rewritten);
        expect(await MemoryNodeDB.getById(renew.id)).toEqual(renewed);
    });
});
