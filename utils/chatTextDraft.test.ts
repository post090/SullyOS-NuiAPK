import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../types';
import { ChatTextDraft, chatTextDraft } from './chatTextDraft';

const quote = { id: 1, charId: 'a', content: '引用' } as Message;

function setup(key = 'chat_draft_a') {
    const entries = new Map<string, string>();
    const storage = {
        getItem: (name: string) => entries.get(name) ?? null,
        setItem: (name: string, value: string) => { entries.set(name, value); },
        removeItem: (name: string) => { entries.delete(name); },
    };
    const composer = new ChatTextDraft(key, storage);
    composer.edit('  消息  ');
    composer.setReplyTarget(quote);
    const draft = composer.snapshot();
    const committed = vi.fn();
    let resolve!: (id: number) => void;
    let reject!: (error: Error) => void;
    const write = new Promise<number>((ok, fail) => { resolve = ok; reject = fail; });
    const save = vi.fn(() => write);
    return { key, storage, composer, draft, committed, resolve, reject, save };
}

describe('私聊文字发送', () => {
    it('删除角色后写库失败也不重新写回原草稿', async () => {
        const char = 'deleting';
        const key = 'chat_draft_' + char;
        const composer = chatTextDraft(key);
        const leave = composer.subscribe(() => {});
        composer.edit('本机原文');
        const first = composer.submit(composer.snapshot(), async () => { throw new Error('abort'); }, vi.fn());
        composer.edit('新稿');
        ChatTextDraft.forget(char);
        await expect(first).rejects.toThrow('abort');
        leave();
        expect(localStorage.getItem('chat_recovery_' + char)).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();
        expect(chatTextDraft(key).snapshot().input).toBe('');
    });

    it('提交前保留本地原文，输入框立即可用，连按及过期回调只写一次', async () => {
        const { key, storage, composer, draft, committed, resolve, save } = setup();
        const sent = composer.submit(draft, save, committed);
        expect(composer.snapshot()).toEqual({ input: '', replyTarget: null });
        expect(storage.getItem(key)).toBe(draft.input);
        await composer.submit(draft, save, committed);
        expect(committed).not.toHaveBeenCalled();
        resolve(7);
        expect(await sent).toBe(7);
        expect(storage.getItem(key)).toBeNull();
        await composer.submit(draft, save, committed);
        expect(save).toHaveBeenCalledTimes(1);
        expect(committed).toHaveBeenCalledTimes(1);
    });

    it('切换角色后回到原会话，写入中不重复装载，回滚恢复未裁剪原文及引用', async () => {
        const { key, composer, draft, committed, reject, save } = setup();
        const leave = composer.subscribe(() => {});
        const sent = composer.submit(draft, save, committed);
        leave();
        const other = setup('chat_draft_b').composer;
        other.edit('另一条');
        expect(chatTextDraft(key).snapshot().input).toBe('');
        reject(new Error('quota'));
        await expect(sent).rejects.toThrow('quota');
        expect(committed).not.toHaveBeenCalled();
        expect(chatTextDraft(key).snapshot()).toEqual(draft);
        expect(other.snapshot().input).toBe('另一条');
        await composer.submit(composer.snapshot(), async () => 2, committed);
    });

    it('同一角色重新输入相同原文并引用新消息，旧提交不清新稿', async () => {
        const { key, storage, composer, draft, committed, resolve, save } = setup();
        const sent = composer.submit(draft, save, committed);
        composer.edit(draft.input);
        composer.setReplyTarget({ ...quote, id: 2 });
        const next = composer.snapshot();
        resolve(1);
        await sent;
        expect(composer.snapshot()).toBe(next);
        expect(storage.getItem(key)).toBe(draft.input);
    });

    it('旧稿失败时不覆盖新稿，新稿提交后取回旧稿及引用', async () => {
        const { key, storage, composer, draft, committed, reject, save } = setup();
        const sent = composer.submit(draft, save, committed);
        composer.edit('下一条');
        reject(new Error('offline'));
        await expect(sent).rejects.toThrow('offline');
        expect(composer.snapshot()).toEqual({ input: '下一条', replyTarget: null });
        expect(storage.getItem(key)).toBe('下一条');
        await composer.submit(composer.snapshot(), async () => 2, committed);
        expect(composer.snapshot()).toEqual(draft);
        expect(storage.getItem(key)).toBe(draft.input);
    });

    it('本地草稿配额用尽且消息事务失败，仍可从内存取回原文和引用', async () => {
        const { storage, composer, committed, reject, save } = setup();
        storage.setItem = () => { throw new Error('quota'); };
        expect(() => composer.edit('未写入的新稿')).toThrow('quota');
        const draft = composer.snapshot();
        const sent = composer.submit(draft, save, committed);
        reject(new Error('abort'));
        await expect(sent).rejects.toThrow('abort');
        expect(composer.snapshot()).toEqual({ input: '未写入的新稿', replyTarget: quote });
        expect(committed).not.toHaveBeenCalled();
    });

    it('提交后刷新失败，不还原已发送消息，也不重复提交', async () => {
        const { key, storage, composer, draft, committed, resolve, save } = setup();
        const sent = composer.submit(draft, save, committed).then(() => { throw new Error('refresh'); });
        resolve(1);
        await expect(sent).rejects.toThrow('refresh');
        expect(committed).toHaveBeenCalledTimes(1);
        expect(composer.snapshot()).toEqual({ input: '', replyTarget: null });
        expect(storage.getItem(key)).toBeNull();
        await composer.submit(draft, save, committed);
        expect(save).toHaveBeenCalledTimes(1);
    });

    it('多条失败后重开，不发送即可轮换、编辑和再重开，只保存引用编号', async () => {
        const { key, storage, composer, committed, reject, save } = setup();
        composer.setReplyTarget({ ...quote, type: 'image', content: 'data:image/png;base64,fixture' });
        const first = composer.submit(composer.snapshot(), save, committed);
        composer.edit('第二条');
        const second = composer.submit(composer.snapshot(), save, committed);
        composer.edit('新稿');
        composer.setReplyTarget({ ...quote, id: 2 });
        reject(new Error('abort'));
        await Promise.allSettled([first, second]);
        expect(JSON.parse(storage.getItem('chat_recovery_a')!)).toEqual([
            { input: '新稿', replyId: 2 }, { input: '  消息  ', replyId: 1 }, { input: '第二条' },
        ]);
        const reopened = new ChatTextDraft(key, storage);
        expect(reopened.count).toBe(2);
        reopened.cycle();
        await reopened.resolveReply(1, async () => quote, false);
        expect(reopened.snapshot().replyTarget).toBe(quote);
        reopened.edit('改过的第一条');
        reopened.cycle();
        expect(reopened.snapshot().input).toBe('第二条');
        reopened.cycle();
        expect(reopened.snapshot()).toMatchObject({ input: '新稿', replyId: 2 });
        const again = new ChatTextDraft(key, storage);
        again.cycle();
        expect(again.snapshot()).toMatchObject({ input: '改过的第一条', replyId: 1 });
        expect(storage.getItem(key)).toBe('改过的第一条');
        expect(save).toHaveBeenCalledTimes(2);
        expect(committed).not.toHaveBeenCalled();
    });

    it('找不到原私聊引用时保留正文，显式取消后才能发送，成功后重开不复活', async () => {
        const { key, storage, composer, draft, committed, reject, save } = setup();
        const sent = composer.submit(draft, save, committed);
        reject(new Error('abort'));
        await expect(sent).rejects.toThrow('abort');
        expect(composer.replyToCheck).toBe(1);
        await composer.resolveReply(1, async () => { throw new Error('offline'); }, false);
        expect(composer.replyError).toBe('引用读取失败');
        const reopened = new ChatTextDraft(key, storage);
        for (const other of [null, { ...quote, charId: 'b' }, { ...quote, groupId: 'g' }, { ...quote, id: 2 }]) {
            await reopened.resolveReply(1, async () => other, false);
            expect(reopened.replyError).toBe('找不到原引用');
            expect(reopened.snapshot().replyTarget).toBeNull();
        }
        await reopened.submit(reopened.snapshot(), save, committed);
        expect(save).toHaveBeenCalledTimes(1);
        const lookup = reopened.resolveReply(1, async () => quote, false);
        reopened.setReplyTarget(null);
        await lookup;
        expect(reopened.snapshot()).toEqual({ input: draft.input, replyTarget: null });
        await reopened.submit(reopened.snapshot(), async () => 3, committed);
        expect(storage.getItem('chat_recovery_a')).toBeNull();
        expect(new ChatTextDraft(key, storage).snapshot().input).toBe('');
    });

    it('存储不可读时离开再回来仍可切换两条内存草稿', async () => {
        const { storage, reject, save, committed } = setup();
        storage.getItem = () => { throw new Error('blocked'); };
        const key = 'chat_draft_blocked';
        const composer = new ChatTextDraft(key, storage);
        const leave = composer.subscribe(() => {});
        composer.edit('旧稿');
        const sent = composer.submit(composer.snapshot(), save, committed);
        composer.edit('新稿');
        leave();
        reject(new Error('offline'));
        await expect(sent).rejects.toThrow('offline');
        expect(chatTextDraft(key).storageWarning).toContain('仅在本页');
        composer.cycle();
        expect(chatTextDraft(key).snapshot().input).toBe('旧稿');
        composer.cycle();
        expect(chatTextDraft(key).snapshot().input).toBe('新稿');
    });

    it('桌宠在写入期间或离开后追加内容，不重复待发送正文，不覆盖失败稿', async () => {
        const { key, storage, composer, draft, committed, reject, save } = setup();
        const sent = composer.submit(draft, save, committed);
        storage.setItem(key, draft.input + '\n桌宠一');
        composer.reload();
        expect(composer.snapshot().input).toBe('桌宠一');
        reject(new Error('abort'));
        await expect(sent).rejects.toThrow('abort');
        storage.setItem(key, '桌宠一\n桌宠二');
        const reopened = new ChatTextDraft(key, storage);
        expect(reopened.snapshot().input).toBe('桌宠一\n桌宠二');
        reopened.cycle();
        expect(reopened.snapshot().input).toBe(draft.input);
    });
});
