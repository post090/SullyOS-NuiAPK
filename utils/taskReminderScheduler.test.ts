import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CancelOptions, ScheduleOptions, PendingLocalNotificationSchema } from '@capacitor/local-notifications';
import type { TaskV2 } from '../types';
import { localNotificationTarget, syncTaskReminders } from './taskReminderScheduler';

const mock = vi.hoisted(() => ({
    native: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(),
    getPending: vi.fn(), cancel: vi.fn(), schedule: vi.fn(),
    getAllTaskV2: vi.fn(), getCharacter: vi.fn(), findCharacterSpace: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: mock.native } }));
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: mock }));
vi.mock('./db', () => ({ DB: mock }));
vi.mock('./userSpaces', () => ({ SESSION_SPACE_ID: 'u_a' }));
vi.mock('./userSpaceNavigation', () => ({ findCharacterSpace: mock.findCharacterSpace }));

const now = new Date(2026, 11, 18, 8);
const task: TaskV2 = {
    id: 't', title: '给纸花浇水', supervisorId: 'a', type: 'recurring', frequency: 'daily',
    history: [], rewardCoins: 1, penaltyCoins: 0, reminderEnabled: true, reminderTime: '20:00',
    archived: false, createdAt: now.getTime(),
};
const legacy = { source: 'task-reminder', taskId: 't', charId: 'a' };
const scoped = { ...legacy, spaceId: 'u_a' };
let pending: PendingLocalNotificationSchema[];

beforeEach(() => {
    vi.resetAllMocks();
    pending = [];
    mock.native.mockReturnValue(true);
    mock.checkPermissions.mockResolvedValue({ display: 'granted' });
    const owners = new Map([['a', 'u_a'], ['b', 'u_b']]);
    mock.findCharacterSpace.mockImplementation(async (id: string) => owners.get(id) ?? null);
    mock.getAllTaskV2.mockResolvedValue([task]);
    mock.getCharacter.mockResolvedValue({ name: '纸鹤' });
    mock.getPending.mockImplementation(async () => ({ notifications: pending.slice() }));
    mock.cancel.mockImplementation(async ({ notifications }: CancelOptions) => {
        pending = pending.filter(n => !notifications.some(c => c.id === n.id));
    });
    mock.schedule.mockImplementation(async ({ notifications }: ScheduleOptions) => {
        pending.push(...notifications);
        return { notifications: notifications.map(({ id }) => ({ id })) };
    });
});
afterEach(() => { vi.useRealTimers(); });

it('删空任务后只撤本空间的提醒，包括能确认角色归属的老通知', async () => {
    mock.getAllTaskV2.mockResolvedValue([]);
    pending = [
        scoped, legacy, { ...scoped, spaceId: 'u_b' }, { ...legacy, charId: 'b' },
        { ...legacy, charId: 'missing' }, { ...scoped, source: 'proactive-chat' }, undefined,
    ].map((extra, i) => ({ id: i + 1, title: '', body: '', extra }));
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 0, cancelled: 2 });
    expect(pending.map(n => n.id)).toEqual([3, 4, 5, 6, 7]);
    expect(mock.getCharacter).not.toHaveBeenCalled();
    expect(mock.schedule).not.toHaveBeenCalled();
});

it('迁移老通知后同日刷新不重复，改时间只替换变化的一条', async () => {
    pending = [{ id: 5, title: '', body: '', extra: legacy }];
    const second = { ...task, id: 'other' };
    mock.getAllTaskV2.mockResolvedValue([task, second]);
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 2, cancelled: 1 });
    expect(pending[0].extra).toEqual({ ...scoped, at: new Date(2026, 11, 18, 20).getTime() });
    mock.getPending.mockResolvedValueOnce({ notifications: pending.map(n => ({
        ...n, schedule: { at: 'Fri Dec 18 20:00:00 CST 2026', repeats: false },
    })) });
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 0, cancelled: 0 });
    const unchanged = pending[1];
    mock.getAllTaskV2.mockResolvedValue([{ ...task, reminderTime: '9:05' }, second]);
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 1, cancelled: 1 });
    expect(pending[0]).toBe(unchanged);
    expect(pending[1].schedule?.at).toEqual(new Date(2026, 11, 18, 9, 5));
});

const ineligible: Partial<TaskV2>[] = [
    { reminderEnabled: false }, { archived: true }, { reminderTime: '08:00' },
    { reminderTime: '07:59' }, { reminderTime: '24:00' }, { reminderTime: '12:60' },
    { history: [{ date: '2026-12-18', status: 'done', settledAt: now.getTime() }] },
    { history: [{ date: '2026-12-18', status: 'skipped', settledAt: now.getTime() }] },
    { frequency: 'custom', customDays: [0] }, { frequency: 'monthly', monthlyDay: 19 },
    { type: 'oneshot', deadline: '2026-12-19T21:00' },
    { type: 'oneshot', deadline: '2026-12-18T19:59' },
    { type: 'oneshot', deadline: '2026-12-18T23:00', history:[{date:'2026-12-17',status:'done',settledAt:1}] },
    { history:[{date:'2026-12-18',status:'missed',settledAt:1}] },
];
it.each(ineligible)('不再符合今天提醒条件时撤销原通知 %o', async patch => {
    await syncTaskReminders(now);
    mock.getAllTaskV2.mockResolvedValue([{ ...task, ...patch }]);
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 0, cancelled: 1 });
    expect(pending).toEqual([]);
});

