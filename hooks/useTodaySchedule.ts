import { useEffect, useState } from 'react';
import type { CharacterProfile, DailySchedule } from '../types';
import { CONTRACT_APPOINTMENTS_CHANGED } from '../utils/contractAppointments';
import { getDailyScheduleForChar } from '../utils/dailySchedule';
import { DAILY_SCHEDULE_SAVED } from '../utils/scheduleEvents';
import { resolveCharTimeZone } from '../utils/timezone';
import { INVITATIONS_CHANGED } from '../utils/voyage/letter';
import { getVoyageDailySchedule } from '../utils/voyage/life';
import { useLocalDateKey } from './useLocalDateKey';

type ReadResult = { key: string; schedule: DailySchedule | null; status: 'ready' | 'error' };

export function observeTodaySchedule(id: string, read: () => void) {
    const refresh = () => { if (!document.hidden) read(); };
    const onChange = (event: Event) => {
        const { charId, charIds } = (event as CustomEvent<{ charId?: string; charIds?: string[] }>).detail;
        if (charId === id || charIds?.includes(id)) refresh();
    };
    const events = [DAILY_SCHEDULE_SAVED, CONTRACT_APPOINTMENTS_CHANGED, INVITATIONS_CHANGED];
    for (const event of events) window.addEventListener(event, onChange);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
        for (const event of events) window.removeEventListener(event, onChange);
        window.removeEventListener('focus', refresh);
        document.removeEventListener('visibilitychange', refresh);
    };
}

export function useTodaySchedule(char: CharacterProfile | null | undefined, visible: boolean, voyageOnly = false, expanded = false) {
    const id = char?.id;
    const customTimezoneEnabled = char?.customTimezoneEnabled;
    const customTimezone = char?.customTimezone;
    const zone = resolveCharTimeZone(char);
    const day = useLocalDateKey(zone);
    const key = JSON.stringify([id,zone,day,voyageOnly]);
    const [revision, setRevision] = useState(0);
    const [loaded, setLoaded] = useState<ReadResult | null>(null);
    const current = visible && loaded?.key === key ? loaded : null;

    useEffect(() => {
        if (!id || !visible) {
            setLoaded(null);
            return;
        }
        let version = 0;
        const read = async () => {
            const request = ++version;
            try {
                const schedule = voyageOnly ? await getVoyageDailySchedule(id)
                    : await getDailyScheduleForChar({ id, customTimezoneEnabled, customTimezone });
                if (request === version) setLoaded({ key, schedule, status: 'ready' });
            } catch (error) {
                if (request !== version) return;
                console.warn('日程读取失败', error);
                setLoaded({ key, schedule: null, status: 'error' });
            }
        };
        const unsubscribe = observeTodaySchedule(id, read);
        void read();
        return () => {
            version++;
            unsubscribe();
        };
    }, [id, key, customTimezoneEnabled, customTimezone, visible, voyageOnly, expanded, revision]);

    return { key, day, current, reload: () => setRevision(n => n + 1) };
}
