import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBoxDB, MemoryNodeDB, MemoryVectorDB } from './db';
import * as embeddings from './memoryEmbeddings';
import { applyMemoryCorrections } from './pipeline';
import * as remote from './supabaseVector';
import type { EventBox, MemoryNode } from './types';
import { updateStoredMemoryNode, vectorizeAndStore } from './vectorStore';

const config = { baseUrl: 'https://embedding.invalid', apiKey: 'test', model: 'edit', dimensions: 2 };
const remoteConfig = { enabled: true, initialized: true, supabaseUrl: 'https://remote.invalid', supabaseAnonKey: 'test' };

function memory(id: string): MemoryNode {
    return {
        id, charId: 'edit-race', content: '原文', room: 'living_room', tags: ['旧标签'],
        importance: 3, mood: '', embedded: true, createdAt: 1, addedAt: 2, lastAccessedAt: 1, accessCount: 0,
    };
}

function entry(node: MemoryNode, model = 'old') {
    return { node, vector: { memoryId: node.id, charId: node.charId, dimensions: 2, vector: [0, 1], model } };
}

// test-setup.ts 加载 fake-indexeddb。仅替换向量请求和远程发布，交错写入都经过真实事务。
function duringEmbedding(change: () => Promise<void>) {
    const publish = vi.spyOn(remote, 'upsertVector').mockResolvedValue(true);
    const request = vi.spyOn(embeddings, 'getMemoryEmbeddings').mockImplementation(async nodes => {
        await change();
        return nodes.map(() => new Float32Array([1, 0]));
    });
    return { request, publish };
}

afterEach(() => {
    localStorage.removeItem('os_remote_vector_config');
    vi.restoreAllMocks();
});

