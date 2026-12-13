import type { CharacterProfile, CharHomeProfile, HomeSupply } from '../types';
import { residentTimeZone, wallClockToTimestamp } from './timezone';
import { inVoyagePaymentWindow, voyageLocalDate } from './voyage/lifeClock';

const day = 86400000;
export function dailySupply(s: HomeSupply) {
    if (s.cycleDays !== undefined) return s.cycleDays;
    if (/纸巾|抽纸|卷纸/.test(s.name)) return 14;
    if (/洗衣液|洗洁精|沐浴露|洗发水|牙膏/.test(s.name)) return 30;
    if (/冰箱食材|鲜奶|蔬菜/.test(s.name)) return 5;
    return 0;
}

export function homeToday(profile: CharHomeProfile, char: CharacterProfile, now = Date.now()) {
    const zone = residentTimeZone(char) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = Date.parse(voyageLocalDate(zone, new Date(now)));
    const daysUntil = (date: string) => (Date.parse(date) - today) / day;
    const estimates = new Map<string, {days: number; low: boolean}>();
    const away = new Map<number, boolean>();
    for (const s of profile.supplies) {
        const cycle = dailySupply(s);
        if (char.timeAwarenessEnabled === false || !cycle || !s.baselineAt || s.level === 'out' || s.level === 'low') continue;
        const start = Date.parse(voyageLocalDate(zone, new Date(s.baselineAt)));
        const threshold = Math.ceil(cycle * (s.level === 'ok' ? 0.25 : 0.75));
        let days = 0;
        for (let t = start; t < today && days < cycle; t += day) {
            if (!away.has(t)) {
                const noon = new Date(t).toISOString().slice(0,10) + ' 12:00:00';
                away.set(t, inVoyagePaymentWindow(profile.charId, wallClockToTimestamp(noon, zone)));
            }
            if (!away.get(t)) days++;
        }
        estimates.set(s.id, {days, low: days >= threshold});
    }
    return {daysUntil, estimates};
}

export function preserveSouvenirs(next: CharHomeProfile, previous: CharHomeProfile) {
    const rooms = next.rooms.slice();
    for (const room of previous.rooms) {
        const items = room.items.filter(item => item.id.startsWith('voyage/'));
        if (!items.length) continue;
        const index = rooms.findIndex(r => r.name === room.name);
        if (index < 0) rooms.push({...room, items});
        else rooms[index] = {...rooms[index], items: [...rooms[index].items, ...items]};
    }
    return {...next, rooms, recordedIds: previous.recordedIds};
}
