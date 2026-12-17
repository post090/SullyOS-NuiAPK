import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB, openDB } from './db';

afterEach(() => vi.restoreAllMocks());

describe('通知前必须确认消息/定时任务已提交', () => {
    it('一次队列读取找出所有到期角色和最近的未来时间，空队列没有到期角色', async () => {
        const future = Date.now() + 600_000;
        await DB.saveScheduledMessage({ id: 'plan-past', charId: 'past', content: '到了', dueAt: 1, createdAt: 1 });
        await DB.saveScheduledMessage({ id: 'plan-future', charId: 'future', content: '稍后', dueAt: future, createdAt: 1 });
        try {
            expect(await DB.getScheduledDeliveryPlan()).toEqual({ dueCharacters: new Set(['past']), nextDueAt: future });
        } finally {
            await DB.deleteScheduledMessage('plan-past');
            await DB.deleteScheduledMessage('plan-future');
        }
        expect(await DB.getScheduledDeliveryPlan()).toEqual({ dueCharacters: new Set(), nextDueAt: Infinity });
    });
    it('两个窗口同时投递只入库一次，按到点顺序呈现，迟来的队列副本不重复提醒', async () => {
        const charId = 'schedule-race';
        const later = { id: 'a-later', charId, content: '回家', dueAt: 2, createdAt: 1 };
        const earlier = { ...later, id: 'z-earlier', content: '出门', dueAt: 1 };
        const future = { ...later, id: 'future', dueAt: Date.now() + 600_000 };
        const other = { ...later, id: 'other', charId: 'other' };
        for (const item of [later, earlier, future, other]) await DB.saveScheduledMessage(item);
        try {
            const runs = await Promise.all([DB.deliverDueScheduledMessages(charId), DB.deliverDueScheduledMessages(charId)]);
            expect(runs.map(run => run.length).sort()).toEqual([0, 2]);
            expect(runs.flat()).toEqual([earlier, later]);
            expect(await DB.getDueScheduledMessages(other.charId)).toEqual([other]);
            expect((await DB.getScheduledDeliveryPlan()).nextDueAt).toBe(future.dueAt);
            await DB.saveScheduledMessage(earlier);
            expect(await DB.deliverDueScheduledMessages(charId)).toEqual([]);
            expect(await DB.getDueScheduledMessages(charId)).toEqual([]);
            const saved = await DB.getMessagesByCharId(charId, true);
            expect(saved.map(m => [m.content, m.metadata?.deliveryId])).toEqual([
                ['出门', 'scheduled/z-earlier'], ['回家', 'scheduled/a-later'],
            ]);
        } finally {
            for (const item of [later, earlier, future, other]) await DB.deleteScheduledMessage(item.id);
        }
    });

    it('移出队列时中断，聊天和待发列表一起回滚，恢复后只送一次', async () => {
        const charId = 'schedule-crash';
        const item = { id: 'crash', charId, content: '出门啦', dueAt: 1, createdAt: 1 };
        await DB.saveScheduledMessage(item);
        const remove = IDBObjectStore.prototype.delete;
        const spy = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
            const request = remove.call(this, key);
            if (this.name === 'scheduled_messages') request.addEventListener('success', () => this.transaction.abort());
            return request;
        });
        await expect(DB.deliverDueScheduledMessages(charId)).rejects.toThrow();
        spy.mockRestore();
        expect(await DB.getMessagesByCharId(charId, true)).toEqual([]);
        expect(await DB.getDueScheduledMessages(charId)).toEqual([item]);
        expect(await DB.deliverDueScheduledMessages(charId)).toEqual([item]);
        expect(await DB.getMessagesByCharId(charId, true)).toHaveLength(1);
    });

    it('定时任务写入事务中止时不能报告成功', async () => {
        await openDB();
        const originalPut = IDBObjectStore.prototype.put;
        vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: any[]) {
            const request = (originalPut as any).apply(this, args) as IDBRequest;
            this.transaction.abort();
            return request;
        });
        await expect(DB.saveScheduledMessage({
            id: 'failed-schedule', charId: 'schedule-abort', content: '该出门了', dueAt: 1, createdAt: 1,
        })).rejects.toBeTruthy();
        expect(await DB.getDueScheduledMessages('schedule-abort')).toEqual([]);
    });

    it('消息 add 成功但事务随后中止时，不能让调用方发出成功通知', async () => {
        await openDB();
        const originalAdd = IDBObjectStore.prototype.add;
        vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...args: any[]) {
            const request = (originalAdd as any).apply(this, args) as IDBRequest;
            request.addEventListener('success', () => this.transaction.abort());
            return request;
        });
        await expect(DB.saveMessage({
            charId: 'message-abort', role: 'assistant', type: 'text', content: '晚安',
        })).rejects.toBeTruthy();
        expect(await DB.getMessagesByCharId('message-abort', true)).toEqual([]);
    });

    it('任务与消息成功提交后能读到，删除任务也等提交完成', async () => {
        await DB.saveScheduledMessage({ id: 'saved-schedule', charId: 'schedule-ok', content: '到了', dueAt: 1, createdAt: 1 });
        expect(await DB.getDueScheduledMessages('schedule-ok')).toHaveLength(1);
        const id = await DB.saveMessage({ charId: 'schedule-ok', role: 'assistant', type: 'text', content: '到了' });
        expect((await DB.getMessagesByCharId('schedule-ok', true))[0].id).toBe(id);
        await DB.deleteScheduledMessage('saved-schedule');
        expect(await DB.getDueScheduledMessages('schedule-ok')).toEqual([]);
    });
});
