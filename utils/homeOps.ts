/**
 * 栖居   生活事件落账
 *
 * 住所不再靠定期重生成来“追平”生活，而是只响应已经发生的事实：
 * 购买耐用品、购买/补货消耗品、吃完用完、丢弃。聊天指令和手动修正共用这里，
 * 旧档案没有 kind / updatedAt / recentEvents 也能直接使用。
 */

import { CharHomeProfile, HomeItem, HomeLifeEventRecord, HomeSupplyLevel, type Message } from '../types';
import { normalizeHomeExpiryDate } from './assetGen';
import { buildHomeIntuition, preserveHomeRecords } from './homeDaily';
import { openDB } from './db';
import { clearSupplyStatement, homeReviewForMessage, reviewId, type HomeReview } from './homeReview';
import { inVoyagePaymentWindow } from './voyage/lifeClock';

export type HomeLifeEventInput =
    | { type: 'buy'; name: string; roomName?: string; kind?: 'durable' | 'consumable'; expiryDate?: string }
    | { type: 'restock'; name: string; roomName?: string; expiryDate?: string }
    | { type: 'consume' | 'discard'; name: string };

export interface HomeLifeEventOptions {
    source: HomeLifeEventRecord['source'];
    zone?: string;
    occurredOn?: string;
    messageId?: number;
    review?: HomeReview;
    now?: number;
    /** 同一消息重放时保持稳定；完全相同的事件不会执行两次。 */
    eventId?: string;
    targetId?: string;
    cycleDays?: number;
    level?: HomeSupplyLevel;
}

export interface HomeLifeEventResult {
    profile: CharHomeProfile;
    changed: boolean;
    summary: string;
}

const cleanName = (value: string | undefined) => (value || '').trim().replace(/\s+/g, ' ').slice(0, 40);
const matchKey = (value: string) => cleanName(value).toLocaleLowerCase().replace(/\s/g, '');
const isConsumable = (item: HomeItem) => item.kind === 'consumable' || !!item.expiryDate;
const newId = (prefix: string, now: number) => `${prefix}-${now}-${Math.random().toString(36).slice(2, 8)}`;

function cloneProfile(profile: CharHomeProfile): CharHomeProfile {
    return {
        ...profile,
        rooms: profile.rooms.map(room => ({ ...room, items: room.items.map(item => ({ ...item })) })),
        supplies: profile.supplies.map(supply => ({ ...supply })),
        recentEvents: [...(profile.recentEvents || [])],
    };
}

