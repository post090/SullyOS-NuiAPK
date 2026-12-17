import { describe, expect, it } from 'vitest';
import type { CharacterProfile, Message } from '../types';
import { DB } from './db';
import { storyTheaterThreadId } from './storyTheater';
import { loadStoryActorContext, replaceStoryTheaterReply } from './storyTheaterReply';

describe('剧情重写上下文和保存', () => {
    it('本剧情的用户/助手镜像都不回流，仍保留其他来源和剧情的可见原文', async () => {
        const char = { id: 'reroll-actor', contextRangeMode: 'manual', contextLimit: 20, contextRangePolicyVersion: 1 } as CharacterProfile;
        for (const [content, metadata] of [
            ['私聊', { source: 'chat' }],
            ['别的剧情', { source: 'story_theater_memory', theaterId: 'other' }],
            ['本轮输入', { source: 'story_theater_memory', theaterId: 'current' }],
            ['旧回复', { source: 'story_theater_memory', theaterId: 'current' }],
        ] as const) await DB.saveMessage({ charId: char.id, role: 'assistant', type: 'text', content, metadata });
        expect((await loadStoryActorContext(char, 'current', 20)).map(message => message.content)).toEqual(['私聊', '别的剧情']);
    });
    const seed = async (id: string): Promise<Message> => {
        const charId = storyTheaterThreadId(id);
        const row = { role: 'assistant', type: 'text', content: '旧回复' } as const;
        const centralId = await DB.saveMessage({ ...row, charId, metadata: { source: 'story_theater', theaterId: id } });
        const actor = charId + '-actor';
        const mirrorId = await DB.saveMessage({ ...row, charId: actor, metadata: { source: 'story_theater_memory', theaterId: id, theaterCentralId: centralId } });
        await DB.updateMessageMetadata(centralId, prev => ({ ...prev, theaterMirrorIds: { [actor]: mirrorId } }));
        return (await DB.getMessagesByCharId(charId, true))[0];
    };
    it('成功后原位原子替换，中央正文和镜像不会多出一条', async () => {
        const old = await seed('reroll-save');
        await replaceStoryTheaterReply(old.charId, old, '新回复', { theaterPromptTokens: 123 });
        const rows = await DB.getMessagesByCharId(old.charId, true);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: old.id, content: '新回复', metadata: { theaterPromptTokens: 123 } });
        expect((await DB.getMessagesByCharId(old.charId + '-actor', true))[0].content).toBe('新回复');
    });
    it('任意镜像在请求期间被编辑，整个事务回滚保留用户修改和原正文', async () => {
        const old = await seed('reroll-conflict');
        const mirrorId = old.metadata.theaterMirrorIds[old.charId + '-actor'];
        await DB.updateMessage(mirrorId, '手动编辑');
        await expect(replaceStoryTheaterReply(old.charId, old, '新回复', {})).rejects.toThrow('已被修改');
        expect((await DB.getMessagesByCharId(old.charId, true))[0].content).toBe('旧回复');
        expect((await DB.getMessagesByCharId(old.charId + '-actor', true))[0].content).toBe('手动编辑');
    });
    it('编辑和重写跳过同文私聊、其他剧场、错角色和其他楼层', async () => {
        const theaterId = 'reroll-import';
        const old = await seed(theaterId);
        const row = { role: old.role, type: old.type, content: old.content };
        const metadata = { source: 'story_theater_memory', theaterId, theaterCentralId: old.id };
        const stale = {
            chat: await DB.saveMessage({ ...row, charId: 'chat' }),
            other: await DB.saveMessage({ ...row, charId: 'other', metadata: { ...metadata, theaterId: 'elsewhere' } }),
            wrong: await DB.saveMessage({ ...row, charId: 'another', metadata }),
            previous: await DB.saveMessage({ ...row, charId: 'previous', metadata: { ...metadata, theaterCentralId: old.id + 1 } }),
        };
        await DB.updateMessageMetadata(old.id, prev => ({ ...prev, theaterMirrorIds: { ...prev.theaterMirrorIds, ...stale } }));
        const floor = (await DB.getMessagesByCharId(old.charId, true))[0];
        await replaceStoryTheaterReply(old.charId, floor, '编辑后');
        expect((await DB.getMessageById(old.id))?.content).toBe('编辑后');
        for (const id of Object.values(stale)) expect((await DB.getMessageById(id))?.content).toBe(old.content);
    });
});
