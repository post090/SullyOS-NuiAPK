import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { APIConfig, CharacterProfile, TaskV2, UserProfile } from '../types';
import { DB, openDB, requestResult } from './db';
import { dismissTaskProposal, taskForProposal } from './taskSettlementStore';
import { notifyRoleEvent } from './runtime/roleEventNotification';
import { resilientFetch } from './resilientFetch';
import { archiveTaskManual, createTask, markTaskDone, runDailyCheck, runSettlementForTask, skipToday, updateTaskSettings } from './taskSettlement';

vi.mock('./context', () => ({ ContextBuilder: { buildCoreContext: async () => '' } }));
vi.mock('./memoryPalace/pipeline', () => ({ injectMemoryPalace: async () => {} }));
vi.mock('./resilientFetch', () => ({ resilientFetch: vi.fn() }));
vi.mock('./safeApi', () => ({ safeResponseJson: async () => ({}), extractContent: () => '真棒' }));
vi.mock('./runtime/roleEventNotification', () => ({ notifyRoleEvent: vi.fn(async () => {}) }));

let db: IDBDatabase;
const chars = [{ id: 'c', name: '监督人' }] as CharacterProfile[];
const user = { name: '用户' } as UserProfile;
const offline = { apiKey: '' } as APIConfig;
const model = { apiKey: 'mock', baseUrl: 'https://example.invalid' } as APIConfig;
const day = (n: number) => new Date(2026, 5, n, 12);
const task: TaskV2 = {
    id: 'a', supervisorId: 'c', title: '读书', type: 'recurring', frequency: 'daily',
    rewardCoins: 10, penaltyCoins: 3, history: [], createdAt: day(1).getTime(),
    archived: false, reminderEnabled: false,
};
const check = (input = task, n = 2, config = offline) => markTaskDone(input, chars, user, config, day(n));
const settle = (input = task, n = 3) => runSettlementForTask(input, chars, user, offline, day(n));
const rows = (name: string) => requestResult(db.transaction(name).objectStore(name).getAll());

beforeAll(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    });
    db = await openDB();
});
beforeEach(async () => {
    const stores = ['tasks_v2', 'bank_data', 'bank_transactions', 'messages', 'assets'];
    const tx = db.transaction(stores, 'readwrite');
    for (const store of stores) tx.objectStore(store).clear();
    tx.objectStore('bank_data').put({ id: 'main_state', lastLoginDate: '2026-06-03', todaySpent: 5, shop: { name: '咖啡馆' } });
    tx.objectStore('assets').put({ id: 'mp_hwm_v1_c', data: { msgId: 9999 } });
    localStorage.setItem('mp_lastMsgId_c', '9999');
    await DB.saveTaskV2(task);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
});
afterAll(() => {
    db.close();
    vi.unstubAllGlobals();
});

it('两次并发打卡与聊天重放只记一次，保留原台词，提交后清理两处水位', async () => {
    vi.mocked(resilientFetch).mockResolvedValue({ ok: true } as Response);
    const results = await Promise.all([check(task, 2, model), check(task, 2, model)]);
    expect(results.map(r => r.coinDelta).sort()).toEqual([0, 10]);
    expect(results.flatMap(r => r.newEntries)).toMatchObject([{ reaction: '真棒' }]);
    const calls = vi.mocked(resilientFetch).mock.calls.length;
    expect(calls).toBe(1);
    expect(await check(task, 2, model)).toMatchObject({ coinDelta: 0, newEntries: [] });
    expect(resilientFetch).toHaveBeenCalledTimes(calls);
    expect(await rows('bank_transactions')).toMatchObject([{ id: 'task/a/2026-06-02', amount: 10, type: 'income' }]);
    expect(await DB.getBankState()).toMatchObject({ todaySpent: 5 });
    expect(await rows('messages')).toMatchObject([{ metadata: { deliveryId: 'task/a/2026-06-02', reaction: '真棒' } }]);
    expect(notifyRoleEvent).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('mp_lastMsgId_c')).toBeNull();
    expect(await rows('assets')).toEqual([]);
});