describe('编辑等待向量时的并发写入', () => {
    it.each(['删除', '另存正文', '同字段冲突', '换角色', '转为摘要', '归档'])('%s 后拒绝旧编辑，不发布旧结果', async action => {
        const node = memory('edit-' + action);
        await MemoryNodeDB.saveVectorizedMany([entry(node)]);
        const latest = { ...node };
        if (action === '另存正文') latest.content = '另一份正文';
        if (action === '同字段冲突') latest.tags = ['另一组标签'];
        if (action === '换角色') latest.charId = 'other';
        if (action === '转为摘要') latest.isBoxSummary = true;
        if (action === '归档') latest.archived = true;
        const { request, publish } = duringEmbedding(async () => {
            if (action === '删除') {
                await MemoryNodeDB.delete(node.id);
                await MemoryVectorDB.delete(node.id);
            } else {
                await MemoryNodeDB.saveVectorizedMany([entry(latest, 'latest')]);
            }
        });
        await expect(updateStoredMemoryNode(node.id, { content: '我的正文', tags: ['我的标签'] }, config, remoteConfig))
            .rejects.toThrow(action === '删除' ? '不存在' : '已变化');
        expect(request).toHaveBeenCalledOnce();
        expect(publish).not.toHaveBeenCalled();
        expect(await MemoryNodeDB.getById(node.id)).toEqual(action === '删除' ? undefined : latest);
        expect((await MemoryVectorDB.getByMemoryId(node.id))?.model).toBe(action === '删除' ? undefined : 'latest');
    });

    it('已归档节点仍可编辑，返回和发布的都是合并了新关联、访问和标签的正文', async () => {
        const node = { ...memory('edit-merge'), archived: true };
        await MemoryNodeDB.saveVectorizedMany([entry(node)]);
        const latest = { ...node, eventBoxId: 'new-box', tags: ['新标签'], lastAccessedAt: 7, accessCount: 2 };
        const { request, publish } = duringEmbedding(() => MemoryNodeDB.saveMany([latest]));
        const result = await updateStoredMemoryNode(node.id, {
            content: '我的正文', importance: 8, tags: [...node.tags], lastAccessedAt: 1,
        }, config, remoteConfig);
        const saved = { ...latest, content: '我的正文', importance: 8 };
        expect(result).toEqual({ node: saved, reembedded: true });
        expect(await MemoryNodeDB.getById(node.id)).toEqual(saved);
        expect(request).toHaveBeenCalledOnce();
        expect(publish).toHaveBeenCalledOnce();
        expect(publish).toHaveBeenCalledWith(remoteConfig, node.id, node.charId, new Float32Array([1, 0]), saved, 2, config.model);
    });

    it('批注不预写，合并同目标的多条纠正，跳过失效目标且只发布成功项', async () => {
        const kept = memory('note-keep');
        const edited = memory('note-edit');
        const deleted = memory('note-delete');
        const archived = memory('note-archive');
        const other = { ...memory('note-other'), charId: 'other' };
        const nodes = [kept, edited, deleted, archived, other];
        await MemoryNodeDB.saveVectorizedMany(nodes.map(node => entry(node)));
        localStorage.setItem('os_remote_vector_config', JSON.stringify(remoteConfig));
        const { request, publish } = duringEmbedding(async () => {
            expect(await MemoryNodeDB.getById(kept.id)).toEqual(kept);
            await MemoryNodeDB.saveMany([{ ...kept, accessCount: 4, lastAccessedAt: 9 }, { ...archived, archived: true }]);
            await MemoryNodeDB.saveVectorizedMany([entry({ ...edited, content: '手动修改' }, 'latest')]);
            await MemoryNodeDB.delete(deleted.id);
            await MemoryVectorDB.delete(deleted.id);
        });
        const corrections = nodes.map(node => ({ targetId: node.id, note: ' 第一条 ' }));
        corrections.push({ targetId: kept.id, note: '第二条' });
        expect(await applyMemoryCorrections(kept.charId, corrections, config)).toEqual({ stored: 1, skipped: 4 });
        expect(request).toHaveBeenCalledOnce();
        expect(request.mock.calls[0][0]).toHaveLength(4);
        const saved = (await MemoryNodeDB.getById(kept.id))!;
        expect(saved.content).toMatch(/^原文\n（\d{4}-\d{2}-\d{2} 纠正：第一条；第二条）$/);
        expect(saved).toMatchObject({ accessCount: 4, lastAccessedAt: 9, embedded: true });
        expect((await MemoryVectorDB.getByMemoryId(kept.id))?.model).toBe(config.model);
        expect((await MemoryNodeDB.getById(edited.id))?.content).toBe('手动修改');
        expect((await MemoryVectorDB.getByMemoryId(edited.id))?.model).toBe('latest');
        expect(await MemoryNodeDB.getById(deleted.id)).toBeUndefined();
        expect(await MemoryVectorDB.getByMemoryId(deleted.id)).toBeUndefined();
        expect(await MemoryNodeDB.getById(archived.id)).toEqual({ ...archived, archived: true });
        expect(await MemoryNodeDB.getById(other.id)).toEqual(other);
        expect(publish).toHaveBeenCalledOnce();
        expect(publish.mock.calls[0][4]).toEqual(saved);
    });

    it('纠正向量失败时保留原文、向量和已向量化标记', async () => {
        const node = memory('note-fail');
        await MemoryNodeDB.saveVectorizedMany([entry(node)]);
        const request = vi.spyOn(embeddings, 'getMemoryEmbeddings').mockRejectedValue(new Error('向量失败'));
        await expect(applyMemoryCorrections(node.charId, [{ targetId: node.id, note: '纠正' }], config))
            .rejects.toThrow('向量失败');
        expect(request).toHaveBeenCalledOnce();
        expect(await MemoryNodeDB.getById(node.id)).toEqual(node);
        expect((await MemoryVectorDB.getByMemoryId(node.id))?.model).toBe('old');
    });

    it('首次写入普通节点和摘要，后续压缩不能复活等待期间删除的摘要', async () => {
        const node = { ...memory('new-node'), embedded: false };
        const summary = { ...memory('new-summary'), isBoxSummary: true, embedded: false };
        const { request, publish } = duringEmbedding(async () => {});
        expect(await vectorizeAndStore([node, summary], config, undefined, { skipDedup: true }))
            .toEqual({ stored: 2, skipped: 0, storedIds: [node.id, summary.id], skippedIds: [] });
        expect(await MemoryNodeDB.getById(node.id)).toEqual(node);
        expect(await MemoryNodeDB.getById(summary.id)).toEqual(summary);
        request.mockImplementationOnce(async () => {
            await MemoryNodeDB.delete(summary.id);
            await MemoryVectorDB.delete(summary.id);
            return [new Float32Array([1, 0])];
        });
        expect(await vectorizeAndStore([{ ...summary, content: '压缩后' }], config, remoteConfig, { skipDedup: true }))
            .toEqual({ stored: 0, skipped: 1, storedIds: [], skippedIds: [summary.id] });
        expect(await MemoryNodeDB.getById(summary.id)).toBeUndefined();
        expect(await MemoryVectorDB.getByMemoryId(summary.id)).toBeUndefined();
        expect(publish).not.toHaveBeenCalled();
    });

    it('重新整合遇到并发摘要编辑，整盒不提交也不归档成员', async () => {
        const source = { ...memory('regen-source'), eventBoxId: 'regen-box' };
        const summary = { ...memory('regen-summary'), eventBoxId: source.eventBoxId, isBoxSummary: true };
        const box: EventBox = {
            id: source.eventBoxId, charId: source.charId, name: '原盒', tags: [], summaryNodeId: summary.id,
            liveMemoryIds: [source.id], archivedMemoryIds: [], compressionCount: 1,
            createdAt: 1, updatedAt: 1, lastCompressedAt: 1,
        };
        await EventBoxDB.save(box);
        await MemoryNodeDB.saveVectorizedMany([entry(source), entry(summary)]);
        const latest = { ...summary, content: '人工修改' };
        const { publish } = duringEmbedding(async () => {
            await MemoryNodeDB.saveVectorizedMany([entry(latest, 'latest')]);
        });
        await expect(vectorizeAndStore([{ ...summary, content: '新摘要' }], config, remoteConfig, {
            skipDedup: true,
            commit: async ([item]) => { await EventBoxDB.commitRegeneration(box, [source], item, '新盒', 2); },
        })).rejects.toThrow('摘要已变化');
        expect(await MemoryNodeDB.getById(summary.id)).toEqual(latest);
        expect((await MemoryVectorDB.getByMemoryId(summary.id))?.model).toBe('latest');
        expect(await MemoryNodeDB.getById(source.id)).toEqual(source);
        expect(await EventBoxDB.getById(box.id)).toEqual(box);
        expect(publish).not.toHaveBeenCalled();
    });
});
