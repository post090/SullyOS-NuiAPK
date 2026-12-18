import { expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../types';
import { DB } from './db';
import { executeLifeDirectives, resolveLifeRecordCard } from './lifeRecords';
import { createReplyRun, publishReplyDisplay } from './chatReplyCancellation';

const actor = (id: string) => ({ id, name: id, lifeRecordEnabled: true } as CharacterProfile);
async function expense(id: string) {
    await executeLifeDirectives('[[LIFE:EXPENSE|42|' + id + ']]', actor(id), () => {});
    const [card] = await DB.getMessagesByCharId(id, true);
    const record = (await DB.getLifeRecordById(card.metadata.recordId))!;
    return { card, record, ledger: async () => (await DB.getAllTransactions()).find(t => t.id === record.bankTxId) };
}

it('缺少原记录的聊天副本不能确认或撤销，也不会伪造时间', async () => {
    const id = await DB.saveMessage({
        charId: 'other-device', type: 'life_card', role: 'assistant', content: '车票',
        metadata: { recordId: 'missing', module: 'expense', kind: 'expense', reviewStatus: 'active' },
    });
    const card = (await DB.getMessageById(id))!;
    for (const action of ['confirmed', 'rejected'] as const) {
        await expect(resolveLifeRecordCard(card, action)).rejects.toThrow('本机没有原记录');
        expect(await DB.getMessageById(id)).toEqual(card);
    }
});

it('写卡后任一项提交失败，卡片、代记与收支共同回滚', async () => {
    const original = IDBObjectStore.prototype.add;
    const fail = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...args) {
        const req = original.apply(this, args);
        if (this.name === 'bank_transactions') req.onsuccess = () => this.transaction.abort();
        return req;
    });
    const toast = vi.fn();
    try {
        await executeLifeDirectives('[[LIFE:INCOME|134|中途断开]]', actor('torn'), toast);
    } finally { fail.mockRestore(); }
    expect(toast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(await DB.getMessagesByCharId('torn', true)).toEqual([]);
    expect((await DB.getAllLifeRecords()).some(r => r.recordedBy === 'torn')).toBe(false);
    expect((await DB.getAllTransactions()).some(t => t.note === '中途断开')).toBe(false);
});

it('否决时消息写入失败，原流水、状态和一次性反馈不变', async () => {
    const { card, record, ledger } = await expense('保留三件');
    const original = IDBObjectStore.prototype.put;
    const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
        const req = original.apply(this, args);
        if (this.name === 'messages') req.onsuccess = () => this.transaction.abort();
        return req;
    });
    try { await expect(resolveLifeRecordCard(card, 'rejected')).rejects.toThrow(); }
    finally { fail.mockRestore(); }
    expect(await DB.getMessageById(card.id)).toEqual(card);
    expect(await DB.getLifeRecordById(record.id)).toEqual(record);
    expect(await ledger()).toBeDefined();
});

it('换角色、换卡和已确认后的迟到否决不会删除原流水', async () => {
    const { card, record, ledger } = await expense('换卡');
    for (const changed of [{ ...card, charId: 'other' }, { ...card, metadata: { ...card.metadata, recordId: 'other' } }]) {
        await expect(resolveLifeRecordCard(changed, 'rejected')).rejects.toThrow('卡片已变化');
    }
    const [first, later] = await Promise.allSettled([resolveLifeRecordCard(card, 'confirmed'), resolveLifeRecordCard(card, 'rejected')]);
    expect(first.status).toBe('fulfilled');
    expect(later.status).toBe('rejected');
    expect((await DB.getLifeRecordById(record.id))?.reviewStatus).toBe('confirmed');
    expect((await DB.getMessageById(card.id))?.metadata.reviewStatus).toBe('confirmed');
    expect(await ledger()).toBeDefined();
});

it('没有关联流水不能报已确认，另一条账也不能被当成原账撤下', async () => {
    const { card, record, ledger } = await expense('流水关联');
    const old = (await ledger())!;
    await DB.deleteTransaction(old.id);
    await expect(resolveLifeRecordCard(card, 'confirmed')).rejects.toThrow('本机没有对应流水');
    await DB.saveTransaction({ ...old, amount: 389 });
    await expect(resolveLifeRecordCard(card, 'rejected')).rejects.toThrow('流水已变化');
    expect((await ledger())?.amount).toBe(389);
    expect(await DB.getLifeRecordById(record.id)).toEqual(record);
});

it('生活记录删除期间遇到本人更正，保留新记录和账目', async () => {
    const { record, ledger } = await expense('手动更正');
    const first = (await ledger())!;
    await DB.editLifeTransaction(first, { ...first, amount: 73 }, record);
    const [card] = await DB.getMessagesByCharId('手动更正', true);
    await expect(resolveLifeRecordCard(card, 'rejected', record)).rejects.toThrow('原记录已变化');
    await expect(DB.deleteLifeRecord(record.id, record)).rejects.toThrow('记录已变化');
    expect((await ledger())?.amount).toBe(73);
    const latest = (await DB.getLifeRecordById(record.id))!;
    await DB.deleteLifeRecord(record.id, latest);
    expect(await ledger()).toBeUndefined();
    expect(await DB.getLifeRecordById(record.id)).toBeNull();
});

it.each(['未出现', '已显示', '已改过'])('停止回复，处理%s的代记卡', async state => {
    const id = '停止' + state;
    publishReplyDisplay(id, [], []);
    const run = createReplyRun(id);
    await executeLifeDirectives('[[LIFE:EXPENSE|83|' + id + ']]', actor(id), () => {}, undefined, undefined, run);
    const [card] = await DB.getMessagesByCharId(id, true);
    const record = (await DB.getLifeRecordById(card.metadata.recordId))!;
    if (state === '已显示') publishReplyDisplay(id, [card.id], []);
    if (state === '已改过') await DB.saveLifeRecord({ ...record, note: '手工补充' });
    run.stop();
    await run.settle();
    const keep = state !== '未出现';
    expect(Boolean(await DB.getMessageById(card.id))).toBe(keep);
    expect(Boolean(await DB.getLifeRecordById(record.id))).toBe(keep);
    expect((await DB.getAllTransactions()).some(t => t.id === record.bankTxId)).toBe(keep);
    if (keep) {
        await DB.deleteMessage(card.id);
        expect(await DB.getLifeRecordById(record.id)).toBeTruthy();
        expect((await DB.getAllTransactions()).some(t => t.id === record.bankTxId)).toBe(true);
    }
});
