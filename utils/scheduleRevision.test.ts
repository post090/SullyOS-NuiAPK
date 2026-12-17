import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterProfile, DailySchedule } from '../types';
import { DB } from './db';
import { getDailyScheduleForChar } from './dailySchedule';
import { safeFetchJson } from './safeApi';
import { applyMergedRevision, buildScheduleRevisionSection, reviseScheduleForEvent } from './scheduleRevision';

vi.mock('./dailySchedule', () => ({ getDailyScheduleForChar: vi.fn() }));
vi.mock('./safeApi', async importOriginal => ({
    ...await importOriginal<typeof import('./safeApi')>(),
    safeFetchJson: vi.fn(),
}));

const char: CharacterProfile = {
    id: 'schedule-revision-home',
    name: 'A',
    avatar: '',
    description: '',
    systemPrompt: '',
    memories: [],
    scheduleFeatureEnabled: true,
    scheduleConfig: { revisionMode: 'merged' },
    chibiStudio: {home3D: {state: {selected: {}}, hair: {layers: {}, extras: []}}},
};
const schedule: DailySchedule = {
    id: `${char.id}_2026-11-10`, charId: char.id, date: '2026-11-10', generatedAt: new Date(2026, 10, 10, 8).getTime(),
    slots: [
        {startTime: '14:00', activity: '午睡', location: '卧室', homePosition: {kind: 'home', roomId: 'starter-bedroom'}},
        {startTime: '18:00', activity: '做饭', location: '厨房', homePosition: {kind: 'home', roomId: 'starter-kitchen'}},
    ],
};
const revision = {
    reason: '我想先找一本书。',
    changes: [
        {type: 'modify', before: {startTime: '14:00'}, after: {startTime: '14:00', activity: '看书', homePosition: {kind: 'home', roomId: 'starter-study'}}},
        {type: 'add', after: {startTime: '16:00', activity: '散步', location: '公园', homePosition: {kind: 'away'}}},
        {type: 'modify', before: {startTime: '18:00'}, after: {startTime: '18:00', activity: '外卖'}},
        {type: 'add', after: {startTime: '19:00', activity: '喝茶', homePosition: {kind: 'home', roomId: 'deleted'}}},
    ],
};

const planFrom = (section: string) => section.match(/"plan": "(\w+)"/)?.[1];
const revise = () => reviseScheduleForEvent({
    char: {...char, scheduleConfig: {revisionMode: 'standalone'}},
    api: {baseUrl: 'https://test.invalid', apiKey: '', model: 'test'},
    source: 'world', eventSummary: '约了下午看书。',
});

beforeEach(() => {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date(2026, 10, 10, 12));
    vi.mocked(getDailyScheduleForChar).mockResolvedValue(schedule);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('home positions in autonomous schedule revisions', () => {
    it.each(['merged', 'standalone'] as const)('keeps a complete set of locations through %s revisions', async mode => {
        const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
        if (mode === 'merged') {
            const section = await buildScheduleRevisionSection(char);
            expect(section).toContain('changes 中每个 after必须额外包含 homePosition');
            expect(section).toContain('"id":"starter-study"');
            expect(section).toContain('午睡（卧室）');
            await applyMergedRevision({ ...revision, plan: planFrom(section) }, char);
        } else {
            vi.mocked(safeFetchJson).mockResolvedValue({choices: [{message: {content: JSON.stringify(revision)}}]});
            expect(await revise()).toBe(true);
            expect(vi.mocked(safeFetchJson).mock.calls[0][1]?.body).toContain('homePosition');
        }
        expect(save).toHaveBeenCalledOnce();
        expect(save.mock.calls[0][0].slots).toEqual([
            {startTime: '14:00', activity: '看书', location: '书房', homePosition: {kind: 'home', roomId: 'starter-study'}},
            {startTime: '16:00', activity: '散步', location: '公园', homePosition: {kind: 'away'}},
            schedule.slots[1],
        ]);
    });
});

describe('只对模型看到的那一版可编辑日程生效', () => {
    it('不改、不删、不挤占已确认约定，同时保留它下面的原安排', async () => {
        const fixed = {startTime: '14:00', activity: '赴约', contractSourceId: 'booking', contractReplacedSlots: [schedule.slots[0]]};
        vi.mocked(getDailyScheduleForChar).mockResolvedValue({...schedule, slots: [fixed, schedule.slots[1]]});
        const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
        const section = await buildScheduleRevisionSection(char);
        expect(section).toContain('赴约（已确认约定，不可改动）');
        await applyMergedRevision({plan:planFrom(section), changes: [
            revision.changes[0],
            {type:'remove', before:{startTime:'14:00'}},
            {...revision.changes[0], before:{startTime:'18:00'}},
            {type:'add', after:revision.changes[0].after},
            revision.changes[1],
        ]}, char);
        const saved = save.mock.calls[0][0];
        expect(saved.slots[0]).toEqual(fixed);
        expect(saved.slots[2]).toEqual(schedule.slots[1]);
        expect(saved.revisions?.[0].changes.map(c=>c.type)).toEqual(['add']);
    });

    it('仅有约定时不花费一次生成，也不报告修订成功', async () => {
        vi.mocked(getDailyScheduleForChar).mockResolvedValue({...schedule, generatedAt:0});
        expect(await buildScheduleRevisionSection(char)).toBe('');
        expect(await revise()).toBe(false);
        expect(safeFetchJson).not.toHaveBeenCalled();
    });

    it('拒绝冲突、过去、无效时间及无活动的改动', async () => {
        const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
        const changes = ['18:00','11:00','24:00','15:60','21:00'].map(startTime => ({
            ...revision.changes[0], after:{...revision.changes[0].after, startTime, activity:startTime === '21:00' ? ' ' : '看书'},
        }));
        await applyMergedRevision({plan:planFrom(await buildScheduleRevisionSection(char)), changes}, char);
        expect(save).not.toHaveBeenCalled();
    });

    it.each([
        ['次日', {...schedule, id:char.id+'_2026-11-11', date:'2026-11-11'}],
        ['重新生成', {...schedule, generatedAt:schedule.generatedAt+1}],
        ['手改安排', {...schedule, slots:[{...schedule.slots[0], activity:'游泳'}, schedule.slots[1]]}],
    ] satisfies [string, DailySchedule][])('%s后不套用慢回执', async (_, changed) => {
        const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
        const plan = planFrom(await buildScheduleRevisionSection(char));
        vi.mocked(getDailyScheduleForChar).mockResolvedValueOnce(schedule).mockResolvedValue(changed);
        vi.mocked(safeFetchJson).mockResolvedValue({choices:[{message:{content:JSON.stringify(revision)}}]});
        expect(await revise()).toBe(false);
        await applyMergedRevision({...revision, plan}, char);
        expect(save).not.toHaveBeenCalled();
    });

    it.each([
        {finish_reason:'length', message:{content:JSON.stringify(revision)}},
        {finish_reason:'stop', message:{content:'', reasoning_content:JSON.stringify(revision)}},
    ])('不执行思考或截断内容里的修改', async choice => {
        const save = vi.spyOn(DB, 'saveDailySchedule').mockResolvedValue(undefined);
        vi.mocked(safeFetchJson).mockResolvedValue({choices:[choice]});
        expect(await revise()).toBe(false);
        expect(save).not.toHaveBeenCalled();
    });
});