it('模型返回时已请假，旧打卡不覆盖，主动重新打卡仍可完成，之后不能重请假', async () => {
    vi.mocked(resilientFetch).mockImplementationOnce(async () => {
        await skipToday(task, day(2));
        return { ok: true } as Response;
    });
    const result = await check(task, 2, model);
    expect(result.updatedTask.history).toMatchObject([{ status: 'skipped' }]);
    expect(result.coinDelta).toBe(0);
    expect((await check(result.updatedTask)).coinDelta).toBe(10);
    expect((await skipToday(task, day(2))).history).toMatchObject([{ status: 'done' }]);
    expect((await check()).coinDelta).toBe(0);
    expect(await rows('messages')).toHaveLength(1);
});

it('历史缺失时仍尊重已结算日期，旧请求不重算已完成或归档的任务', async () => {
    await DB.saveTaskV2({ ...task, lastSettledDate: '2026-06-03' });
    expect((await check()).coinDelta).toBe(0);
    expect((await check(task, 3)).coinDelta).toBe(0);
    await DB.saveTaskV2({ ...task, history: [{ date: '2026-06-02', status: 'done', settledAt: 1 }] });
    expect((await check()).coinDelta).toBe(0);
    expect((await settle()).newEntries).toEqual([]);
    const archived = await archiveTaskManual(task);
    expect(archived.history).toHaveLength(1);
    expect((await check(task, 4)).updatedTask).toEqual(archived);
    expect((await settle(task, 5)).archived).toBe(false);
    expect(await rows('bank_transactions')).toEqual([]);
});

it('同名的两份任务独立结算，连续漏做逐日递增并封顶，重复批次不重扣', async () => {
    const other = { ...task, id: 'b', createdAt: day(4).getTime() };
    await DB.saveTaskV2(other);
    const results = await Promise.all([settle(task, 6), settle(task, 6), settle(other, 6)]);
    expect(results.reduce((sum, r) => sum + r.coinDelta, 0)).toBe(-30);
    const ledger = await rows('bank_transactions');
    expect(ledger.map(t => t.amount)).toEqual([3, 6, 9, 9, 3]);
    expect(ledger.every(t => t.type === 'expense')).toBe(true);
    expect(ledger.every(t => t.dateStr === '2026-06-06')).toBe(true);
    expect(await DB.getBankState()).toMatchObject({ lastLoginDate: '2026-06-03', todaySpent: 5, shop: { name: '咖啡馆' } });
    expect(await rows('messages')).toHaveLength(5);
});

it('每周按指定星期补算，跳过请假和非计划日，今天先打卡不丢旧账', async () => {
    const weekly: TaskV2 = { ...task, frequency: 'weekly', customDays: [2, 4, 6] };
    await DB.saveTaskV2(weekly);
    await skipToday(weekly, day(4));
    await check(weekly, 9);
    const result = await settle(weekly, 9);
    expect(result.newEntries.map(h => h.date)).toEqual(['2026-06-02', '2026-06-06']);
    expect(result.coinDelta).toBe(-9);
    expect((await settle(weekly, 9)).coinDelta).toBe(0);
    expect(result.updatedTask.history.map(h => h.status)).toEqual(['missed', 'skipped', 'missed', 'done']);
});

it('一次性任务只结算一个终态，兼容未归档的旧完成与已判超期历史', async () => {
    const once: TaskV2 = { ...task, type: 'oneshot', deadline: '2026-06-02T20:00' };
    await DB.saveTaskV2(once);
    expect(await settle(once)).toMatchObject({ archived: true, archiveReason: 'expired', coinDelta: -3 });
    expect((await check(once)).coinDelta).toBe(0);
    for (const status of ['done', 'missed'] as const) {
        const old = { ...once, id: status, history: [{ date: '2026-06-02', status, settledAt: 1 }] };
        await DB.saveTaskV2(old);
        expect((await check(old, 4)).coinDelta).toBe(0);
        expect((await settle(old, 5)).coinDelta).toBe(0);
    }
    expect(await rows('bank_transactions')).toHaveLength(1);
});

