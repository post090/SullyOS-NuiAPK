import type { CharHomeProfile, Message } from '../types';
import { isVisibleChatMessage } from './chatMessageVisibility';
import { DB, openDB } from './db';
import { inVoyagePaymentWindow } from './voyage/lifeClock';

export type HomeReview = {
    id: string;
    messageId: number;
    at: number;
    speaker: 'user' | 'assistant';
    name: string;
    action: 'restock' | 'consume' | 'discard';
    uncertain: boolean;
};

export function isHomeSource(message: Message, charId: string) {
    return message.charId === charId && (message.role === 'assistant' || message.role === 'user') && message.type === 'text'
        && !message.metadata?.recalled && isVisibleChatMessage(message);
}

export const homeSupplyChange = /(?:吃|喝|用|消耗)完(?:了|啦|咯)|补(?:了货|货了|好了|充好了|齐了|上了|了)|买回来了|囤好了/;
export function clearSupplyStatement(message: Message, item: HomeReview) {
    if (item.uncertain || item.speaker !== 'assistant' || item.action === 'discard') return false;
    const text = norm(message.content.split('%%BILINGUAL%%',1)[0]).replace(/[。！!]+$/,'');
    const statement = text.replace(/^(?:我)?(?:已经|刚刚|刚|今天)?(?:把)?(?:家里的)?/,'');
    const name = norm(item.name);
    if (statement.startsWith(name)) {
        const rest = statement.slice(name.length).replace(/^(?:已经|刚刚|刚|都)?/,'');
        return homeSupplyChange.exec(rest)?.[0] === rest;
    }
    return statement.endsWith(name) && /^(?:补了|买回来了|囤好了)$/.test(statement.slice(0,-name.length));
}

const verbs = /((?:吃|喝|用|消耗)完(?:了|啦|咯)?)|(补(?:了货|货了|好了|充好了|齐了|上了|了)|买回来(?:了)?|买了|囤好了)|((?:丢|扔|清空)(?:掉)?了)/g;
const norm = (s: string) => s.replace(/\s+/g,'').toLowerCase();
const doubtful = /[“”「」『』"‘’？?]|没|不|别|未|快|如果|假如|可能|好像|似乎|要是|打算|准备|说过|听说|你的|吗|么|吧/;

export function contradictedHomeAction(text:string,name:string) {
    const clauses = text.split('%%BILINGUAL%%',1)[0].replace(/\[\[[^\n]*?\]\]/g,'').split(/[。！!\n]/);
    const matches = clauses.filter(clause => norm(clause).includes(norm(name)));
    return matches.length > 0 && matches.every(clause=>doubtful.test(clause));
}

export function reviewId(messageId: number, action: HomeReview['action'] | 'linked', name: string) {
    return 'review/' + messageId + '/' + action + '/' + norm(name);
}

function mentionedNames(clause: string, verb: RegExpMatchArray, names: string[]) {
    let left = clause.slice(0, verb.index).replace(/(?:我|已经|刚|都|也|今天|还|没|有|快|被|给|了|又|全部|全|好像|可能|终于|不)+$/, '');
    let right = clause.slice(verb.index! + verb[0].length).replace(/^(?:家里的|剩下的|(?:最后)?一[瓶盒包份])/, '');
    const keys: string[] = [];
    while (left || right) {
        const key = names.find(name => left.endsWith(name) || right.startsWith(name));
        if (!key) break;
        keys.push(key);
        if (left.endsWith(key)) {
            left = left.slice(0,-key.length);
            if (!/[、和与及]$/.test(left)) break;
            left = left.slice(0,-1);
            right = '';
        } else {
            right = right.slice(key.length);
            if (!/^[、和与及]/.test(right)) break;
            right = right.slice(1);
            left = '';
        }
    }
    if (!keys.length && /(?:它|那个|这个|那[瓶盒包份]|这[瓶盒包份])/.test(clause)) keys.push('');
    return keys;
}

function reviewMatcher(home: CharHomeProfile) {
    const recorded = new Set(home.recordedIds);
    const inventory = [...home.supplies, ...home.rooms.flatMap(room => room.items)];
    const byName = new Map<string, typeof inventory>();
    for (const item of inventory) {
        const key = norm(item.name);
        if (!key) continue;
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key)!.push(item);
    }
    const names = [...byName.keys()].sort((a,b) => b.length - a.length);
    return (message: Message): HomeReview[] => {
        if (!isHomeSource(message, home.charId) || message.timestamp < home.generatedAt
            || message.metadata?.outputLimitTruncated || inVoyagePaymentWindow(home.charId, message.timestamp)) return [];
        const text = message.content.split('%%BILINGUAL%%', 1)[0];
        const proposals = new Map<string, HomeReview>();
        for (const sentence of text.split(/[。！!\n]/)) {
            const uncertain = !!message.replyTo || doubtful.test(sentence);
            for (const clause of sentence.split(/[，,；;]/).map(norm)) {
                for (const verb of clause.matchAll(verbs)) {
                    const action = verb[1] ? 'consume' : verb[2] ? 'restock' : 'discard';
                    for (const key of mentionedNames(clause, verb, names)) {
                        const matches = key ? byName.get(key)! : [];
                        const eligible = matches.filter(item => !item.id.startsWith('voyage/') &&
                            ('level' in item ? item.level !== 'out' || action === 'restock'
                                : action === 'discard' || item.kind === 'consumable' || item.expiryDate));
                        if (key && (!eligible.length || eligible.every(item => (item.updatedAt ?? 0) >= message.timestamp))) continue;
                        if (home.recentEvents?.some(e => norm(e.name) === key &&
                            (e.messageId === message.id || (e.restoredAt ?? e.timestamp) >= message.timestamp))) continue;
                        const name = eligible[0]?.name ?? '';
                        const id = reviewId(message.id, action, name);
                        if (recorded.has(id) || recorded.has(reviewId(message.id,'linked',name))) continue;
                        proposals.set(id, {id, messageId: message.id, at: message.timestamp, name, action,
                            speaker: message.role === 'user' ? 'user' : 'assistant',
                            uncertain: uncertain || matches.length !== 1 || !/[了啦咯]$/.test(verb[0])});
                    }
                }
            }
        }
        return [...proposals.values()];
    };
}

