import { useEffect, useRef, useState } from 'react';
import { useOS } from '../../../context/OSContext';
import { AppID } from '../../../types';

type Options = {
    events?: readonly string[];
    trigger?: unknown;
    subscribe?: (refresh: () => void) => () => void;
};

// 读数范围放在 key，trigger 只触发重读，不清掉同一范围的上一帧。
export function useWidgetRead<T>(key: string | null, read: () => Promise<T>, { events = [], trigger, subscribe }: Options = {}): T | undefined {
    const { isDataLoaded, activeApp } = useOS();
    const visible = isDataLoaded && activeApp === AppID.Launcher;
    const [loaded, setLoaded] = useState<{key: string; value: T}>();
    const readRef = useRef(read);
    readRef.current = read;
    const eventNames = events.join('|');
    useEffect(() => {
        if (key === null || !visible) return;
        let sequence = 0;
        const refresh = async () => {
            if (document.visibilityState === 'hidden') return;
            const request = ++sequence;
            try {
                const value = await readRef.current();
                if (request === sequence) setLoaded({key, value});
            } catch (error) {
                if (request === sequence) {
                    setLoaded(undefined);
                    console.warn('Widget data could not load', error);
                }
            }
        };
        const names = ['focus', ...events];
        const unsubscribe = subscribe?.(refresh);
        for (const name of names) window.addEventListener(name, refresh);
        document.addEventListener('visibilitychange', refresh);
        void refresh();
        return () => {
            ++sequence;
            unsubscribe?.();
            for (const name of names) window.removeEventListener(name, refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
        // subscribe 只依赖 key 中的值。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, visible, eventNames, trigger]);
    return visible && loaded?.key === key ? loaded.value : undefined;
}
