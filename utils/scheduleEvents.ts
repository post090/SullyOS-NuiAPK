export const DAILY_SCHEDULE_SAVED = 'sully-daily-schedule-saved';

/** 普通写入和串门联合写入共用。只在事务提交后发送，不携带日程正文。 */
export function notifyDailyScheduleSaved(charId: string) {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(DAILY_SCHEDULE_SAVED, { detail: { charId } }));
    }
}
