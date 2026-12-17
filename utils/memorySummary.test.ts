import { afterEach, expect, it, vi } from 'vitest';
import type { CharacterProfile, MemoryFragment, Message } from '../types';
import { DB, openDB } from './db';
import {
    archivePrompt, commitMemorySummary, dailySummary, editedDailySummary, forceArchiveTargets, summaryDays, summaryInput,
    MEMORY_SUMMARY_COMMITTED, mergeMemorySummary, type MemorySummaryEvent,
} from './memorySummary';

vi.mock('./characterSafetySnapshots', async importOriginal => ({
    ...await importOriginal<typeof import('./characterSafetySnapshots')>(),
    scheduleCharacterSafetySnapshot: vi.fn(),
}));
afterEach(() => { vi.unstubAllGlobals(); });

const date = '2026-12-01';
const original = { id: 'one', date, mood: 'archive', summary: '原文' };
const manual = { ...original, summary: '手动修改' };
const link = { ...original, id: 'link', palaceMemoryId: 'node' };

async function setup(id: string, memories: MemoryFragment[] = []) {
    const character = { id, name: '角色', memories } as CharacterProfile;
    const db = await openDB();
    const write = async (patch: Partial<CharacterProfile>) => {
        const tx = db.transaction('characters', 'readwrite');
        tx.objectStore('characters').put({ ...character, ...patch });
        await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    };
    await write({});
    const read = async () => (await DB.getRawStoreData('characters')).find(c => c.id === id) as CharacterProfile;
    return { character, write, read };
}

it('逐日提交到原角色，保留并发手改，提交后才发增量，重试不重复写', async () => {
    const { character, write, read } = await setup('summary-day', [original]);
    const day = dailySummary(character, 'auto', date, [1], '聊天', '模板');
    await write({ name: '新名字', memories: [manual, link], memoryPalaceInjection: '临时', roomPlatesInjection: '临时', memoryPalaceRecalled: [] });
    vi.stubGlobal('window', new EventTarget());
    const events: MemorySummaryEvent[] = [];
    window.addEventListener(MEMORY_SUMMARY_COMMITTED, e => events.push((e as CustomEvent<MemorySummaryEvent>).detail));
    const saved = await day.save('摘要');
    expect(await read()).toEqual({ ...character, name: '新名字', memories: [manual, link, saved] });
    expect(events).toHaveLength(1);
    expect(events[0].charId).toBe(character.id);
    const merged = mergeMemorySummary({ ...character, memories: [manual] }, events[0].change);
    expect(merged.memories).toEqual([manual, saved]);
    expect(mergeMemorySummary(merged, events[0].change)).toBe(merged);
    await expect(day.save('竞争结果')).rejects.toThrow('记忆已变化');
    expect(events).toHaveLength(1);
    expect(dailySummary(await read(), 'auto', date, [1], '聊天', '模板').previous).toEqual(saved);
    expect(dailySummary(await read(), 'auto', date, [1, 2], '聊天', '模板').previous).toBeUndefined();
    expect(dailySummary(await read(), 'auto', date, [1], '改过', '模板').previous).toBeUndefined();
    expect(dailySummary(await read(), 'auto', date, [1], '聊天', '其他模板').previous).toBeUndefined();
    expect(dailySummary(await read(), 'archive', date, [1], '聊天', '模板').previous).toBeUndefined();
});

it('单日替换核对同日集合，拒绝迟到的覆盖，保留宫殿关联和其他来源', async () => {
    const { character, write, read } = await setup('summary-force', [original, link]);
    const expected = forceArchiveTargets(character, date);
    expect(expected).toEqual([original]);
    const memory = { ...original, id: 'new' };
    const replace = () => commitMemorySummary(character.id, { kind: 'replace', expected, memory });
    for (const memories of [[manual], [], [original, { ...original, id: 'another' }], [{ ...original, palaceMemoryId: 'node' }]]) {
        await write({ memories });
        await expect(replace()).rejects.toThrow('记忆已变化');
        expect((await read()).memories).toEqual(memories);
    }
    const auto = { ...original, id: 'auto', mood: 'auto' };
    await write({ memories: [original, link, auto] });
    await replace();
    expect((await read()).memories).toEqual([link, auto, memory]);
});

it('只覆盖已确认的当月原值，保留其他月份和整批导入', async () => {
    const { character, write, read } = await setup('summary-month');
    const key = '2026-12';
    const refine = () => commitMemorySummary(character.id, { kind: 'month', key, expected: '旧版', summary: '新版' });
    await write({ refinedMemories: { [key]: '手改' } });
    await expect(refine()).rejects.toThrow('记忆已变化');
    await write({ refinedMemories: {} });
    await expect(refine()).rejects.toThrow('记忆已变化');
    await write({ refinedMemories: { [key]: '旧版', '2026-11': '十一月' }, memories: [manual] });
    await commitMemorySummary(character.id, { kind: 'import', memories: [link, { ...original, id: 'two' }] });
    await refine();
    expect((await read()).refinedMemories).toEqual({ [key]: '新版', '2026-11': '十一月' });
    expect((await read()).memories?.map(m => m.summary)).toEqual(['手动修改', '原文', '原文']);
});

