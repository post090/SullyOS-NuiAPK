import type { GroupProfile, GroupTopicBox, Message } from '../../types';
import { clearStaleMessageCursor, openDB, requestResult, writeMessageOnce } from '../db';
import { deleteMessageVoice } from '../messageVoiceStorage';
import { announceSecretNotesChanged, deleteLinkedSecretNotes } from '../secretNote';
import { messageLogText } from './format';
import { isMessageSemanticallyRelevant } from '../messageFormat';
import { GROUP_TOPIC_HOT_ZONE, GroupTopicWindow, groupTopicSummaryText } from './topicBoxes';

export async function readGroupTopics(group: GroupProfile): Promise<GroupTopicWindow> {
    const db = await openDB();
    const first = (group.archivedThroughMessageId ?? 0) + 1;
    return new Promise((resolve, reject) => {
        const result = new GroupTopicWindow();
        const tx = db.transaction('messages');
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => resolve(result);
        const rows = tx.objectStore('messages').index('groupId').openCursor(group.id);
        rows.onsuccess = () => {
            const entry = rows.result;
            if (!entry) return;
            if (Number(entry.primaryKey) < first) return entry.continuePrimaryKey(group.id, first);
            result.add(entry.value);
            entry.continue();
        };
    });
}

export type GroupTopicChange =
    | { topicAction: 'add'; group: GroupProfile; source: Message[]; box: GroupTopicBox; manual: boolean }
    | { topicAction: 'edit'; base: GroupTopicBox; title: string; summary: string }
    | { topicAction: 'remove'; base: GroupTopicBox };

const delivery = (box: GroupTopicBox) => 'group-topic/' + box.id;
const sameMembers = (a: GroupProfile, b: GroupProfile) =>
    a.members.length === b.members.length && a.members.every(id => b.members.includes(id));
const sameBox = (a: GroupTopicBox, b: GroupTopicBox) => a.id === b.id && a.groupId === b.groupId
    && a.updatedAt === b.updatedAt && a.summary === b.summary && a.title === b.title;
const card = (group: GroupProfile, box: GroupTopicBox) => ({
    content: `[群聊公共话题盒：${group.name}｜${box.title}]\n${groupTopicSummaryText(box)}`,
    metadata: { groupTopicBox: { ...box, groupName: group.name } },
});

function removeMessage(tx: IDBTransaction, row: Message) {
    const messages = tx.objectStore('messages');
    deleteLinkedSecretNotes(messages, row);
    deleteMessageVoice(tx.objectStore('assets'), row.id);
    messages.delete(row.id);
}

// 旧卡没有投递编号。逐条读取，不把成员的私聊和图片整份放进内存。
function scanCards(source: IDBObjectStore | IDBIndex, visit: (row: Message) => void, charId?: string) {
    const cursor = source.openCursor(charId);
    cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        const row: Message = item.value;
        if (row.type === 'group_topic_card' && !row.groupId) visit(row);
        item.continue();
    };
}

function changeCards(tx: IDBTransaction, group: GroupProfile, base: GroupTopicBox, edited?: GroupTopicBox) {
    const table = tx.objectStore('messages');
    const next = edited && card(group, edited);
    const change = (row: Message) => {
        const ref = row.metadata?.groupTopicBox;
        if (row.type !== 'group_topic_card' || row.groupId || ref?.id !== base.id || ref.groupId !== group.id) return;
        if (!next) return removeMessage(tx, row);
        if (row.content !== next.content) deleteMessageVoice(tx.objectStore('assets'), row.id);
        table.put({ ...row, content: next.content, metadata: { ...row.metadata, ...next.metadata } });
    };
    for (const id of new Set(base.deliveredMemberIds ?? group.members)) {
        const query = table.index('charId_deliveryId').get([id, delivery(base)]);
        query.onsuccess = () => {
            if (query.result) change(query.result);
            else scanCards(table.index('charId'), change, id);
        };
    }
}

