/** 只同步当前用户今天尚未到点的本地任务提醒。 */
import { Capacitor } from '@capacitor/core';
import { LocalNotifications, type LocalNotificationSchema } from '@capacitor/local-notifications';
import { DB } from './db';
import type { TaskV2 } from '../types';
import { isScheduledDay, toLocalDateStr, taskReminderError } from './taskScheduler';
import { SESSION_SPACE_ID } from './userSpaces';
import { findCharacterSpace } from './userSpaceNavigation';

const NOTIF_SOURCE = 'task-reminder';

// 聊天通知使用低 30 位。任务使用正整数的另一半，仍须避开实际占用的编号。
function allocateId(taskId: string, occupied: Set<number>): number {
    const key = `${SESSION_SPACE_ID}:${taskId}`;
    let h = 0;
    for (let i = 0; i < key.length; i++) {
        h = ((h << 5) - h + key.charCodeAt(i)) | 0;
    }
    let id = 0x40000000 | (h & 0x3fffffff);
    while (occupied.has(id)) id = id === 0x7fffffff ? 0x40000000 : id + 1;
    occupied.add(id);
    return id;
}

/**
 * 把 "HH:mm" + 今天日期 组合成今天的 Date（已过则返回 null）。
 */
function todayAtTime(hhmm: string, now: Date): Date | null {
    const [hours, minutes] = hhmm.split(':').map(Number);
    const d = new Date(now);
    d.setHours(hours, minutes, 0, 0);
    return d > now && d.getHours() === hours && d.getMinutes() === minutes ? d : null;
}

/** 该任务今天是否需要提醒（recurring 按周期，oneshot 按截止日）。 */
function shouldRemindToday(task: TaskV2, now: Date): boolean {
    if (!task.reminderEnabled || taskReminderError(task)) return false;
    if (task.archived) return false;
    if (task.type === 'recurring') return isScheduledDay(task, now);
    if (task.type === 'oneshot' && task.deadline) {
        // 一次性任务截止当天才提醒（截止前最后冲刺）
        const dl = new Date(task.deadline);
        return toLocalDateStr(dl) === toLocalDateStr(now);
    }
    return false;
}

/** 今天已经打卡 / 请假的任务不需要再提醒。 */
function alreadySettledToday(task: TaskV2, now: Date): boolean {
    const todayStr = toLocalDateStr(now);
    return task.history.some(h => h.date === todayStr || (task.type === 'oneshot' && h.status !== 'skipped'));
}

type ReminderExtra = Record<string, unknown> | undefined;

export function localNotificationTarget(extra: ReminderExtra) {
    if (extra?.source !== NOTIF_SOURCE && extra?.source !== 'proactive-chat' && extra?.source !== 'scheduled-message') return;
    const { charId, spaceId } = extra;
    if (typeof charId !== 'string' || !charId) return;
    if (spaceId !== undefined && (typeof spaceId !== 'string' || !spaceId)) return;
    return { charId, spaceId };
}

type SyncResult = { scheduled: number; cancelled: number };
let latest = 0;
let previous: Promise<SyncResult> | undefined;

// 原生写入不能中断。等它完成再读 pending，排队期间被取代的刷新不用读库。
export function syncTaskReminders(now?: Date): Promise<SyncResult> {
    const revision = ++latest;
    const run = () => reconcile(revision, now);
    previous = previous ? previous.then(run, run) : run();
    return previous;
}

async function reconcile(revision: number, fixedNow?: Date): Promise<SyncResult> {
    const result = { scheduled: 0, cancelled: 0 };
    if (revision !== latest || !Capacitor.isNativePlatform()) return result;
    if ((await LocalNotifications.checkPermissions()).display !== 'granted') return result;

    const [tasks, { notifications: pending }] = await Promise.all([
        DB.getAllTaskV2(), LocalNotifications.getPending(),
    ]);
    if (revision !== latest) return result;

    const occupied = new Set(pending.map(n => n.id));
    const owned = [];
    const legacyOwners = new Map<string, string | undefined>();
    for (const n of pending) {
        const extra: ReminderExtra = n.extra;
        if (extra?.source !== NOTIF_SOURCE || typeof extra.taskId !== 'string') continue;
        let owner = extra.spaceId;
        if (owner === undefined) {
            const charId = localNotificationTarget(extra)?.charId;
            if (!charId) continue;
            if (!legacyOwners.has(charId)) {
                legacyOwners.set(charId, (await findCharacterSpace(charId, undefined, 'skip')) ?? undefined);
            }
            owner = legacyOwners.get(charId);
        }
        if (owner === SESSION_SPACE_ID) owned.push(n);
    }

    const now = fixedNow ?? new Date();
    const wanted = new Map<string, { title: string; body: string; charId: string; at: Date }>();
    const names = new Map<string, string | undefined>();
    for (const task of tasks) {
        if (!shouldRemindToday(task, now) || alreadySettledToday(task, now)) continue;
        const at = todayAtTime(task.reminderTime!, now);
        if (!at) continue;
        const charId = task.supervisorId;
        if (charId && !names.has(charId)) {
            names.set(charId, (await DB.getCharacter(charId))?.name);
        }
        wanted.set(task.id, {
            title: names.get(charId) || task.title,
            body: `该做「${task.title}」了`,
            charId, at,
        });
    }

    const cancel = [];
    for (const { id, extra, title, body, schedule } of owned) {
        const next = wanted.get(extra.taskId);
        if (next && extra.spaceId === SESSION_SPACE_ID && extra.charId === next.charId
            && extra.at === next.at.getTime() && !schedule?.repeats
            && title === next.title && body === next.body) {
            wanted.delete(extra.taskId);
        } else {
            cancel.push({ id });
            occupied.delete(id);
        }
    }
    if (revision !== latest) return result;
    if (cancel.length) {
        await LocalNotifications.cancel({ notifications: cancel });
        result.cancelled = cancel.length;
    }
    if (revision !== latest) return result;
    const cutoff = fixedNow ?? new Date();
    const notifications: LocalNotificationSchema[] = [];
    for (const [taskId, { title, body, charId, at }] of wanted) {
        if (at <= cutoff) continue;
        notifications.push({
            id: allocateId(taskId, occupied),
            title, body,
            schedule: { at },
            smallIcon: 'ic_stat_icon_config_sample',
            // Android 插件 6.1.3 的 pending.schedule.at 来自 Java Date，时区缩写不可靠。
            extra: { source: NOTIF_SOURCE, spaceId: SESSION_SPACE_ID, taskId, charId, at: at.getTime() },
        });
    }
    if (notifications.length) {
        await LocalNotifications.schedule({ notifications });
        result.scheduled = notifications.length;
    }
    return result;
}
