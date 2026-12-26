import { useEffect, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID, type CharacterProfile } from '../types';
import { isScheduleFeatureOn, isScheduleGeneratingFor, isScheduleRetryBackedOff, subscribeScheduleGenerating } from '../utils/scheduleGenerator';
import { useTodaySchedule } from './useTodaySchedule';

/** 桌面在其他 App 下保持挂载。回到桌面再读，显示期间只跟随该角色的变动。 */
export function useDesktopSchedule(char: CharacterProfile | null) {
    const { activeApp, isDataLoaded } = useOS();
    const id = char?.id;
    const visible = activeApp === AppID.Launcher && isDataLoaded;
    const { day, key, current, reload } = useTodaySchedule(char, visible);
    const [generation, setGeneration] = useState<{ key: string; label?: string }>();
    const watchGeneration = visible && current?.status === 'ready' && !current.schedule && isScheduleFeatureOn(char);

    useEffect(() => {
        if (!watchGeneration || !id) return;
        const update = () => {
            const label = isScheduleGeneratingFor(char) ? '正在生成日程'
                : isScheduleRetryBackedOff(id, day) ? '日程生成失败' : undefined;
            setGeneration({ key, label });
        };
        update();
        return subscribeScheduleGenerating(update);
    }, [watchGeneration, id, key, day, char]);

    const notice = !current ? '正在读取日程'
        : current.status === 'error' ? '日程读取失败'
        : current.schedule ? undefined
        : !isScheduleFeatureOn(char) ? '日程未开启'
        : generation?.key === key ? generation.label : undefined;
    return { key, schedule: current?.schedule ?? null, notice, reload };
}
