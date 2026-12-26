import {afterEach, describe, expect, it, vi} from 'vitest';
import type {CharacterProfile, UserProfile, DailySchedule, ScheduleSlot} from '../types';
import {buildHomeSchedulePrompt, fillHomePositions, getHomeScheduleRooms, hasHomeSchedulePositions, homePositionLabel, parseHomePosition} from './homeSchedule';
import {requestDailySchedule} from './scheduleGenerator';
import {DB} from './db';
import {createStarterHome} from '../apps/room3d/starterHome.js';
import catalog from '../public/room3d/catalog.json';
vi.mock('./memoryPalace/pipeline', () => ({injectMemoryPalace: vi.fn()}));
vi.mock('./chatContextRange', () => ({loadCharacterContextRange: async () => ({messages: []})}));

const char = {id: 'home-schedule-test', name: 'A', scheduleFeatureEnabled: true, timeAwarenessEnabled: false,
    chibiStudio: {home3D: {state: {selected: {}}, hair: {layers: {}, extras: []}}},
    homeDefinition: {kind: 'between-worlds', notes: ''}, home3D: {version: 1, activeRoomId: 'study', rooms: [{id: 'study', name: '书房', level: 0, x: 0, z: 0, wall: '#ffffff', items: []}]}} as unknown as CharacterProfile;
const config = {baseUrl: 'https://test.invalid', apiKey: 'test', model: 'test'};
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

function mockGeneration(slots: ScheduleSlot[]) {
    vi.spyOn(DB, 'getScheduleCoverImage').mockResolvedValue(null);
    vi.spyOn(DB, 'getEmojis').mockResolvedValue([]);
    vi.spyOn(DB, 'getAllCharacters').mockResolvedValue([]);
    const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
        choices: [{message: {content: JSON.stringify({slots})}}],
    }), {headers: {'Content-Type': 'application/json'}}));
    vi.stubGlobal('fetch', fetch);
    return {fetch, save};
}