/** 纯状态转换：找不到目标或输入无效时不写库，也不伪造一条“已更新”。 */
export function applyHomeLifeEvent(
    profile: CharHomeProfile,
    input: HomeLifeEventInput,
    options: HomeLifeEventOptions,
): HomeLifeEventResult {
    const now = options.now ?? Date.now();
    const name = cleanName(input.name);
    const unchanged = (summary: string): HomeLifeEventResult => ({ profile, changed: false, summary });
    if (!name) return unchanged('请填写物品或补给名称');

    const fallbackId = `${input.type}:${now}:${matchKey(name)}:${'expiryDate' in input ? input.expiryDate || '' : ''}`;
    const eventId = options.eventId?.trim() || fallbackId;
    if (profile.recordedIds?.includes(eventId) || (profile.recentEvents || []).some(event => event.id === eventId)) {
        return unchanged('这条生活事件已经记录过了');
    }
    if (options.review && (options.source !== 'manual' || options.review.id !== eventId ||
        options.review.action !== input.type || options.review.messageId !== options.messageId || !options.targetId ||
        options.review.at !== now || (options.review.name && matchKey(options.review.name) !== matchKey(name)))) {
        return unchanged('请重新核对物品和原话');
    }
    if ((options.review || options.source === 'chat' && input.type !== 'buy') && inVoyagePaymentWindow(profile.charId, now)) {
        return unchanged('旅途中不自动变更家中库存');
    }

    const rawExpiry = 'expiryDate' in input ? (input.expiryDate || '').trim() : '';
    const normalizedExpiry = rawExpiry ? normalizeHomeExpiryDate(rawExpiry, now, options.zone) : null;
    if (rawExpiry && !normalizedExpiry) return unchanged('保质期需是今天或之后的真实日期');
    const expiryDate = normalizedExpiry || undefined;

    const next = cloneProfile(profile);
    let summary = '';
    let removed: HomeLifeEventRecord['removed'];
    const checkDate = options.source === 'chat' || !!options.occurredOn || !!options.review;
    if ((options.source === 'chat' && now < profile.generatedAt) || (checkDate && profile.recentEvents?.some(e =>
        matchKey(e.name) === matchKey(name) && (e.restoredAt ?? e.timestamp) > now))) return unchanged('已有更新的记录');
    const selected = (row: {name: string; id: string}) =>
        (!options.targetId || row.id === options.targetId) && matchKey(row.name) === matchKey(name);
    const matches = next.rooms.flatMap(room =>
        room.items.filter(item => selected(item) && (input.type === 'discard' || isConsumable(item)))
            .map(item => ({room, item})));
    const supplies = expiryDate ? [] : next.supplies.filter(selected);
    if (input.type !== 'buy') {
        if (options.source === 'chat' || options.review) {
            const namesakes = [...next.supplies, ...next.rooms.flatMap(room => room.items)].filter(selected);
            if (namesakes.length > 1) return unchanged('有多个同名条目，请选择房间或补给');
            if (namesakes[0]?.id.startsWith('voyage/')) return unchanged('旅行纪念品请手动核对');
        }
        if (matches.length + supplies.length > 1) return unchanged('有多个同名条目，请选择房间或补给');
        if (options.targetId && !matches.length && !supplies.length) return unchanged('条目已变化，请重新选择');
        if (checkDate && (matches[0]?.item.updatedAt ?? supplies[0]?.updatedAt ?? 0) > now) return unchanged('已有更新的记录');
    }

    if (input.type === 'buy') {
        const roomName = cleanName(input.roomName) || '其他';
        const kind = input.kind === 'consumable' || expiryDate ? 'consumable' : 'durable';
        let room = next.rooms.find(candidate => matchKey(candidate.name) === matchKey(roomName));
        if (!room) {
            room = { id: newId('hr', now), name: roomName, icon: '🚪', items: [] };
            next.rooms.push(room);
        }
        const souvenirId = options.source === 'voyage' && options.eventId ? options.eventId : undefined;
        const existing = souvenirId ? room.items.find(item => item.id === souvenirId)
            : kind === 'durable' ? room.items.find(item => !item.id.startsWith('voyage/') && !isConsumable(item) && selected(item)) : undefined;
        if (existing) {
            if (checkDate && (existing.updatedAt ?? 0) > now) return unchanged('已有更新的记录');
            existing.kind = kind;
            existing.expiryDate = expiryDate;
            existing.note = '刚买的';
            existing.updatedAt = now;
        } else {
            room.items.push({
                id: souvenirId ?? newId('hi', now), name, kind, expiryDate,
                icon: kind === 'consumable' ? '🛒' : '📦',
                note: '刚买的', updatedAt: now,
            });
        }
        summary = `购买了${name}（${roomName} ${kind === 'consumable' ? '消耗品' : '耐用品'}${expiryDate ? ` ${expiryDate} 到期` : ''}）`;
    } else if (input.type === 'restock') {
        const { room: itemRoom, item } = matches[0] || {};
        const supply = supplies[0];
        if (item && itemRoom) {
            item.kind = 'consumable';
            item.expiryDate = expiryDate;
            item.note = expiryDate ? '刚补过货' : '刚补过货，未记录新保质期';
            item.updatedAt = now;
            summary = `补充了${name}${expiryDate ? `，新保质期到 ${expiryDate}` : '，已清除旧保质期'}`;
        } else if (supply) {
            supply.level = options.level ?? 'plenty';
            supply.note = options.level ? '已核对余量' : '刚补过货';
            supply.updatedAt = now;
            supply.baselineAt = now;
            if (options.cycleDays !== undefined) supply.cycleDays = options.cycleDays;
            summary = options.level ? `核对了${supply.name}的余量` : `补充了${supply.name}，库存调为充足`;
        } else if (expiryDate) {
            const roomName = cleanName(input.roomName) || '厨房';
            let room = next.rooms.find(candidate => matchKey(candidate.name) === matchKey(roomName));
            if (!room) {
                room = { id: newId('hr', now), name: roomName, icon: '🚪', items: [] };
                next.rooms.push(room);
            }
            room.items.push({
                id: newId('hi', now), name, kind: 'consumable', icon: '🛒',
                note: '刚补过货', expiryDate, updatedAt: now,
            });
            summary = `新增消耗品${name}，保质期到 ${expiryDate}`;
        } else {
            next.supplies.push({
                id: newId('hs', now), name, icon: '📦', level: 'plenty', baselineAt: now, cycleDays: options.cycleDays,
                note: '刚补过货', updatedAt: now,
            });
            summary = `新增补给${name}，库存为充足`;
        }
    } else {
        const room = matches[0]?.room;
        if (room) {
            const index = room.items.indexOf(matches[0].item);
            const [item] = room.items.splice(index, 1);
            removed = {room:{id:room.id,name:room.name,icon:room.icon},item};
            summary = input.type === 'consume' ? `${name}已经吃完/用完，从住所移除` : `丢弃了${name}`;
        } else {
            const supply = supplies[0];
            if (!supply) {
                return unchanged(input.type === 'consume'
                    ? `没有找到可消耗的「${name}」，未更新`
                    : `没有找到「${name}」，未更新`);
            }
            if (input.type === 'consume') {
                if (supply.level === 'out') return unchanged(`${supply.name}本来就用完了`);
                supply.level = 'out';
                supply.note = '刚用完';
                summary = `${supply.name}已经用完`;
            } else {
                if (supply.level === 'out') return unchanged(`${supply.name}本来就没有库存`);
                supply.level = 'out';
                supply.note = '已清空';
                summary = `清空了${supply.name}`;
            }
            supply.updatedAt = now;
        }
    }

    const previousSupply = input.type !== 'buy' && supplies[0] && profile.supplies.find(s => s.id === supplies[0].id);
    const record: HomeLifeEventRecord = {
        ...(previousSupply && { previousSupply }),
        id: eventId, type: input.type, name, summary, timestamp: now, source: options.source,
        ...(options.review ? {speaker:options.review.speaker} : options.source === 'chat' ? {speaker:'assistant' as const} : {}),
        ...(options.occurredOn && {occurredOn:options.occurredOn}), ...(options.messageId && {messageId:options.messageId}), ...(removed && {removed}),
    };
    if (options.eventId) next.recordedIds = [eventId, ...(profile.recordedIds ?? (profile.recentEvents ?? []).map(e => e.id))];
    next.recentEvents = [record, ...(next.recentEvents || [])].slice(0, 20);
    next.updatedAt = Math.max(profile.updatedAt ?? 0,now);
    next.intuition = buildHomeIntuition(next);
    return { profile: next, changed: true, summary };
}

