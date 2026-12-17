import type { CharHomeProfile, Message } from '../types';
import { isVisibleChatMessage } from './chatMessageVisibility';
import { openDB } from './db';
import { inVoyagePaymentWindow } from './voyage/lifeClock';

export type HomeReview = {
    id: string;
    messageId: number;
    at: number;
    name: string;
    action: 'restock' | 'consume' | 'discard';
};

export function isHomeSource(message: Message, charId: string) {
    return message.charId === charId && message.role === 'assistant' && message.type === 'text'
        && !message.metadata?.recalled && isVisibleChatMessage(message);
}

const verbs = [
    ['consume', /^(?:吃|喝|用|消耗)完(?:了|啦|咯)$/],
    ['restock', /^(?:补(?:了货|货了|好了|充好了|齐了|上了)|买回来了|囤好了)$/],
    ['discard', /^(?:丢|扔|清空)(?:掉)?了$/],
] as const;
const norm = (s: string) => s.replace(/\s+/g,'').toLowerCase();

export function homeReviewForMessage(home: CharHomeProfile, message: Message): HomeReview[] {
    if (!isHomeSource(message, home.charId) || message.timestamp < home.generatedAt
        || message.metadata?.outputLimitTruncated || inVoyagePaymentWindow(home.charId, message.timestamp)) return [];
    const text = message.content.split('%%BILINGUAL%%')[0];
    if (!/(?:完|丢|扔|清空|补|买回来|囤好)/.test(text)) return [];
    const items = [...home.supplies, ...home.rooms.flatMap(room=>room.items)];
    const proposals: HomeReview[] = [];
    for (const line of text.split(/[。！!\n]/)) {
        const clause = norm(line).replace(/^(?:我(?:已经|刚刚?|今天)?|家里)(?:把)?(?:家里的)?/,'');
        if (!clause || clause.length > 55 || /[“”「」"？?]/.test(clause)) continue;
        for (const item of items) {
            const name = norm(item.name);
            if (name.length < 2 || !clause.startsWith(name)) continue;
            const verb = clause.slice(name.length).replace(/^(?:我)?(?:刚刚?|已经|都|也)/,'');
            const action = verbs.find(([,re])=>re.test(verb))?.[0];
            if (!action || (action !== 'discard' && !('level' in item) && item.kind !== 'consumable' && !item.expiryDate)) continue;
            if ('level' in item && item.level === 'out' && action !== 'restock') continue;
            if (items.some(i=>norm(i.name) === name && (i.updatedAt ?? 0) >= message.timestamp)) continue;
            if (home.recentEvents?.some(e=>norm(e.name) === name &&
                (e.messageId === message.id || (e.restoredAt ?? e.timestamp) >= message.timestamp))) continue;
            const id = 'review/' + message.id + '/' + action + '/' + name;
            if (!home.recordedIds?.includes(id) && !proposals.some(p=>p.id === id)) {
                proposals.push({id, messageId:message.id, at:message.timestamp, name:item.name, action});
            }
        }
    }
    return proposals;
}

/** 打开住所时最多读最近 60 条，只保留候选信息。图片与原文不进入栖居档案。 */
export async function readHomeReviews(home: CharHomeProfile) {
    const db = await openDB();
    return new Promise<HomeReview[]>((resolve,reject) => {
        const tx = db.transaction('messages','readonly');
        const cursor = tx.objectStore('messages').index('charId').openCursor(IDBKeyRange.only(home.charId),'prev');
        const items = new Map<string,HomeReview>();
        let read = 0;
        cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row) return;
            for (const proposal of homeReviewForMessage(home,row.value)) {
                const key = norm(proposal.name);
                if (!items.has(key)) items.set(key,proposal);
            }
            if (++read < 60) row.continue();
        };
        tx.oncomplete = () => resolve([...items.values()]);
        tx.onabort = () => reject(tx.error);
    });
}