it('到期时监督人尚未接回，等角色到齐再结算，旧设备不能提前归档', async () => {
    const once: TaskV2 = { ...task, type: 'oneshot', deadline: '2026-06-02T20:00' };
    await DB.saveTaskV2(once);
    expect((await runSettlementForTask(once, [], user, offline, day(3))).archived).toBe(false);
    expect(await DB.getAllTaskV2()).toEqual([once]);
    expect(await rows('bank_transactions')).toEqual([]);
    expect(await settle(once, 4)).toMatchObject({ archived: true, coinDelta: -3 });
    expect((await settle(once, 5)).coinDelta).toBe(0);
    expect(await rows('bank_transactions')).toHaveLength(1);
});

it('缺少监督人时保留原规则，零奖励打卡只写一次消息', async () => {
    expect((await runSettlementForTask(task, [], user, offline, day(4))).newEntries).toEqual([]);
    await DB.saveTaskV2({ ...task, rewardCoins: 0 });
    await check();
    await check();
    expect(await rows('messages')).toHaveLength(1);
    expect(await rows('bank_transactions')).toHaveLength(0);
});

it('模型等待期间修改提醒与旧窗口编辑提醒都不能擦除打卡', async () => {
    vi.mocked(resilientFetch).mockImplementationOnce(async () => {
        await updateTaskSettings(task, { reminderEnabled: true, reminderTime: '19:00' });
        return { ok: true } as Response;
    });
    const result = await check(task, 2, model);
    expect(result.updatedTask.reminderTime).toBe('19:00');
    const edited = await updateTaskSettings(task, { reminderEnabled: true, reminderTime: '20:00' });
    expect(edited.history).toMatchObject([{ status: 'done', reaction: '真棒' }]);
    expect((await check(edited)).coinDelta).toBe(0);
    expect(await rows('bank_transactions')).toHaveLength(1);
});

it('消息写入后存钱罐提交失败，任务、流水、消息及水位一并回滚，重试只扣一笔', async () => {
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, value, key) {
        const req = put.call(this, value, key);
        if (this.name === 'bank_data') req.addEventListener('success', () => this.transaction.abort());
        return req;
    });
    await expect(runDailyCheck(chars, user, offline, day(3))).rejects.toThrow('部分契约未能结算');
    expect(await DB.getAllTaskV2()).toEqual([task]);
    expect(await rows('messages')).toEqual([]);
    expect(await rows('bank_transactions')).toEqual([]);
    expect(await DB.getBankState()).toMatchObject({ todaySpent: 5 });
    expect(await rows('assets')).toHaveLength(1);
    expect(localStorage.getItem('mp_lastMsgId_c')).toBe('9999');
    expect(notifyRoleEvent).not.toHaveBeenCalled();
    spy.mockRestore();
    expect((await settle()).coinDelta).toBe(-3);
    expect((await settle()).coinDelta).toBe(0);
    expect(await DB.getBankState()).toMatchObject({ todaySpent: 8 });
});