export async function commitGroupTopic(id: string, change: GroupTopicChange): Promise<GroupProfile> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(['groups', 'messages', 'assets'], 'readwrite');
        const groups = tx.objectStore('groups');
        const messages = tx.objectStore('messages');
        const added = new Map<string, number>();
        let next: GroupProfile, error: Error | undefined;
        const cancel = (reason: string) => {
            error = new Error(reason);
            tx.abort();
        };
        tx.onabort = () => reject(error ?? new Error('群聊和摘要卡保存失败，未写入改动'));
        tx.oncomplete = () => {
            added.forEach((key, charId) => clearStaleMessageCursor({ charId }, key));
            if (change.topicAction === 'remove') announceSecretNotesChanged();
            resolve(next);
        };
        const read = groups.get(id);
        read.onsuccess = () => {
            const group: GroupProfile | undefined = read.result;
            if (!group) return cancel('群聊已解散');
            const boxes = group.topicBoxes ?? [];
            if (change.topicAction === 'add') {
                const { group: start, source, box } = change;
                if (start.id !== id || box.groupId !== id || !sameMembers(group, start)
                    || (group.archivedThroughMessageId ?? 0) !== (start.archivedThroughMessageId ?? 0)
                    || (!change.manual && group.topicArchiveMode === 'manual'))
                    return cancel('群成员或整理进度已变化，未发送摘要卡');
                // 摘要生成时仍可撤回、修改或清空旧记录。核对原文和最近保留区后才提交。
                const changed = () => cancel('群聊原文已变化，请重新整理');
                let recent = 0;
                const tail = messages.index('groupId').openCursor(id, 'prev');
                tail.onsuccess = () => {
                    const entry = tail.result;
                    if (!entry || Number(entry.primaryKey) <= box.sourceEndMessageId) return changed();
                    if (isMessageSemanticallyRelevant(entry.value)) recent++;
                    if (recent < GROUP_TOPIC_HOT_ZONE) entry.continue();
                };
                for (const original of source) {
                    const request = messages.get(original.id);
                    request.onsuccess = () => {
                        const current: Message | undefined = request.result;
                        if (current?.groupId !== id || current.charId !== original.charId || current.role !== original.role
                            || current.timestamp !== original.timestamp || current.type !== original.type
                            || !isMessageSemanticallyRelevant(current) || messageLogText(current) !== messageLogText(original)) changed();
                    };
                }
                next = { ...group, topicBoxes: [...boxes, box], archivedThroughMessageId: box.sourceEndMessageId };
                for (const charId of new Set(group.members)) {
                    writeMessageOnce(tx, delivery(box), { charId, role: 'system', type: 'group_topic_card', ...card(group, box) },
                        (key, inserted) => { if (inserted) added.set(charId, key); });
                }
            } else {
                const original = boxes.find(b => b.id === change.base.id);
                if (!original || !sameBox(original, change.base)) return cancel('话题盒已变化，请核对后再操作');
                const edited = change.topicAction === 'edit'
                    ? { ...original, title: change.title, summary: change.summary, updatedAt: Date.now() } : undefined;
                next = { ...group, topicBoxes: edited ? boxes.map(b => b === original ? edited : b) : boxes.filter(b => b !== original) };
                changeCards(tx, group, original, edited);
            }
            groups.put(next);
        };
    });
}

export async function disbandGroup(db: IDBDatabase, id: string, expected?: GroupProfile) {
    const ids = await requestResult(db.transaction('messages').objectStore('messages').index('groupId').getAllKeys(id)) as number[];
    if (ids.length) {
        const { preserveContentFavoritesBeforeMessageDeletion } = await import('../contentFavorites');
        await preserveContentFavoritesBeforeMessageDeletion({ ids });
    }
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['groups', 'messages', 'assets'], 'readwrite');
        const groups = tx.objectStore('groups');
        const messages = tx.objectStore('messages');
        let changed = false;
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error(changed ? '群聊已变化，请重新确认解散' : '解散失败，群聊和消息已保留'));
        const read = groups.get(id);
        read.onsuccess = () => {
            const group: GroupProfile | undefined = read.result;
            if (!group) return;
            if (expected && (group.name !== expected.name || !sameMembers(group, expected)
                || JSON.stringify(group.topicBoxes) !== JSON.stringify(expected.topicBoxes))) {
                changed = true;
                return tx.abort();
            }
            const keys = messages.index('groupId').getAllKeys(id);
            keys.onsuccess = () => {
                if (keys.result.length !== ids.length || keys.result.some((key, i) => key !== ids[i])) {
                    changed = true;
                    return tx.abort();
                }
                const cursor = messages.index('groupId').openCursor(id);
                cursor.onsuccess = () => {
                    if (!cursor.result) return;
                    removeMessage(tx, cursor.result.value);
                    cursor.result.continue();
                };
                scanCards(messages, row => {
                    if (row.metadata?.groupTopicBox?.groupId === id) removeMessage(tx, row);
                });
                groups.delete(id);
            };
        };
    });
    announceSecretNotesChanged();
}