it('提醒时间与截止时刻相同时照常提醒',async()=>{
    mock.getAllTaskV2.mockResolvedValue([{ ...task, type:'oneshot',deadline:'2026-12-18T20:00' }]);
    await syncTaskReminders(now);
    expect(pending[0]?.schedule?.at).toEqual(new Date(2026,11,18,20));
});

it('重复任务和截止日任务按设备时间排，避开其他用户和同批哈希冲突', async () => {
    const first = { ...task, id: 'Aa', frequency: 'weekly', customDays: [now.getDay()] };
    mock.getAllTaskV2.mockResolvedValue([first]);
    await syncTaskReminders(now);
    const foreign = { ...pending[0], extra: { ...pending[0].extra, spaceId: 'u_b' } };
    pending = [foreign];
    mock.getAllTaskV2.mockResolvedValue([first, { ...task, id: 'BB', type: 'oneshot', deadline: '2026-12-18T23:00' }]);
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 2, cancelled: 0 });
    expect(new Set(pending.map(n => n.id)).size).toBe(3);
    expect(pending[0]).toBe(foreign);
});

it('撤销失败时不叠排，下一次刷新能继续', async () => {
    pending = [{ id: 7, title: '', body: '', extra: scoped }];
    mock.cancel.mockRejectedValueOnce(new Error('cancel failed'));
    await expect(syncTaskReminders(now)).rejects.toThrow('cancel failed');
    expect(mock.schedule).not.toHaveBeenCalled();
    expect(await syncTaskReminders(now)).toEqual({ scheduled: 1, cancelled: 1 });
});

it('原生撤销期间的新刷新取代旧排程，删空后不会重新写回', async () => {
    pending = [{ id: 7, title: '', body: '', extra: scoped }];
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const cancelling = new Promise<void>(resolve => { started = resolve; });
    mock.cancel.mockImplementationOnce(async () => {
        started();
        await paused;
        pending = [];
    });
    const old = syncTaskReminders(now);
    await cancelling;
    mock.getAllTaskV2.mockResolvedValue([]);
    const latest = syncTaskReminders(now);
    release();
    await Promise.all([old, latest]);
    expect(mock.schedule).not.toHaveBeenCalled();
    expect(mock.cancel).toHaveBeenCalledTimes(1);
    expect(pending).toEqual([]);
});

it('已经交给原生的旧排程完成后，再对照最新任务改时间', async () => {
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const scheduling = new Promise<void>(resolve => { started = resolve; });
    mock.schedule.mockImplementationOnce(async ({ notifications }: ScheduleOptions) => {
        started();
        await paused;
        pending.push(...notifications);
        return { notifications };
    });
    const old = syncTaskReminders(now);
    await scheduling;
    mock.getAllTaskV2.mockResolvedValue([{ ...task, reminderTime: '21:00' }]);
    const latest = syncTaskReminders(now);
    release();
    await Promise.all([old, latest]);
    expect(pending).toHaveLength(1);
    expect(pending[0].schedule?.at).toEqual(new Date(2026, 11, 18, 21));
});

it('撤销期间过了提醒时刻，不再排入系统', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    pending = [{ id: 7, title: '', body: '', extra: scoped }];
    mock.cancel.mockImplementationOnce(async () => { vi.setSystemTime(new Date(2026, 11, 18, 20)); });
    await syncTaskReminders();
    expect(mock.schedule).not.toHaveBeenCalled();
});

it('未授权和网页端不主动申请权限，也不动排程', async () => {
    mock.native.mockReturnValueOnce(false);
    await syncTaskReminders(now);
    mock.checkPermissions.mockResolvedValue({ display: 'denied' });
    await syncTaskReminders(now);
    expect(mock.checkPermissions).toHaveBeenCalledTimes(1);
    expect(mock.requestPermissions).not.toHaveBeenCalled();
    expect(mock.getPending).not.toHaveBeenCalled();
    expect(mock.cancel).not.toHaveBeenCalled();
    expect(mock.schedule).not.toHaveBeenCalled();
});

it('点击新通知带上空间，旧通知只带角色，格式错误或其他来源不能路由', () => {
    expect(localNotificationTarget(legacy)).toEqual({ charId: 'a' });
    expect(localNotificationTarget({ ...scoped, charId: 'b', spaceId: 'u_b' })).toEqual({ charId: 'b', spaceId: 'u_b' });
    expect(localNotificationTarget({ ...scoped, source: 'proactive-chat' })).toEqual({ charId: 'a', spaceId: 'u_a' });
    expect(localNotificationTarget({ ...scoped, source: 'scheduled-message' })).toEqual({ charId: 'a', spaceId: 'u_a' });
    expect(localNotificationTarget({ ...legacy, spaceId: null })).toBeUndefined();
    expect(localNotificationTarget({ ...scoped, source: 'unknown' })).toBeUndefined();
    expect(localNotificationTarget({ ...scoped, charId: '' })).toBeUndefined();
});