it('提议、任务与通知同进退，同一卡片并发确认只创建一份', async () => {
    const metadata = {
        ...task, type: 'recurring', frequency: 'daily', status: 'pending',
    } as const;
    const messageId = await DB.saveMessage({ charId: 'c', role: 'assistant', type: 'task_proposal', content: '', metadata });
    const card = (await DB.getMessageById(messageId))!;
    const id = taskForProposal(card);
    const confirm = () => createTask({ ...task, id }, user.name, undefined, undefined, { messageId, charId: 'c', metadata });;
    const add = IDBObjectStore.prototype.add;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function(this: IDBObjectStore, value, key) {
        if (this.name === 'messages') throw new Error('模拟消息写入失败');
        return add.call(this, value, key);
    });
    await expect(confirm()).rejects.toThrow('模拟消息写入失败');
    expect(await rows('messages')).toMatchObject([{ metadata: { status: 'pending' } }]);
    expect(await DB.getAllTaskV2()).toEqual([task]);
    spy.mockRestore();
    const [first, second] = await Promise.all([confirm(), confirm()]);
    expect(first).toEqual(second);
    expect(await dismissTaskProposal(messageId, 'c')).toBe(false);
    const completed = await check(first);
    expect(await createTask(first, user.name)).toEqual(completed.updatedTask);
    expect(await rows('messages')).toMatchObject([
        { metadata: { status: 'confirmed', taskId: first.id } },
        { metadata: { taskKind: 'created' } },
        { metadata: { taskKind: 'complete' } },
    ]);
    expect(await DB.getAllTaskV2()).toHaveLength(2);
});

it('同一份提议换了本机消息编号仍认作一份，另一次相同内容另算', async () => {
    const metadata = { ...task, proposalId: 'card1', type:'recurring', frequency:'daily', status:'pending' } as const;
    const card = { id: 5, timestamp: 123, charId: 'c', metadata };
    const id = taskForProposal(card);
    expect(taskForProposal({ ...card, id: 6 })).toBe(id);
    expect(taskForProposal({ ...card, metadata: { ...metadata, proposalId: 'card2' } })).not.toBe(id);
    expect(taskForProposal({ ...card, charId: 'd' })).not.toBe(id);
    const messageId = await DB.saveMessage({ charId: 'c', role: 'assistant', type: 'task_proposal', content: '', metadata });
    await DB.saveTaskV2({ ...task, id, history: [{ date: '2026-06-01', status:'done', settledAt: 1 }] });
    const submit = (title: string) => createTask({ ...task, title, id }, user.name, undefined, undefined, {messageId, charId:'c', metadata:{ ...metadata, title }});
    await expect(submit('另一个标题')).rejects.toThrow('已有不同设置');
    expect((await DB.getMessageById(messageId))?.metadata.status).toBe('pending');
    expect((await submit(task.title)).history).toHaveLength(1);
    expect(await rows('messages')).toHaveLength(1);
    expect(await DB.getAllTaskV2()).toHaveLength(2);
});

it('已拒绝的卡片不能从旧窗口再次确认', async () => {
    const metadata = { ...task, type:'recurring', frequency:'daily', status:'pending' } as const;
    const messageId = await DB.saveMessage({ charId: 'c', role: 'assistant', type: 'task_proposal', content: '', metadata });
    expect(await dismissTaskProposal(messageId, 'c')).toBe(true);
    await expect(createTask({ ...task, id: 'new' }, user.name, undefined, undefined, {messageId, charId:'c', metadata})).rejects.toThrow('失效');
    expect(await DB.getAllTaskV2()).toEqual([task]);
    expect(await rows('messages')).toMatchObject([{metadata:{status:'dismissed'}}]);
});

it('删除或手动归档发生在模型调用期间，不复活旧任务、不写流水', async () => {
    vi.mocked(resilientFetch).mockImplementationOnce(async () => {
        await archiveTaskManual(task);
        return { ok: true } as Response;
    });
    expect(await runSettlementForTask(task, chars, user, model, day(3))).toMatchObject({
        coinDelta: 0, updatedTask: { archived: true, archiveReason: 'manual' },
    });
    await DB.saveTaskV2(task);
    vi.mocked(resilientFetch).mockImplementationOnce(async () => {
        await DB.deleteTaskV2(task.id);
        return { ok: true } as Response;
    });
    await expect(check(task, 2, model)).rejects.toThrow('契约已删除');
    expect(await DB.getAllTaskV2()).toEqual([]);
    expect(await rows('bank_transactions')).toEqual([]);
    expect(await rows('messages')).toEqual([]);
});
