import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import type { CharacterProfile, GroupProfile } from '../types';
import { chatOptions, groupOptions } from './chatSettingsDraft';
import { editSettings, SettingsChanged, settingsMatch } from './settingsEdit';

afterEach(() => vi.unstubAllGlobals());

it('私聊只提交改过的项，同一字段的分歧才询问', () => {
    const initial = chatOptions({ contextLimit: 120 } as CharacterProfile);
    const draft = { ...initial, hideSystemLogs: true, contextLimit: 280 };
    const current = { ...initial, htmlModeCustomPrompt: '刚修改', contextLimit: 200 };
    expect(editSettings(initial, draft, current)).toEqual({
        patch: { contextLimit: 280, hideSystemLogs: true },
        conflicts: ['contextLimit'],
    });
    expect(editSettings(initial, draft, draft).conflicts).toEqual([]);
    expect(editSettings(initial, initial, current)).toEqual({patch: {}, conflicts: []});
    const fresh = { ...current, contextLimit: 320 };
    expect(settingsMatch(fresh, { contextLimit: 200 })).toBe(false);
    expect(settingsMatch(fresh, { hideSystemLogs: false })).toBe(true);
});

it('群资料编辑不覆盖后来加入的成员，冲突和已解散的群都不写回', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    const { DB, openDB } = await import('./db');
    const database = await openDB();
    const group: GroupProfile = {id: 'g', name: '群', members: ['a'], createdAt: 1};
    const initial = groupOptions(group);
    try {
        await DB.saveGroup(group);
        await DB.updateGroup('g', {members: ['a', 'b'], translationEnabled: true});
        const {patch} = editSettings(initial, {...initial, name: '书友'}, initial);
        const saved = await DB.updateGroup('g', latest => {
            if (!settingsMatch(groupOptions(latest), {name: initial.name})) throw new SettingsChanged('群设置');
            return patch;
        });
        expect(saved).toMatchObject({name:'书友', members:['a','b'], translationEnabled:true});
        await expect(DB.updateGroup('g', latest => {
            if (latest.name !== group.name) throw new SettingsChanged('群设置');
            return {name: '旧修改'};
        })).rejects.toBeInstanceOf(SettingsChanged);
        expect((await DB.getGroups())[0].name).toBe('书友');
        await DB.deleteGroup('g');
        expect(await DB.updateGroup('g', {name: '旧修改'})).toBeUndefined();
        expect(await DB.getGroups()).toEqual([]);
    } finally {
        database.close();
    }
});
