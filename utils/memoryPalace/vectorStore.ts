/**
 * Memory Palace — 向量化 + 存储 + 去重
 *
 * 将提取出的 MemoryNode 批量向量化，
 * 与已有向量做去重（余弦 > 0.9 跳过），
 * 然后存入 memory_nodes 和 memory_vectors。
 */

import { throwIfAborted } from '../abortSignal';
import type { EmbeddingConfig, MemoryNode, MemoryVector, RemoteVectorConfig } from './types';
import { MemoryNodeDB, MemoryVectorDB, ensureFloat32, getRemoteVectorConfig, type VectorizedEntry } from './db';
import { cosineSimilarity } from './embedding';
import { getMemoryEmbeddings } from './memoryEmbeddings';
import { upsertVector as remoteUpsert } from './supabaseVector';

const DEDUP_THRESHOLD = 0.9;

interface VectorStoreOptions {
    imported?: boolean;
    skipDedup?: boolean;
    refresh?: 'missing' | 'rebuild';
    originals?: ReadonlyMap<string, MemoryNode>;
    /** Commit related state in the same local transaction; remote publish still follows success only. */
    commit?: (entries: VectorizedEntry[]) => Promise<void | VectorizedEntry[]>;
}
export type VectorBatchCommit = (entries: { node: MemoryNode; vector: MemoryVector }[]) => Promise<void>;

export interface VectorizeAndStoreResult {
    stored: number;
    skipped: number;
    /** 实际写进库的节点 id，顺序同入参 */
    storedIds: string[];
    /** 去重或并发变更导致未写入的节点 id */
    skippedIds: string[];
}

/**
 * 向量化并存储记忆节点
 *
 * 流程：
 * 1. 批量向量化 nodes 的 content
 * 2. 与已有向量做去重（cosine > 0.9 的跳过）
 * 3. 保存 MemoryNode (embedded=true) + MemoryVector
 *
 * skipDedup 保留给那些"入口就保证不会重"的路径用（比如 EventBox 压缩后写回
 * summary 节点 —— summary 是 LLM 新合成的唯一结果，不会和已有记忆撞）。
 * 迁移路径**不要**传 skipDedup —— 语义去重能挡掉 sub-batch 之间对同一件事的
 * 重复提取（比如"7-12 号某天回忆起 3 号那件事"）。
 */
export async function vectorizeAndStore(
    nodes: MemoryNode[],
    embeddingConfig: EmbeddingConfig,
    remoteVectorConfig?: RemoteVectorConfig,
    options: VectorStoreOptions = {},
): Promise<VectorizeAndStoreResult> {
    const entries = await storeVectorEntries(nodes, embeddingConfig, remoteVectorConfig, options);
    const committed = new Set(entries.map(entry => entry.node.id));
    const storedIds: string[] = [], skippedIds: string[] = [];
    for (const { id } of nodes) (committed.delete(id) ? storedIds : skippedIds).push(id);
    return { stored: storedIds.length, skipped: skippedIds.length, storedIds, skippedIds };
}

async function storeVectorEntries(
    nodes: MemoryNode[],
    embeddingConfig: EmbeddingConfig,
    remoteVectorConfig: RemoteVectorConfig | undefined,
    options: VectorStoreOptions,
): Promise<VectorizedEntry[]> {
    if (!nodes.length) return [];

    // 自动压缩和手动整合都会传入成稿，既可能覆盖已有摘要，也可能首次建盒。
    const originals = new Map<string, MemoryNode | null>(options.originals);
    if (!options.refresh && !options.originals) {
        for (const node of nodes) {
            if (node.isBoxSummary) originals.set(node.id, await MemoryNodeDB.getById(node.id) ?? null);
        }
    }

    // 1. 批量向量化
    const vectors = await getMemoryEmbeddings(nodes, embeddingConfig);
    throwIfAborted(embeddingConfig.signal); // 停止后不写库
    if (vectors.length !== nodes.length || vectors.some(vector => !vector.length || !Array.from(vector).every(Number.isFinite))) {
        throw new Error('Embedding 返回的向量不完整或无效，本次未写入记忆');
    }

    // 2. 加载已有向量用于去重（EventBox summary / 迁移等场景跳过）
    const charId = nodes[0].charId;
    const existingVectors = options.skipDedup ? [] : await MemoryVectorDB.getAllByCharId(charId);

    let entries: VectorizedEntry[] = [];

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const vector = vectors[i];

        // 去重检查 — ensureFloat32 兼容三种存储形态（number[] / Float32Array
        // / Uint8Array），同时保护 cosineSimilarity 不被 Uint8Array 误读字节当数。
        const queryF32 = ensureFloat32(vector);
        const isDuplicate = !options.skipDedup && existingVectors.some(
            ev => cosineSimilarity(queryF32, ensureFloat32(ev.vector)) > DEDUP_THRESHOLD
        );

        if (isDuplicate) {
            console.log(`♻️ [VectorStore] Skipping duplicate memory: ${node.id}`);
            continue;
        }

        // 3. 保存
        const memoryVector: MemoryVector = {
            memoryId: node.id,
            charId: node.charId,
            vector,
            dimensions: embeddingConfig.dimensions,
            model: embeddingConfig.model,
        };
        entries.push({ node: { ...node, embedded: true }, vector: memoryVector, before: originals.get(node.id) });

        // 将新向量也加入已有列表，后续去重时可以检测同批次内的重复
        existingVectors.push(memoryVector);
    }

    if (options.commit) {
        const saved = await options.commit(entries);
        if (saved) entries = saved;
    } else entries = await MemoryNodeDB.saveVectorizedMany(entries, options.refresh, options.imported);
    const committedIds = new Set(entries.map(entry => entry.node.id));
    for (const node of nodes) if (committedIds.has(node.id)) node.embedded = true;
    // Only publish remote state after the local batch committed successfully.
    if (remoteVectorConfig?.enabled && remoteVectorConfig.initialized) {
        for (const { node, vector } of entries) {
            remoteUpsert(remoteVectorConfig, node.id, node.charId, ensureFloat32(vector.vector), node, embeddingConfig.dimensions, embeddingConfig.model).catch(() => {});
        }
    }

    console.log(`✅ [VectorStore] Stored ${entries.length}, skipped ${nodes.length - entries.length}`);
    return entries;
}