it('重试识别手改，缺日或推进前被改删均不隐藏，水位不回退', async () => {
    const { character, write, read } = await setup('summary-hide');
    const first = await dailySummary(character, 'archive', date, [1], '聊天', '模板').save('摘要');
    const second = await dailySummary(character, 'archive', '2026-12-02', [2], '聊天', '模板').save('第二天');
    const hide = (processed: MemoryFragment[], before = 10, editsConfirmed = false) =>
        commitMemorySummary(character.id, { kind: 'hide', before, processed, total: 2, editsConfirmed, sources: [], format: m => m.content });
    await expect(hide([first])).rejects.toThrow('未隐藏');
    await write({ memories: [second] });
    await expect(hide([first, second])).rejects.toThrow('未隐藏');
    const edit = { ...first, summary: '手改' };
    await write({ memories: [edit, second] });
    await expect(hide([first, second])).rejects.toThrow('未隐藏');
    expect((await read()).hideBeforeMessageId).toBeUndefined();
    const retained = dailySummary(await read(), 'archive', date, [1], '聊天', '模板').previous!;
    expect(editedDailySummary(retained)).toBe(true);
    expect(editedDailySummary(second)).toBe(false);
    await expect(hide([retained, second])).rejects.toThrow('未隐藏');
    await hide([retained, second], 10, true);
    expect(await hide([retained, second], 5, true)).toBe(false);
    expect((await read()).hideBeforeMessageId).toBe(10);
});

it('所选日期首尾都包含，本机按同一输入识别中断后再次选择的记录', async () => {
    const { character, read } = await setup('summary-window');
    const rows = [30, 31, 32, 33].map(id => ({
        charId: character.id, id, timestamp: new Date(2026, 11, id - 30, 0, 1).getTime(),
        role: 'user', type: 'text', content: '日记' + id,
    } as Message));
    const days = summaryDays(rows, { start: date, end: '2026-12-02' });
    expect(Object.keys(days)).toEqual([date, '2026-12-02']);
    (await openDB()).transaction('messages', 'readwrite').objectStore('messages').put(rows[1]);
    const first = summaryInput(character, '小齐', date, days[date], '第一版');
    expect(first.rawLog).toContain('日记31');
    expect(first.rawLog).not.toContain('日记32');
    const saved = await first.save('今天天气不错');
    expect(saved.id.startsWith(first.prefix)).toBe(true);
    expect(summaryInput(await read(), '小齐', date, days[date], '第一版').previous).toEqual(saved);
    expect(summaryInput(await read(), '小齐', date, days[date], '另一版').previous).toBeUndefined();
});

it.each(['编辑', '撤回', '改日', '移到群聊', '换人'])('批量总结写入前核对本日原文，%s后不写入过时结果', async change => {
    const { character, read } = await setup('summary-race-' + change);
    const row = { id: 301, charId: character.id, timestamp: new Date(2026, 11, 1, 14).getTime(),
        role: 'user', type: 'text', content: '明天见' } as Message;
    const db = await openDB();
    db.transaction('messages', 'readwrite').objectStore('messages').put(row);
    const old = summaryInput(character, '小齐', date, [row], '日记');
    const store = db.transaction('messages', 'readwrite').objectStore('messages');
    if (change === '撤回') store.delete(row.id);
    else store.put({ ...row, ...(change === '换人' ? { charId: 'someone' } : change === '移到群聊' ? { groupId: 'room' }
        : change === '改日' ? { timestamp: new Date(2026, 11, 2, 14).getTime() } : { content: '改天见' }) });
    await expect(old.save('明天有约')).rejects.toThrow('原文已变化');
    expect((await read()).memories).toEqual([]);
});

it('模板保留长日记的末尾和替换符，插入的姓名与正文不做二次替换', () => {
    const raw = '今天'.repeat(100010) + "尾巴 $& $$ $' ${char.name}";
    const result = archivePrompt('${dateStr} ${char.name} ${userProfile.name} ${rawLog}', date, '${rawLog}', 'a$b', raw);
    expect(result).toBe(date + ' ${rawLog} a$b ' + raw);
});

it('按原角色核对即将被隐藏的私聊，编辑、补录或删除中止，新增消息和群聊不妨碍完成', async () => {
    const { character, read } = await setup('summary-original');
    const charId = character.id;
    const db = await openDB();
    const save = async (rows: Partial<Message>[], drop: number[] = []) => {
        const tx = db.transaction('messages', 'readwrite');
        const store = tx.objectStore('messages');
        for (const id of drop) store.delete(id);
        for (const row of rows) store.put({ charId, ...row });
        await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    };
    const source = { id: 3003, charId, timestamp: 32, content: '旧话' } as Message;
    const day = await dailySummary(character, 'archive', date, [3003], '旧话', '模板').save('摘要');
    const hide = () => commitMemorySummary(charId, {
        kind: 'hide', before: 3004, processed: [day], total: 1, editsConfirmed: false,
        sources: [source], format: m => m.content,
    });
    await expect(hide()).rejects.toThrow('原文有变化');
    await save([{ ...source, content: '修改' }]);
    await expect(hide()).rejects.toThrow('原文有变化');
    await save([source, { id: 3002, content: '补录' }]);
    await expect(hide()).rejects.toThrow('原文有变化');
    await save([{ id: 3002, groupId: 'group' }, { id: 3004, content: '新话' }]);
    expect(await hide()).toBe(true);
    expect((await read()).hideBeforeMessageId).toBe(3004);
    await save([], [3002, 3003, 3004]);
});
