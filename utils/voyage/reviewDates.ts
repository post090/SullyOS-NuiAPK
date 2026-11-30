import { allVoyageStops, type VoyageBranchOption, type VoyageItinerary } from './itinerary';

export function itineraryCalendarDays(itinerary: VoyageItinerary): number {
    return Math.max(...allVoyageStops(itinerary).map(stop => {
        const [hours, minutes] = stop.startLocal.split(':').map(Number);
        const finalMinute = hours * 60 + minutes + stop.durationMinutes - 1;
        return stop.day + Math.floor(finalMinute / 1440);
    }));
}

export function voyageOptionAvailableOn(option: VoyageBranchOption, startDate: string): boolean {
    const firstDay = calendarDay(startDate);
    return Number.isFinite(firstDay) && option.stops.every(stop =>
        !stop.availableOn || stop.availableOn.some(date => calendarDay(date) === firstDay + stop.day - 1));
}

export function calendarDay(value: unknown): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const midnight = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(midnight) && new Date(midnight).toISOString().slice(0, 10) === value ? midnight / 86400000 : NaN;
}

export function readTravelDates(startDate: unknown, endDate: unknown, itinerary: VoyageItinerary) {
    const firstDay = calendarDay(startDate);
    const days = calendarDay(endDate) - firstDay + 1;
    if (typeof startDate !== 'string' || typeof endDate !== 'string' || !Number.isFinite(days) || days < itineraryCalendarDays(itinerary))
        throw new Error('请角色确认有效的出发和结束日期，覆盖完整行程。');
    for (const stop of itinerary.stops) {
        if (stop.availableOn && !stop.availableOn.some(date => calendarDay(date) === firstDay + stop.day - 1))
            throw new Error((stop.reviewLabel ?? stop.place) + ' 的到访日没有已核实的场次，请另选日期或提出修改。');
    }
    return { startDate, endDate, timeZone: itinerary.timeZone };
}
