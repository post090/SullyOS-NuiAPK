import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryNodeDB, MemoryVectorDB } from './db';
import { runCognitiveDigestion } from './digestion';
import * as remote from './supabaseVector';
import type { MemoryNode } from './types';
import { embedMissingVectors, rebuildAllVectors } from './vectorStore';

const config = { baseUrl: 'https://embedding.invalid', apiKey: 'test', model: 'requested', dimensions: 6 };
const remoteConfig = { enabled: true, initialized: true, supabaseUrl: 'https://remote.invalid', supabaseAnonKey: 'test' };

function entry(node: MemoryNode) {
    return {
        node,
        vector: {
            memoryId: node.id, charId: node.charId, dimensions: 6,
            vector: [-1, 0, 0, 0, 0, 0], model: 'other',
        },
    };
}

afterEach(() => {
    localStorage.removeItem('os_remote_vector_config');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

// test-setup.ts 提供 fake-indexeddb。请求返回前通过真实的读写事务模拟另一端的改动。
describe('向量写回时核对记忆', () => {
    it.each(['补齐', '重建', '自动消化'])('%s 只发布仍有效的结果，保留新关联', async mode => {
        const charId = 'embedding-race-' + mode;
        const embedded = mode === '重建';
        const nodes: MemoryNode[] = Array.from({ length: 6 }, (_, i) => ({
            id: charId + i, charId, content: '原文' + i, room: 'living_room', tags: [],
            importance: 3, mood: '', embedded, createdAt: 1, addedAt: 1, lastAccessedAt: 1, accessCount: 0,
            archived: true, // 不进入消化的回看窗口
        }));
        if (embedded) await MemoryNodeDB.saveVectorizedMany(nodes.map(entry));
        else await MemoryNodeDB.saveMany(nodes);

        const [deleted, edited, moved, summary, changed, kept] = nodes;
        const updates = [
            { ...edited, content: '新正文' },
            { ...moved, charId: charId + '-other' },
            { ...summary, isBoxSummary: true },
        ];
        const latest = { ...kept, eventBoxId: 'new-box', tags: ['新标签'], accessCount: 7, digestedAt: 4 };
        const publish = vi.spyOn(remote, 'upsertVector').mockResolvedValue(true);
        localStorage.setItem('os_remote_vector_config', JSON.stringify(remoteConfig));
        const request = vi.fn(async () => {
            await MemoryNodeDB.delete(deleted.id);
            await MemoryVectorDB.delete(deleted.id);
            await MemoryNodeDB.saveMany([...updates, latest]);
            if (embedded) {
                await MemoryNodeDB.saveVectorizedMany([entry(updates[0])]);
                await MemoryNodeDB.saveMany([{ ...changed, embedded: false }]);
                await MemoryVectorDB.delete(changed.id);
            } else {
                await MemoryNodeDB.saveVectorizedMany([entry({ ...changed, embedded: true })]);
            }
            const data = nodes.map((_, index) => ({
                index, embedding: nodes.map((_, i) => Number(i === index)),
            }));
            return { ok: true, json: async () => ({ data }) };
        });
        vi.stubGlobal('fetch', request);

        if (mode === '补齐') {
            expect(await embedMissingVectors(charId, config)).toEqual({ embedded: 1 });
        } else if (mode === '重建') {
            expect(await rebuildAllVectors(charId, config, remoteConfig)).toEqual({ rebuilt: 1 });
        } else {
            await runCognitiveDigestion(charId, '测试', '', config, false, undefined, config);
        }

        expect(request).toHaveBeenCalledOnce();
        expect(await MemoryNodeDB.getById(deleted.id)).toBeUndefined();
        expect(await MemoryVectorDB.getByMemoryId(deleted.id)).toBeUndefined();
        for (const node of updates) {
            expect(await MemoryNodeDB.getById(node.id)).toEqual(node);
            expect((await MemoryVectorDB.getByMemoryId(node.id))?.model).toBe(embedded ? 'other' : undefined);
        }
        expect((await MemoryNodeDB.getById(changed.id))?.embedded).toBe(!embedded);
        expect((await MemoryVectorDB.getByMemoryId(changed.id))?.model).toBe(embedded ? undefined : 'other');
        const committed = { ...latest, embedded: true };
        expect(await MemoryNodeDB.getById(kept.id)).toEqual(committed);
        const vector = new Float32Array([0, 0, 0, 0, 0, 1]);
        expect((await MemoryVectorDB.getByMemoryId(kept.id))?.vector).toEqual(vector);
        expect(publish).toHaveBeenCalledOnce();
        expect(publish).toHaveBeenCalledWith(remoteConfig, kept.id, charId, vector, committed, 6, config.model);
    });
});
