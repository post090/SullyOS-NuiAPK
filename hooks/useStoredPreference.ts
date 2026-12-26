import { useEffect, useState } from 'react';
import { subscribeSpaceStorageChanges } from '../utils/userSpaces';

export function useStoredPreference<T>(key: string, read: () => T) {
    const [value, setValue] = useState(read);
    useEffect(() => {
        const refresh = (changed: string | null) => {
            if (changed === key || changed === '*' || changed === null) setValue(read());
        };
        const dispose = subscribeSpaceStorageChanges(refresh);
        const fromPage = (event: StorageEvent) => refresh(event.key);
        window.addEventListener('storage', fromPage);
        setValue(read());
        return () => {
            dispose();
            window.removeEventListener('storage', fromPage);
        };
    }, [key, read]);
    return [value, setValue] as const;
}
