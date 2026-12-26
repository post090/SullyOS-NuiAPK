import type { DailySchedule } from '../types';

// 云端评估可能次日才回到手机。只标记模型看到的安排，剧场、封面更新不改变这一版。
export function planKey(schedule: DailySchedule | null | undefined): string {
    if (!schedule) return 'empty';
    const visible = JSON.stringify([schedule.id, schedule.generatedAt, schedule.voyage?.letterId,
        schedule.slots.map(s => [s.startTime, s.activity, s.description, s.emoji, s.location, s.homePosition, s.contractSourceId, s.voyageStopIndex])]);
    let hash = 2166136261;
    for (let i = 0; i < visible.length; i++) hash = Math.imul(hash ^ visible.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
}

export class ScheduleChangedError extends Error {
    constructor() { super('等待期间日程已被修改，未覆盖最新安排'); }
}

export function assertCurrentSchedule(current: DailySchedule | undefined, expected: string) {
    if (planKey(current) !== expected) throw new ScheduleChangedError();
}
