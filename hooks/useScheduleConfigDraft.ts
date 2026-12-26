import { useRef, useState } from 'react';
import type { CharacterProfile } from '../types';
import { SettingsChanged } from '../utils/settingsEdit';

type Config = NonNullable<CharacterProfile['scheduleConfig']>;
type Change = { id: string; value: Config };
type Commit = (id: string, patch: { scheduleConfig: Config }, expected: { scheduleConfig: Config | undefined }) => Promise<void>;

// 滑动中的值直接显示，前一笔落库后只写最后一次选择。
export function useScheduleConfigDraft(
    char: CharacterProfile | null | undefined, commit: Commit,
    toast: (message: string, kind: 'error') => void,
) {
    const pending = useRef<Change>();
    const [draft, setDraft] = useState<Change>();
    const change = async (value: Config) => {
        if (!char) return;
        setDraft({ id: char.id, value });
        if (pending.current?.id === char.id) {
            pending.current.value = value;
            return;
        }
        const job = pending.current = { id: char.id, value };
        let expected = char.scheduleConfig;
        try {
            for (;;) {
                const scheduleConfig = job.value;
                await commit(job.id, { scheduleConfig }, { scheduleConfig: expected });
                if (scheduleConfig === job.value) break;
                expected = scheduleConfig;
            }
        } catch (error) {
            toast(error instanceof SettingsChanged ? error.message : '日程设置保存失败，请重试', 'error');
        } finally {
            if (pending.current === job) {
                pending.current = undefined;
                setDraft(undefined);
            }
        }
    };
    return { scheduleConfigDraft: draft?.id === char?.id ? draft?.value : undefined, onScheduleConfigChange: change };
}