describe('home schedule positions', () => {
    it('拒绝重复、缺漏、删除的房间和多余编号，约定与旅行不要求补位置', () => {
        const rooms = getHomeScheduleRooms(char);
        const base = {slots: [{activity:'逛展'}, {contractSourceId:'fixed'}]} as DailySchedule;
        const row = {index:0, homePosition:{kind:'away'}};
        expect(fillHomePositions(base, rooms, [])).toBeNull();
        expect(fillHomePositions(base, rooms, [row,row])).toBeNull();
        expect(fillHomePositions(base, rooms, [row,{...row,index:1}])).toBeNull();
        expect(fillHomePositions(base, rooms, [{index:0, homePosition:{kind:'home',roomId:'gone'}}])).toBeNull();
        expect(hasHomeSchedulePositions(fillHomePositions(base, rooms, [row]), char)).toBe(true);
        expect(hasHomeSchedulePositions({...base, voyage:{letterId:'voyage'}} as DailySchedule, char)).toBe(true);
    });
    it('requires all slots, rejects deleted rooms and never guesses a room from activity', () => {
        const rooms = getHomeScheduleRooms(char);
        expect(parseHomePosition({kind: 'home', roomId: 'deleted'}, rooms)).toBeUndefined();
        expect(parseHomePosition({kind: 'away', roomId: 'study'}, rooms)).toEqual({kind: 'away'});
        expect(hasHomeSchedulePositions({slots: [{startTime: '10:00', activity: '书房直播'}]} as DailySchedule, char)).toBe(false);
        expect(buildHomeSchedulePrompt(rooms)).toContain('"id":"study"');
    });
    it.each(['lifestyle', 'mindful'] as const)('generates and persists room IDs for %s schedules', async scheduleStyle => {
        const {fetch, save} = mockGeneration([
            {startTime: '09:00', activity: '直播', homePosition: {kind: 'home', roomId: 'study'}},
            {startTime: '14:00', activity: '外出', homePosition: {kind: 'away'}},
        ]);
        await DB.saveCharacter({...char, scheduleStyle});
        const result = await requestDailySchedule({...char, scheduleStyle}, {name: 'U'} as UserProfile, config, true, 'home');
        expect(hasHomeSchedulePositions(result, char)).toBe(true);
        expect(result?.slots[0]).toEqual({startTime: '00:00', activity: '自由安排', unplanned: true});
        const moved = { ...result!.slots[0], startTime: '01:30' };
        expect(hasHomeSchedulePositions({ ...result!, slots: [moved] }, char)).toBe(true);
        expect(hasHomeSchedulePositions({ ...result!, slots: [{ ...moved, activity: '打扫书房' }] }, char)).toBe(false);
        expect(save).toHaveBeenCalledOnce();
        const messages=JSON.parse(fetch.mock.calls[0][1].body).messages;
        expect(messages.filter((message:{content:string})=>message.content.includes('每个 slots 项必须额外包含 homePosition'))).toHaveLength(1);
        expect(messages.at(-1).content).toContain('"startTime": "00:00"');
        expect(messages.at(-1).content).toContain('"preDawn"');
    });
    it('schedules before home setup and recognizes the same rooms after choosing a palette', async () => {
        const unbuilt = {...char, home3D: undefined, homeDefinition: undefined};
        vi.spyOn(DB, 'getDailySchedule').mockResolvedValue(null);
        const {fetch, save} = mockGeneration([
            {startTime: '09:00', activity: '看书', homePosition: {kind: 'home', roomId: 'starter-study'}},
            {startTime: '14:00', activity: '散步', location: '公园', homePosition: {kind: 'away'}},
        ]);
        await DB.saveCharacter(unbuilt);
        const result = await requestDailySchedule(unbuilt, {name: 'U'} as UserProfile, config, true, 'home');
        expect(result?.slots.filter(s=>!s.unplanned).map(slot => homePositionLabel(slot, unbuilt))).toEqual(['书房', '外出　公园']);
        expect(save).toHaveBeenCalledWith(result, 'empty');
        const messages = JSON.parse(fetch.mock.calls[0][1].body).messages;
        expect(messages.some((message: {content: string}) => message.content.includes('"id":"starter-study"'))).toBe(true);
        expect(hasHomeSchedulePositions(result, {...unbuilt, home3D: createStarterHome(catalog, 'aqua')})).toBe(true);
    });
    it('keeps the regular schedule format for roles with no confirmed home figure', async () => {
        const {fetch, save} = mockGeneration([{startTime: '09:00', activity: '看书', location: '图书馆'}]);
        const unconfirmed = {...char, chibiStudio: {room: {state: {selected: {}}}}};
        await DB.saveCharacter(unconfirmed);
        const result = await requestDailySchedule(unconfirmed, {name: 'U'} as UserProfile, config, true, 'home');
        expect(result?.slots[1]).toMatchObject({activity: '看书', location: '图书馆'});
        expect(result?.slots[1]).not.toHaveProperty('homePosition');
        expect(save).toHaveBeenCalledWith(result, 'empty');
        const messages = JSON.parse(fetch.mock.calls[0][1].body).messages;
        expect(messages.some((message: {content: string}) => message.content.includes('homePosition'))).toBe(false);
    });
    it('叠加的契约约定不要求房间；只有契约、没有作息的仍算没生成', () => {
        const pact = {startTime: '15:00', activity: '看展', contractSourceId: 'task:1'};
        const home = {startTime: '09:00', activity: '早饭', homePosition: {kind: 'home' as const, roomId: char.home3D!.rooms[0].id}};
        const day = (slots: DailySchedule['slots']) => ({id: 'd', charId: char.id, date: '2026-12-23', generatedAt: 1, slots});
        expect(hasHomeSchedulePositions(day([home, pact]), char)).toBe(true);
        expect(hasHomeSchedulePositions(day([home, {...pact, contractReplacedSlots: [{startTime: '15:00', activity: '午睡'}]}]), char)).toBe(false);
        expect(hasHomeSchedulePositions(day([pact]), char)).toBe(false);
    });
    it('preserves the old schedule when generation omits positions', async () => {
        const {save} = mockGeneration([{startTime: '09:00', activity: '直播'}]);
        await DB.saveCharacter(char);
        await expect(requestDailySchedule(char, {name: 'U'} as UserProfile, config, true, 'home')).rejects.toThrow('原日程已保留');
        expect(save).not.toHaveBeenCalled();
    });
});
