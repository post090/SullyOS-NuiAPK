export function calendarDay(value: unknown): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const midnight = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === value ? midnight / 86400000 : NaN;
}
