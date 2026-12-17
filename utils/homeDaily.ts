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

const normalizeName = (text: string) => text.replace(/\s/g,'').toLowerCase();

export function homeInventoryPage(profile: CharHomeProfile, status?: ReturnType<typeof homeToday>, query = '', page = 0) {
    const text = normalizeName(query);
    const recent = new Set(profile.recentEvents?.map(event => normalizeName(event.name)));
    const rows = [
        ...profile.rooms.flatMap(room => room.items.map(item => ({
            ...item, room: room.name, level: undefined, estimated: false,
            days: item.expiryDate && status ? status.daysUntil(item.expiryDate) : undefined,
        }))),
        ...profile.supplies.map(supply => ({
            ...supply, room: undefined, estimated: !!status?.estimates.get(supply.id)?.low, days: undefined,
        })),
    ].map(item => {
        const name = normalizeName(item.name);
        const relevance = !text ? 0 : name === text ? 4 : text.includes(name) ? 3
            : name.includes(text) ? 2 : item.room && (text.includes(item.room) || item.room.includes(text)) ? 1 : 0;
        const urgent = item.level === 'out' || item.level === 'low' || item.estimated || (item.days !== undefined && item.days <= 14);
        return {item, relevance, priority: urgent ? 2 : recent.has(name) ? 1 : 0};
    });
    const matched = text ? rows.filter(row => row.relevance) : rows;
    matched.sort((a,b) => b.relevance - a.relevance || b.priority - a.priority || (b.item.updatedAt ?? 0) - (a.item.updatedAt ?? 0));
    const start = page * 12;
    return { items: matched.slice(start, start + 12).map(row => row.item), total: matched.length };
}

export function buildHomeIntuition(profile: CharHomeProfile, status?: ReturnType<typeof homeToday>, query = '', page = 0): string {
    const parts: string[] = [];
    if (profile.homeName) parts.push(`住的是${profile.homeName}`);

    let result = homeInventoryPage(profile, status, query, page);
    if (query && !result.total && !page) result = homeInventoryPage(profile, status);
    const {items,total} = result;
    if (total > items.length) parts.push('仅列部分相关物品，未列出不代表没有');
    const rooms = items.filter(item => item.room !== undefined);
    const supplies = items.filter(item => item.level !== undefined);
    if (rooms.length) parts.push('家里放着' + rooms.map(item => item.name + '（' + item.room + '）').join('、'));
    if (supplies.length) parts.push('日常补给有' + supplies.map(s => s.name).join('、'));

    const estimated = supplies.filter(s => s.estimated && s.level !== 'out' && s.level !== 'low');
    if (estimated.length) parts.push('日常补给预计偏少（还没确认用完）：' + estimated.map(s=>s.name).join('、'));
    const lows = supplies.filter(s => s.level === 'low');
    const outs = supplies.filter(s => s.level === 'out');
    if (outs.length > 0) parts.push(`${outs.map(s => s.name).join('、')}已经用完了，该补了`);
    if (lows.length > 0) parts.push(`${lows.map(s => s.name).join('、')}快没了`);
    if (supplies.length && !profile.supplies.some(s => s.level === 'out' || s.level === 'low' || status?.estimates.get(s.id)?.low)) parts.push('家里日常补给大体够用');

    // 保质期钩子：14 天内到期 / 已过期的东西会浮上心头
    for (const item of rooms) {
        const {days} = item;
        if (days === undefined) continue;
        if (days < 0) parts.push(`${item.name}好像已经过期了，还没来得及处理`);
        else if (days === 0) parts.push(`${item.name}今天到期`);
        else if (days <= 14) parts.push(`${item.name}快到保质期了，记得吃掉/用掉`);
    }
    return parts.join('；');
}

const sameName = (a: string, b: string) => normalizeName(a) === normalizeName(b);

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
    return {...next, rooms, supplies:[...supplies,...kept.supplies], autoSupplySince: previous.autoSupplySince, recordedIds: previous.recordedIds, recentEvents:previous.recentEvents};
}
