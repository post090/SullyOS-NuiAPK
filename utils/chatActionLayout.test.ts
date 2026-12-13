import {it,expect} from 'vitest';
import {normalizeChatInputPreferences} from './chatInputPreferences';
import {defaultActions, swapActions} from './chatActionLayout';
it('自定义常用项导入保留顺序，限八项，隔离角色，拒绝无效入口', () => {
    const dirty = {shared:['bad','image','image',...defaultActions,'api-hub'], personal:{a:['favorites','settings'], b:[null,'constructor']}};
    const prefs = normalizeChatInputPreferences({actionLayout:dirty});
    expect(prefs.actionLayout).toEqual({shared:defaultActions,personal:{a:['favorites','settings']}});
    const roundtrip = normalizeChatInputPreferences(JSON.parse(JSON.stringify(prefs)));
    expect(roundtrip).toEqual(prefs);
    expect(swapActions(defaultActions,0,1).slice(0,2)).toEqual(['send-voice','image']);
    expect(defaultActions[0]).toBe('image');
});