export interface UpdateStoredMemoryNodeResult {
    node: MemoryNode;
    /** 只有正文发生变化时才会为 true。 */
    reembedded: boolean;
}

/**
 * 统一的记忆节点编辑保存入口。
 *
 * - 正文未变化：只保存 room/tags/importance/mood 等 metadata，不调用 Embedding API。
 * - 正文发生变化：沿用原 memoryId 重新生成并覆盖向量，避免“新文字 + 旧向量”。
 */
export async function updateStoredMemoryNode(
    nodeId: string,
    updates: Partial<MemoryNode>,
    embeddingConfig?: EmbeddingConfig,
    remoteVectorConfig?: RemoteVectorConfig,
): Promise<UpdateStoredMemoryNodeResult> {
    const existing = await MemoryNodeDB.getById(nodeId);
    if (!existing) throw new Error('该记忆已不存在');

    const updated: MemoryNode = { ...existing, ...updates, id: existing.id, charId: existing.charId };
    if (!updated.content.trim()) throw new Error('记忆内容不能为空');
    const contentChanged = updated.content !== existing.content;
    const conflict = async () => new Error(await MemoryNodeDB.getById(nodeId)
        ? '这条记忆已变化，本次未保存，请重新打开核对'
        : '这条记忆已经不存在了，本次未保存');

    if (!contentChanged) {
        const saved = await MemoryNodeDB.saveMetadataEdit(existing, updated);
        if (!saved) throw await conflict();
        if (
            saved.embedded
            && remoteVectorConfig?.enabled
            && remoteVectorConfig.initialized
            && (typeof localStorage === 'undefined' || !localStorage.getItem('os_remote_vector_config'))
        ) {
            MemoryNodeDB.syncRemoteMetadataMany([saved], remoteVectorConfig);
        }
        return { node: saved, reembedded: false };
    }

    if (!embeddingConfig?.baseUrl || !embeddingConfig.apiKey || !embeddingConfig.model) {
        throw new Error('请先配置 Embedding API，修改正文后需要同步更新向量');
    }

    const [saved] = await storeVectorEntries(
        [updated],
        embeddingConfig,
        remoteVectorConfig,
        { skipDedup: true, originals: new Map([[nodeId, existing]]) },
    );
    if (!saved) throw await conflict();
    return { node: saved.node, reembedded: true };
}

/**
 * 归一化模型名，用于「是否同一个底层模型」的比对。
 *
 * 去掉计费档位前缀 `Pro/`（硅基流动的付费独占算力档，底层权重与免费版
 * 完全相同：`Pro/BAAI/bge-m3` 与 `BAAI/bge-m3` 是同一个 bge-m3）。
 *
 * 这样硅基 `Pro/BAAI/bge-m3` → 火山 `BAAI/bge-m3` 这类「同一开源模型、
 * 仅换服务商/档位」的切换不会触发无谓重建（向量空间一致）。
 */