export function homeReviewForMessage(home: CharHomeProfile, message: Message) {
    return reviewMatcher(home)(message);
}

/** 只存主键。未处理的消息每次重新核对原文、撤回、旅行和库存。 */
export async function readHomeReviews(profile: CharHomeProfile, history = false, signal?: AbortSignal) {
    const db = await openDB();
    const home: CharHomeProfile = await DB.getHomeProfile(profile.charId) ?? profile;
    const previous = history ? undefined : home.reviewProgress;
    let through = previous?.through ?? 0;
    const pending: number[] = [];
    const items: HomeReview[] = [];
    const match = reviewMatcher(home);
    const inspect = (message: Message) => {
        const rows = match(message);
        if (rows.length) pending.push(message.id);
        for (const row of rows) items.push(row);
    };

    let index = 0;
    let done = false;
    while (!done) {
        if (signal?.aborted) return [];
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('messages');
            const store = tx.objectStore('messages');
            let count = 0;
            const scan = () => {
                const request = store.index('charId').openCursor(IDBKeyRange.only(home.charId));
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (!cursor) { done = true; return; }
                    if (Number(cursor.primaryKey) <= through) {
                        cursor.continuePrimaryKey(home.charId, through + 1);
                        return;
                    }
                    through = Number(cursor.primaryKey);
                    inspect(cursor.value);
                    if (++count < 128 && !signal?.aborted) cursor.continue();
                };
            };
            const resume = () => {
                if (!previous || index === previous.pending.length) { scan(); return; }
                const read = store.get(previous.pending[index++]);
                read.onsuccess = () => {
                    if (read.result) inspect(read.result);
                    if (++count < 128 && !signal?.aborted) resume();
                };
            };
            resume();
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    }
    if (!signal?.aborted && (!previous || through !== previous.through || pending.length !== previous.pending.length)) {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('char_homes', 'readwrite');
            const store = tx.objectStore('char_homes');
            const read = store.get(home.charId);
            read.onsuccess = () => {
                const current: CharHomeProfile = read.result;
                // 读消息会跨事务。扫描期间补到的旧消息可能只改 pending，没有推进 through。
                const start = home.reviewProgress;
                const live = current?.reviewProgress;
                if (current && current.generatedAt === home.generatedAt && live?.through === start?.through &&
                    (!live || (live.pending.length === start!.pending.length && live.pending.every((id,i) => id === start!.pending[i])))) {
                    store.put({...current, reviewProgress: {through, pending}});
                }
            };
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    }
    return items.sort((a,b) => b.messageId - a.messageId);
}