export function recordHomeLifeEvent(
    charId: string,
    input: HomeLifeEventInput,
    options: HomeLifeEventOptions,
): Promise<HomeLifeEventResult | null> {
    return changeHome(charId, home => applyHomeLifeEvent(home, input, options), options.review);
}

export interface HomeTurn {
    at: number;
    zone?: string;
    events: {id: string; name: string}[];
}

export async function linkHomeTurn(charId: string, turn: HomeTurn, texts: {id: number; content: string}[]) {
    await changeHome(charId, home => {
        const ids = new Map<string,number>();
        const recorded = new Set(home.recordedIds ?? home.recentEvents?.map(event => event.id));
        for (const event of turn.events) {
            if (!recorded.has(event.id) || recorded.has('linked/'+event.id)) continue;
            const messageId = home.recentEvents?.find(e => e.id === event.id)?.messageId
                ?? (texts.find(m => m.content.includes(event.name)) ?? texts[0]).id;
            ids.set(event.id, messageId);
            recorded.add('linked/'+event.id);
            recorded.add(reviewId(messageId, 'linked', event.name));
        }
        const recentEvents = home.recentEvents?.map(event => {
            const messageId = ids.get(event.id);
            if (!messageId || event.messageId) return event;
            return {...event, messageId};
        });
        return {profile:{...home,recentEvents,recordedIds:[...recorded]}, changed:ids.size > 0, summary:''};
    });
}

export async function allowHomeSupplies(charId:string, enabled:boolean) {
    const result = await changeHome(charId, home => ({
        profile:{...home, autoSupplySince:enabled ? Date.now() : undefined},
        changed:true, summary:'',
    }));
    if (!result) throw new Error('住所档案已变化，请重新读取');
}

export function settleHomeSupplies(charId:string, messageId:number) {
    return changeHome(charId, (home, message) => {
        const skip = {profile:home,changed:false,summary:''};
        if (!home.autoSupplySince || !message || message.timestamp < home.autoSupplySince) return skip;
        const rows = homeReviewForMessage(home, message);
        if (rows.length !== 1 || !clearSupplyStatement(message, rows[0])) return skip;
        const row = rows[0];
        const supply = home.supplies.find(item => matchKey(item.name) === matchKey(row.name));
        if (!supply) return skip;
        return applyHomeLifeEvent(home, {type:row.action, name:row.name}, {
            source:'chat', messageId, now:row.at, eventId:row.id, targetId:supply.id,
        });
    }, undefined, messageId);
}

