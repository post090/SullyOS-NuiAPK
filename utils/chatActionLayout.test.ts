import {it,expect} from 'vitest';
import {normalizeChatInputPreferences} from './chatInputPreferences';
import {actions, defaultActions, swapActions} from './chatActionLayout';
it('自定义常用项导入保留跨页顺序，隔离角色，拒绝无效入口', () => {
    const dirty = {shared:['bad','image','image',...defaultActions,'api-hub'], personal:{a:['favorites','settings'], b:[null,'constructor']}};
    const prefs = normalizeChatInputPreferences({actionLayout:dirty});
    expect(prefs.actionLayout).toEqual({shared:[...defaultActions,'api-hub'],personal:{a:['favorites','settings']}});
    const roundtrip = normalizeChatInputPreferences(JSON.parse(JSON.stringify(prefs)));
    expect(roundtrip).toEqual(prefs);
    expect(swapActions(defaultActions,0,1).slice(0,2)).toEqual(['send-voice','image']);
    expect(defaultActions[0]).toBe('image');
});

it('通用与角色布局可独立保留全部入口，空布局仍按原规则恢复', () => {
    const shared = Object.keys(actions);
    const personal = {a: [...shared].reverse(), b: ['poke','image']};
    const saved = JSON.stringify({actionLayout: {shared, personal}});
    expect(normalizeChatInputPreferences(JSON.parse(saved)).actionLayout).toEqual({shared, personal});
    expect(normalizeChatInputPreferences({actionLayout: {shared: [], personal: {a: []}}}).actionLayout)
        .toEqual({shared: defaultActions, personal: {}});
});
