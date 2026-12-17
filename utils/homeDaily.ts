import type { CharacterProfile, CharHomeProfile, HomeSupply } from '../types';
import { isRecordableLifeDate } from './localDate';
import { residentTimeZone, wallClockToTimestamp } from './timezone';
import { inVoyagePaymentWindow, voyageLocalDate } from './voyage/lifeClock';

const day = 86400000;

export function homeEventTime(date: string, zone: string, now = Date.now()) {
    const today = voyageLocalDate(zone, new Date(now));
    if (!isRecordableLifeDate(date, today)) throw new Error('请选择今天或更早的真实日期');
    if (date === today) return now;
    const at = wallClockToTimestamp(date + ' 12:00:00', zone);
    if (voyageLocalDate(zone, new Date(at)) !== date) throw new Error('常住地没有这一天');
    return at;
}
export function dailySupply(s: HomeSupply) {
    if (s.cycleDays !== undefined) return s.cycleDays;
    if (/纸巾|抽纸|卷纸/.test(s.name)) return 14;
    if (/洗衣液|洗洁精|沐浴露|洗发水|牙膏/.test(s.name)) return 30;
    if (/冰箱食材|鲜奶|蔬菜/.test(s.name)) return 5;
    return 0;
}

export function homeToday(profile: CharHomeProfile, char: CharacterProfile, now = Date.now()) {
    const zone = residentTimeZone(char) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = voyageLocalDate(zone, new Date(now));
    const today = Date.parse(date);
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
    return {daysUntil, estimates, zone, today: date};
}

export function buildHomeIntuition(profile: CharHomeProfile, status?: ReturnType<typeof homeToday>): string {
    const parts: string[] = [];
    if (profile.homeName) parts.push(`住的是${profile.homeName}`);

    // 给角色足够准确的目标名，后续“吃完/丢弃/补货”才能写回同一件物品。
    const itemNames = profile.rooms.flatMap(room => room.items.map(item => item.name)).filter(Boolean);
    if (itemNames.length > 0) parts.push(`家里放着${itemNames.slice(0, 24).join('、')}`);
    const supplyNames = profile.supplies.map(supply => supply.name).filter(Boolean);
    if (supplyNames.length > 0) parts.push(`日常补给有${supplyNames.slice(0, 12).join('、')}`);

    const lows = profile.supplies.filter(s => s.level === 'low');
    const outs = profile.supplies.filter(s => s.level === 'out');
    if (outs.length > 0) parts.push(`${outs.map(s => s.name).join('、')}已经用完了，该补了`);
    if (lows.length > 0) parts.push(`${lows.map(s => s.name).join('、')}快没了`);
    if (outs.length === 0 && lows.length === 0 && profile.supplies.length > 0 && !Array.from(status?.estimates.values() ?? []).some(e => e.low)) parts.push('家里日常补给大体够用');

    // 保质期钩子：14 天内到期 / 已过期的东西会浮上心头
    if (!status) return parts.join('；');
    for (const room of profile.rooms) {
        for (const item of room.items) {
            if (!item.expiryDate) continue;
            const days = status.daysUntil(item.expiryDate);
            if (days < 0) parts.push(`${item.name}好像已经过期了，还没来得及处理`);
            else if (days === 0) parts.push(`${item.name}今天到期`);
            else if (days <= 14) parts.push(`${item.name}快到保质期了，记得吃掉/用掉`);
        }
    }
    return parts.join('；');
}

const sameName = (a: string, b: string) => a.replace(/\s/g,'').toLowerCase() === b.replace(/\s/g,'').toLowerCase();

// 生成器只给档案写时间，条目时间来自之后的实物记录和核对。
export function recordedInventory(home: CharHomeProfile) {
    return {
        rooms: home.rooms.map(room => ({...room, items: room.items.filter(item =>
            item.id.startsWith('voyage/') || item.updatedAt !== undefined)})).filter(room => room.items.length),
        supplies: home.supplies.filter(s => s.updatedAt !== undefined || s.baselineAt !== undefined),
    };
}

export function preserveHomeRecords(next: CharHomeProfile, previous: CharHomeProfile) {
    const rooms = next.rooms.slice();
    const kept = recordedInventory(previous);
    for (const room of kept.rooms) {
        const index = rooms.findIndex(r => sameName(r.name,room.name));
        if (index < 0) rooms.push(room);
        else {
            const generated = rooms[index].items.filter(i => !room.items.some(old => sameName(old.name,i.name)));
            rooms[index] = {...rooms[index], items: [...generated, ...room.items]};
        }
    }
    const supplies = next.supplies.filter(s => !kept.supplies.some(old => sameName(old.name,s.name)));
    return {...next, rooms, supplies:[...supplies,...kept.supplies], recordedIds: previous.recordedIds, recentEvents:previous.recentEvents};
}