export function dismissHomeReview(charId: string, id: string) {
    return changeHome(charId, home => {
        const previous = home.recordedIds ?? home.recentEvents?.map(event => event.id) ?? [];
        return {profile:{...home, recordedIds:[id,...previous]}, changed:!previous.includes(id), summary:''};
    });
}

export function restoreRemovedItem(charId: string, eventId: string) {
    return changeHome(charId, home => {
        const event = home.recentEvents?.find(e => e.id === eventId);
        if (!event || event.restoredAt || !(event.removed || event.previousSupply)) throw new Error('这条记录已经变化，请重新读取');
        const next = cloneProfile(home);
        const restoredAt = Date.now();
        if (event.previousSupply) {
            const before = event.previousSupply;
            const index = next.supplies.findIndex(s => s.id === before.id);
            if (index < 0 || next.supplies[index].updatedAt !== event.timestamp ||
                home.recentEvents?.slice(0,home.recentEvents.indexOf(event)).some(e=>e.previousSupply?.id===before.id)) {
                throw new Error('补给已有新变化，未覆盖');
            }
            next.supplies[index] = {...before,updatedAt:restoredAt,baselineAt:before.baselineAt ?? before.updatedAt ?? home.generatedAt};
        } else if (event.removed) {
            const {item,room} = event.removed;
            const target = next.rooms.find(r => r.id === room.id || matchKey(r.name) === matchKey(room.name));
            if (next.rooms.some(r => r.items.some(i => i.id === item.id)) ||
                target?.items.some(i => matchKey(i.name) === matchKey(item.name) && (i.updatedAt ?? 0) > event.timestamp)) {
                throw new Error('已有同名新记录，未重复恢复');
            }
            const restored = {...item,updatedAt:restoredAt};
            if (target) target.items.push(restored);
            else next.rooms.push({...room,items:[restored]});
        }
        next.recordedIds = [...new Set([...(home.recordedIds ?? home.recentEvents!.map(e=>e.id)), eventId, 'restore/'+eventId])];
        next.recentEvents = next.recentEvents!.map(e=>e.id === eventId ? {...e,restoredAt} : e);
        next.updatedAt = restoredAt;
        next.intuition = buildHomeIntuition(next);
        return {profile:next,changed:true,summary: '已恢复'+event.name};
    });
}

export async function replaceHome(expected: CharHomeProfile, next: CharHomeProfile) {
    const result = await changeHome(expected.charId, current => {
        if (current.generatedAt !== expected.generatedAt || current.updatedAt !== expected.updatedAt ||
            current.recentEvents?.[0]?.id !== expected.recentEvents?.[0]?.id) {
            throw new Error('住所已有新变化，请重新读取');
        }
        const profile = preserveHomeRecords(next, current);
        profile.intuition = buildHomeIntuition(profile);
        return {profile, changed: true, summary: '已重新生成住所档案'};
    });
    if (!result) throw new Error('住所档案已不存在');
}

async function changeHome(charId: string, edit: (home: CharHomeProfile, message?: Message) => HomeLifeEventResult, review?: HomeReview, messageId = review?.messageId): Promise<HomeLifeEventResult | null> {
    const db = await openDB();
    // Serialize with incoming voyage receipts, including receipts in a second window.
    return new Promise((resolve,reject) => {
        const tx = db.transaction(messageId !== undefined ? ['char_homes','messages'] : 'char_homes','readwrite'), homes = tx.objectStore('char_homes');
        const read = homes.get(charId);
        const source = messageId === undefined ? undefined : tx.objectStore('messages').get(messageId);
        let result:HomeLifeEventResult | null = null, cause:unknown;
        (source || read).onsuccess = () => {
            if (!read.result) return;
            try {
                if (review && (!source?.result || !homeReviewForMessage(read.result, source.result).some(row =>
                    row.id === review.id && row.at === review.at && row.speaker === review.speaker && row.uncertain === review.uncertain))) {
                    throw new Error('原话或库存已变化，请重新读取');
                }
                result = edit(read.result,source?.result);
                if (result.changed) homes.put(result.profile);
            } catch (err) { cause = err; tx.abort(); }
        };
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(cause ?? tx.error);
    });
}
