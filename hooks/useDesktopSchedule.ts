import { useEffect, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID, type CharacterProfile, type DailySchedule } from '../types';
import { CONTRACT_APPOINTMENTS_CHANGED } from '../utils/contractAppointments';
import { getDailyScheduleForChar } from '../utils/dailySchedule';
import { DAILY_SCHEDULE_SAVED } from '../utils/scheduleEvents';
import { isScheduleFeatureOn, isScheduleGeneratingFor, isScheduleRetryBackedOff, subscribeScheduleGenerating } from '../utils/scheduleGenerator';
import { resolveCharTimeZone } from '../utils/timezone';
import { INVITATIONS_CHANGED } from '../utils/voyage/letter';
import { useLocalDateKey } from './useLocalDateKey';

type ReadResult = { key: string; schedule: DailySchedule | null; status: 'ready' | 'error' };

/** 桌面在其他 App 下保持挂载。回到桌面再读，显示期间只跟随该角色的变动。 */
export function useDesktopSchedule(char: CharacterProfile | null) {
    const { activeApp, isDataLoaded } = useOS();
    const id = char?.id;
    const customTimezoneEnabled = char?.customTimezoneEnabled;
    const customTimezone = char?.customTimezone;
    const zone = resolveCharTimeZone(char);
    const day = useLocalDateKey(zone);
    const key = `${id}|${zone}|${day}`;
    const [loaded, setLoaded] = useState<ReadResult | null>(null);
    const visible = activeApp === AppID.Launcher;
    const current = loaded?.key === key ? loaded : null;
    const [generation, setGeneration] = useState<{ key: string; label?: string }>();
    const watchGeneration = visible && current?.status === 'ready' && !current.schedule && isScheduleFeatureOn(char);

    useEffect(() => {
        if (!watchGeneration || !id) return;
        const update = () => {
            const label = isScheduleGeneratingFor(id) ? '正在生成日程'
                : isScheduleRetryBackedOff(id, day) ? '日程生成失败' : undefined;
            setGeneration({ key, label });
        };
        update();
        return subscribeScheduleGenerating(update);
    }, [watchGeneration, id, key, day]);

    useEffect(() => {
        if (!id || !visible || !isDataLoaded) {
            setLoaded(null);
            return;
        }
        let version = 0;
        const read = async () => {
            const request = ++version;
            try {
                const schedule = await getDailyScheduleForChar({ id, customTimezoneEnabled, customTimezone });
                if (request === version) setLoaded({ key, schedule, status: 'ready' });
            } catch (error) {
                if (request !== version) return;
                console.warn('桌面日程读取失败', error);
                setLoaded({ key, schedule: null, status: 'error' });
            }
        };
        const onChange = (event: Event) => {
            const { charId, charIds } = (event as CustomEvent<{ charId?: string; charIds?: string[] }>).detail;
            if (charId === id || charIds?.includes(id)) void read();
        };
        const onVisible = () => { if (document.visibilityState === 'visible') void read(); };
        const events = [DAILY_SCHEDULE_SAVED, CONTRACT_APPOINTMENTS_CHANGED, INVITATIONS_CHANGED];
        for (const event of events) window.addEventListener(event, onChange);
        window.addEventListener('focus', read);
        document.addEventListener('visibilitychange', onVisible);
        void read();
        return () => {
            version++;
            for (const event of events) window.removeEventListener(event, onChange);
            window.removeEventListener('focus', read);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [id, key, customTimezoneEnabled, customTimezone, isDataLoaded, visible]);

    const notice = !current ? '正在读取日程'
        : current.status === 'error' ? '日程读取失败'
        : current.schedule ? undefined
        : !isScheduleFeatureOn(char) ? '日程未开启'
        : generation?.key === key ? generation.label : undefined;
    return { schedule: current?.schedule ?? null, notice };
}
