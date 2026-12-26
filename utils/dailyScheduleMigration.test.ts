import { afterEach, expect, it, vi } from 'vitest';
import type { DailySchedule } from '../types';
import { DB } from './db';
import { getLocalDailySchedule } from './dailySchedule';
import * as events from './scheduleEvents';

const at = new Date('2026-12-16T16:30:00Z');
const today = '2026-12-17';
const oldDate = '2026-12-16';
const read = (id: string) => getLocalDailySchedule(id, at, 'Asia/Tokyo');
const record = (charId: string, date = oldDate, activity = '留在家里'): DailySchedule => ({
    id: charId + '_' + date, charId, date, generatedAt: at.getTime(),
    slots: [{ startTime:'09:00', activity }], coverImage: '',
});

afterEach(() => { vi.restoreAllMocks(); });

it('两个桌面组件同时迁移旧日程，只提交和通知一次，保留清空的头图', async () => {
    const id = 'move-once';
    await DB.saveDailySchedule(record(id));
    const saved = vi.spyOn(events, 'notifyDailyScheduleSaved');
    const results = await Promise.all([read(id), read(id)]);
    const expected = record(id, today);
    expect(results).toEqual([expected, expected]);
    expect(await DB.getDailySchedule(id, today)).toEqual(expected);
    expect(await DB.getDailySchedule(id, oldDate)).toBeNull();
    expect(saved.mock.calls).toEqual([[id]]);
});

it('读到旧日期后用户生成了新安排，迁移不能覆盖或删除新记录', async () => {
    const id = 'move-race';
    await DB.saveDailySchedule(record(id));
    const fresh = record(id, today, '散步');
    const move = DB.rekeyDailySchedule;
    vi.spyOn(DB, 'rekeyDailySchedule').mockImplementationOnce(async (...args) => {
        await DB.saveDailySchedule(fresh);
        return move(...args);
    });
    expect(await read(id)).toEqual(fresh);
    expect(await DB.getDailySchedule(id, today)).toEqual(fresh);
    expect(await DB.getDailySchedule(id, oldDate)).toEqual(record(id));
});

it('旧记录已删除时不复活，已手改时搬动最新内容', async () => {
    const id = 'move-edits';
    const move = DB.rekeyDailySchedule;
    await DB.saveDailySchedule(record(id));
    vi.spyOn(DB, 'rekeyDailySchedule').mockImplementationOnce(async (...args) => {
        await DB.deleteDailySchedule(id, oldDate);
        return move(...args);
    }).mockImplementationOnce(async (...args) => {
        await DB.saveDailySchedule(record(id, oldDate, '临时出门'));
        return move(...args);
    });
    expect(await read(id)).toBeNull();
    expect(await DB.getDailySchedule(id, today)).toBeNull();
    await DB.saveDailySchedule(record(id));
    expect(await read(id)).toEqual(record(id, today, '临时出门'));
    expect(await DB.getDailySchedule(id, oldDate)).toBeNull();
});

it('目标日期已有另一时区的历史，只投影今天的安排，不改写任意一条', async () => {
    const id = 'move-history';
    const history = { ...record(id, today, '昨日聚会'), generatedAt: at.getTime() - 86400000 };
    await DB.saveDailySchedule(history);
    await DB.saveDailySchedule(record(id));
    expect(await read(id)).toEqual(record(id, today));
    expect(await DB.getDailySchedule(id, today)).toEqual(history);
    expect(await DB.getDailySchedule(id, oldDate)).toEqual(record(id));
});

it('两个改动竞争写库时后到的旧快照不能覆盖先提交的版本', async()=>{
    const before=record('change-race',today);
    await DB.saveDailySchedule(before);
    const next=record('change-race',today,'刚改过的安排');
    const stale={...before,coverImage:'blobref:old'};
    const results=await Promise.allSettled([DB.saveDailySchedule(next,before),DB.saveDailySchedule(stale,before)]);
    expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected']);
    expect((results.find(r=>r.status==='rejected') as PromiseRejectedResult).reason.message).toContain('等待期间日程已被修改');
    expect(await DB.getDailySchedule(before.charId,today)).toEqual(results[0].status === 'fulfilled' ? next : stale);
    await DB.deleteDailySchedule(before.charId,today);
    await expect(DB.saveDailySchedule(stale,before)).rejects.toThrow('等待期间日程已被修改');
    expect(await DB.getDailySchedule(before.charId,today)).toBeNull();
});

it('核对修改以真实日程为准，固定约定下的活动不丢失',async()=>{
    const before=record('contract-edit',today);
    await DB.saveDailySchedule(before);
    const projection={...before,slots:[{startTime:'09:00',activity:'约好出去',contractSourceId:'fixed',contractReplacedSlots:before.slots}]};
    await DB.saveDailySchedule({...projection,coverImage:'blobref:new'},projection);
    expect(await DB.getDailySchedule(before.charId,today)).toEqual({...before,coverImage:'blobref:new'});
});
