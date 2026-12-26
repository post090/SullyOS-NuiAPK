export class SettingsChanged extends Error {
    constructor(label: string) { super(label + '已变化，请重新确认'); }
}

const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

export const settingsMatch = <T extends object>(current: T, expected: Partial<T>) =>
    (Object.keys(expected) as Array<keyof T>).every(key => same(current[key], expected[key]));

export function editSettings<T extends object>(initial: T, draft: T, current: T) {
    const patch: Partial<T> = {};
    const conflicts: Array<keyof T> = [];
    for (const key of Object.keys({ ...initial, ...draft }) as Array<keyof T>) {
        if (same(initial[key], draft[key])) continue;
        patch[key] = draft[key];
        if (!same(current[key], initial[key]) && !same(current[key], draft[key])) conflicts.push(key);
    }
    return { patch, conflicts };
}
