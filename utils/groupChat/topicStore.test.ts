import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { GroupProfile, Message } from '../../types';
import { DB, openDB, requestResult } from '../db';
import { listContentFavorites, resolveContentFavorite, saveMessageContentFavorite } from '../contentFavorites';
import { readGroupTopics } from './topicStore';
import { makeGroupTopicBox, GROUP_TOPIC_HOT_ZONE } from './topicBoxes';

const group: GroupProfile = { id: 'g', name: '书友', members: ['a', 'b'], createdAt: 1 };
const line = (id: number, overrides: Partial<Message> = {}): Message => ({
    id, groupId: group.id, charId: 'a', role: 'assistant', type: 'text',
    content: '群消息' + id, timestamp: 1700000000000 + id, ...overrides,
});
const source = [line(1), line(2)];
const box = makeGroupTopicBox(group, source, '书单', '下次一起读');
const append = () => DB.updateGroup(group.id, { topicAction: 'add', group, source, box, manual: false });
let db: IDBDatabase;

beforeAll(async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    db = await openDB();
});
afterAll(() => { db.close(); vi.unstubAllGlobals(); });
afterEach(() => vi.restoreAllMocks());

const put = (...rows: Message[]) => {
    const store = db.transaction('messages', 'readwrite').objectStore('messages');
    return Promise.all(rows.map(row => requestResult(store.put(row))));
};
const cards = async (id: string) => (await DB.getMessagesByCharId(id, true)).filter(row => row.type === 'group_topic_card');

beforeEach(async () => {
    const stores = ['messages', 'groups', 'assets'];
    const tx = db.transaction(stores, 'readwrite');
    for (const name of stores) tx.objectStore(name).clear();
    await DB.saveGroup(group);
    await put(...Array.from({ length: GROUP_TOPIC_HOT_ZONE + 2 }, (_, i) => line(i + 1)));
});

it('只读取当前群未整理的范围，图片和别群消息不占最近的原文条数', async () => {
    await put(line(3, {type: 'image'}), line(990, {groupId: 'elsewhere'}), line(992), line(993));
    const window = await readGroupTopics({...group, archivedThroughMessageId: 1});
    expect(window.pendingCount).toBe(2);
    expect(window.batch()).toBeNull();
    expect(window.batch(true)?.map(m => m.id)).toEqual([2, 4]);
});

it('整理期间改名、编辑旧盒子和调整设置都保留，一人只收一份，新卡按最新群名显示', async () => {
    const old = { ...box, id: 'old', summary: '已编辑' };
    await DB.updateGroup('g', { topicBoxes: [old], name: '新群名', voiceEnabled: true });
    await expect(append()).resolves.toMatchObject({ name: '新群名', voiceEnabled: true, topicBoxes: [old, box], archivedThroughMessageId: 2 });
    await expect(append()).rejects.toThrow(/进度/);
    for (const id of group.members) {
        const delivered = await cards(id);
        expect(delivered).toHaveLength(1);
        expect(delivered[0].content).toContain('新群名');
        expect(delivered[0].metadata?.deliveryId).toBe('group-topic/' + box.id);
    }
});

it('换成员或关闭自动整理后，不投递旧结果', async () => {
    await DB.updateGroup('g', { members: ['a', 'c'] });
    await expect(append()).rejects.toThrow(/群成员/);
    await DB.updateGroup('g', { members: group.members, topicArchiveMode: 'manual' });
    await expect(append()).rejects.toThrow(/未发送/);
    for (const id of ['a', 'b', 'c']) expect(await cards(id)).toEqual([]);
    expect((await DB.getGroups())[0].archivedThroughMessageId).toBeUndefined();
});

it('原文被编辑，或语义消息数因撤回减少，原文和进度都不动', async () => {
    await put(line(1, { content: '改过了' }));
    await expect(append()).rejects.toThrow(/原文/);
    await put(line(1), line(3, { type: 'image' }));
    await expect(append()).rejects.toThrow(/原文/);
    expect((await DB.getGroups())[0]).toEqual(group);
    expect(await cards('a')).toEqual([]);
});

it('第二张摘要卡写入失败，第一张和整理进度一起回滚', async () => {
    const add = IDBObjectStore.prototype.add;
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value: Message) {
        const request = add.call(this, value);
        if (value.type === 'group_topic_card' && value.charId === 'b') this.transaction.abort();
        return request;
    });
    await expect(append()).rejects.toThrow(/保存失败/);
    expect((await DB.getGroups())[0]).toEqual(group);
    expect(await cards('a')).toEqual([]);
    expect(await cards('b')).toEqual([]);
});

it('编辑与删除同步到退群成员的旧卡，拒绝覆盖新版本，不影响其他群', async () => {
    await append();
    const [b] = await cards('b');
    await put({ ...b, metadata: { groupTopicBox: box } },
        line(900, { groupId: undefined, type: 'group_topic_card', role: 'system', metadata: { groupTopicBox: { ...box, groupId: 'other' } } }));
    await DB.updateGroup('g', { members: ['a', 'c'] });
    const next = await DB.updateGroup('g', { topicAction: 'edit', base: box, title: '书名', summary: '明天一起读' });
    for (const id of group.members) {
        const rows = await cards(id);
        expect(rows.find(item => item.metadata?.groupTopicBox?.groupId === group.id)?.content).toContain('明天一起读');
    }
    expect((await cards('a')).find(item => item.id === 900)?.content).toBe('群消息900');
    expect(await cards('c')).toEqual([]);
    await expect(DB.updateGroup('g', { topicAction: 'remove', base: box })).rejects.toThrow(/话题盒已变化/);
    await DB.updateGroup('g', { topicAction: 'remove', base: next!.topicBoxes![0] });
    expect((await cards('a')).map(item => item.id)).toEqual([900]);
    expect(await cards('b')).toEqual([]);
    expect(await DB.getGroupMessages('g')).toHaveLength(202);
});

it('解散必须再次核对，成功后只清除这个群和关联卡，收藏的图片仍能打开', async () => {
    await append();
    const picture = line(980, { type: 'image', content: 'https://example.com/book.jpg' });
    await put(picture, line(981, { groupId: 'other' }), line(982, { groupId: undefined, content: '私聊' }));
    await saveMessageContentFavorite(picture, group.name, { senderName: '甲' });
    const before = (await DB.getGroups())[0];
    const now = await DB.updateGroup('g', { members: ['a'] });
    await expect(DB.deleteGroup('g', before)).rejects.toThrow(/重新确认/);
    expect(await DB.getGroupMessages('g')).toHaveLength(203);
    await DB.deleteGroup('g', now);
    expect(await DB.getGroups()).toEqual([]);
    expect(await DB.getGroupMessages('g')).toEqual([]);
    expect(await DB.getGroupMessages('other')).toEqual([line(981, { groupId: 'other' })]);
    expect((await DB.getMessagesByCharId('a', true)).filter(row => !row.groupId).map(row => row.content)).toEqual(['私聊']);
    expect(await cards('b')).toEqual([]);
    await expect(append()).rejects.toThrow(/已解散/);
    expect(await resolveContentFavorite((await listContentFavorites())[0])).toMatchObject({ imageUrl: picture.content });
});