function normalizeModelName(model: string): string {
    return model
        .replace(/^Pro\//i, '')   // 硅基付费档前缀
        .trim()
        .toLowerCase();
}

/**
 * 检测当前 embedding 模型是否与已有向量的模型一致。
 * 如果不一致，说明用户换了模型，需要重新向量化。
 *
 * 注意：只比对「模型本体」，`Pro/BAAI/bge-m3` 与 `BAAI/bge-m3` 视为同一个模型，
 * 跨服务商切换同一开源模型（如硅基 → 火山的 bge-m3）不会触发无谓重建。
 *
 * @returns 'match' | 'mismatch' | 'empty' (无已有向量)
 */
export async function checkModelConsistency(
    charId: string,
    currentModel: string,
): Promise<'match' | 'mismatch' | 'empty'> {
    const existing = await MemoryVectorDB.getAllByCharId(charId);
    if (existing.length === 0) return 'empty';

    // 取第一条有 model 字段的向量做比对（旧数据可能没有 model 字段）
    const sample = existing.find(v => v.model);
    if (!sample) return 'match'; // 旧数据无 model 字段，不触发重建，兼容过渡

    return normalizeModelName(sample.model!) === normalizeModelName(currentModel)
        ? 'match'
        : 'mismatch';
}

/**
 * 重新向量化：用新模型重新 embedding 所有已有记忆。
 * 保留 MemoryNode 不动，只替换 MemoryVector。
 *
 * onProgress 回调用于 UI 显示进度（每完成一个分窗调用一次）。
 * 分窗策略：每窗 50 条，避免一次性把所有 text 塞进 getEmbeddings
 * 导致内存峰值过高（一两千条记忆 × 1024 维 Float32Array ≈ 数 MB）。
 * 报错抛出，调用方负责 catch + UI 提示。
 */
export async function rebuildAllVectors(
    charId: string,
    embeddingConfig: EmbeddingConfig,
    remoteVectorConfig?: RemoteVectorConfig,
    onProgress?: (rebuilt: number, total: number) => void,
): Promise<{ rebuilt: number }> {
    const nodes = await MemoryNodeDB.getByCharId(charId);
    const embeddedNodes = nodes.filter(n => n.embedded);

    const total = embeddedNodes.length;
    if (total === 0) {
        onProgress?.(0, 0);
        return { rebuilt: 0 };
    }

    console.log(`🔄 [VectorStore] 开始重建 ${total} 条向量（${embeddingConfig.model}）...`);
    onProgress?.(0, total);

    // 分窗批量 embedding，避免一次性把所有 text 塞进 getMemoryEmbeddings 导致内存峰值过高
    // （一两千条 × 1024 维 Float32Array ≈ 数 MB，且内部还要并行多批）。
    // 窗内用 getMemoryEmbeddings：长的事件盒摘要会分段 embedding 后合并为单位向量。
    const WINDOW_SIZE = 50; // 每窗 50 条，内部 getEmbeddings 再按 BATCH_SIZE=10 分批
    let rebuilt = 0;

    for (let start = 0; start < total; start += WINDOW_SIZE) {
        const end = Math.min(start + WINDOW_SIZE, total);
        const windowNodes = embeddedNodes.slice(start, end);

        const { stored } = await vectorizeAndStore(windowNodes, embeddingConfig, remoteVectorConfig, {
            skipDedup: true, refresh: 'rebuild',
        });
        rebuilt += stored;
        onProgress?.(end, total);
    }

    console.log(`✅ [VectorStore] 重建完成：${rebuilt} 条向量已更新为 ${embeddingConfig.model}`);
    return { rebuilt };
}

/**
 * 补齐缺失向量：只处理 embedded=false 的节点，已有向量的一概不碰。
 *
 * 和 rebuildAllVectors 正好互补：rebuild 只重做已向量化的（filter n.embedded），
 * 而系统里很多路径会产生 embedded=false 的节点（期盼实现/落空、反刍回看、
 * 事件盒压缩 summary、纠正批注、无向量导入…），全指望后续 pipeline 顺路补——
 * pipeline 那次没跑成，它们就永远没有向量，召回时完全搜不到。
 * 这个函数就是给这些孤儿一个户口。
 *
 * 不做语义去重：这些节点已经在库里（提取时该挡的重复早挡过了），
 * 现在只是补上缺失的向量，去重反而会误杀内容相近的合法节点。
 */
export async function embedMissingVectors(
    charId: string,
    embeddingConfig: EmbeddingConfig,
    remoteVectorConfig?: RemoteVectorConfig,
    onProgress?: (done: number, total: number) => void,
): Promise<{ embedded: number }> {
    const missing = await MemoryNodeDB.getUnembedded(charId);
    const total = missing.length;
    if (total === 0) {
        onProgress?.(0, 0);
        return { embedded: 0 };
    }

    console.log(`🩹 [VectorStore] 开始补齐 ${total} 条缺失向量（${embeddingConfig.model}）...`);
    onProgress?.(0, total);

    // 分窗策略同 rebuildAllVectors：控制内存峰值
    const WINDOW_SIZE = 50;
    let done = 0;

    for (let start = 0; start < total; start += WINDOW_SIZE) {
        const end = Math.min(start + WINDOW_SIZE, total);
        const windowNodes = missing.slice(start, end);
        const remote = remoteVectorConfig ?? getRemoteVectorConfig() ?? undefined;
        const { stored } = await vectorizeAndStore(windowNodes, embeddingConfig, remote, {
            skipDedup: true, refresh: 'missing',
        });
        done += stored;
        onProgress?.(end, total);
    }

    console.log(`✅ [VectorStore] 补齐完成：${done} 条缺失向量已生成`);
    return { embedded: done };
}
