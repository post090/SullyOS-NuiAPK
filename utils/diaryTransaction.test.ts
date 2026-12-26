import {expect, it, vi} from 'vitest';
import {DB} from './db';
import type {BankTransaction, DiaryEntry, CharacterProfile} from '../types';

const entry: DiaryEntry = {
    id: 'day', charId:'journal-owner', date:'2026-12-11', timestamp:1, isArchived:false,
    userPage:{text:'散步', paperStyle:'grid', stickers:[]},
    charPage:{text:'晚霞', paperStyle:'grid', stickers:[]},
};
const card = {type:'diary_card', date:entry.date, userText:'散步'};
const list = () => DB.getDiariesByCharId(entry.charId);

it('记账事务在写请求成功后中止，调用者不能收到成功',async () => {
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,key){
        const req = original.call(this,value,key);
        if (this.name==='bank_transactions') req.addEventListener('success',()=>this.transaction.abort());
        return req;
    });
    const record = {id:'aborted',amount:12} as BankTransaction;
    try { await expect(DB.saveTransaction(record)).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await DB.getRawStoreData('bank_transactions')).not.toContainEqual(record);
});

it('交换与重新保存复用一张卡片，删除事务中断时双方都保留，重试一起删除', async () => {
    await DB.saveDiary(entry);
    const saved = await DB.saveDiary(entry, card);
    const id = saved.chatCardMessageId!;
    const updated = await DB.saveDiary({...saved,userPage:{...saved.userPage,text:'爬山'}},{...card,userText:'爬山'});
    expect(updated.chatCardMessageId).toBe(id);
    expect((await DB.getMessageById(id))?.metadata?.scoreCard.userText).toBe('爬山');
    const original = IDBObjectStore.prototype.delete;
    const spy = vi.spyOn(IDBObjectStore.prototype,'delete').mockImplementation(function(this:IDBObjectStore,key){
        const req = original.call(this,key);
        if (this.name==='messages') req.addEventListener('success',()=>this.transaction.abort());
        return req;
    });
    try { await expect(DB.deleteDiary(updated)).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await list()).toEqual([updated]);
    expect(await DB.getMessageById(id)).toBeTruthy();
    await DB.deleteDiary(updated);
    expect(await list()).toEqual([]);
    expect(await DB.getMessageById(id)).toBeFalsy();
});

it('异地换了信纸，回信和聊天卡片都沿用新信纸，已归档标记保留', async () => {
    await DB.saveCharacter({ id:entry.charId, name:'日记测试', memories:[] } as unknown as CharacterProfile);
    const base = { ...entry, id:'change-during-reply', charPage: undefined };
    const latest = { ...base, userPage: { ...base.userPage, paperStyle:'pink' }, isArchived:true };
    await DB.saveDiary(latest);
    const saved = await DB.saveDiary({ ...base, charPage:entry.charPage },
        row => ({...card, userPaperStyle:row.userPage.paperStyle}), {base, reply:true});
    expect(saved.userPage).toEqual(latest.userPage);
    expect(saved.isArchived).toBe(true);
    expect(JSON.parse((await DB.getMessageById(saved.chatCardMessageId!))!.content).userPaperStyle).toBe('pink');
    await DB.deleteDiary(saved);
});

it('回复期间原文改变或日记被删，过期的写入不能覆盖或恢复它', async () => {
    const base = { ...entry, id:'stale-reply', charPage:undefined };
    const current = { ...base, userPage: { ...base.userPage, text:'我改过啦' } };
    await DB.saveCharacter({ id:entry.charId, name:'日记测试', memories:[] } as unknown as CharacterProfile);
    await DB.saveDiary(current);
    const makeCard = vi.fn(() => card);
    await expect(DB.saveDiary({ ...base, charPage:entry.charPage },makeCard,{base,reply:true})).rejects.toThrow('已被修改或删除');
    expect(makeCard).not.toHaveBeenCalled();
    expect(await list()).toContainEqual(current);
    await DB.deleteDiary(current);
    await expect(DB.saveDiary(base, undefined, {base})).rejects.toThrow('已被修改或删除');
    expect((await list()).some(d=>d.id===base.id)).toBe(false);
});

it('错误关联到另一个角色的卡片时不会误删或改写', async () => {
    const id = await DB.saveMessage({charId:'other',role:'system',type:'score_card',content:JSON.stringify(card),metadata:{source:'journal-exchange',scoreCard:card}});
    const wrong = {...entry,id:'broken',chatCardMessageId:id};
    await DB.saveDiary(wrong);
    await expect(DB.saveDiary(wrong,card)).rejects.toThrow();
    await expect(DB.deleteDiary(wrong)).rejects.toThrow();
    expect(await list()).toContainEqual(wrong);
    expect((await DB.getMessageById(id))?.charId).toBe('other');
});
