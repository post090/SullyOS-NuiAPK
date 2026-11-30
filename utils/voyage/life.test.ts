import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterProfile } from '../../types';
import type { TravelInvitation } from './letter';
import type { VoyageStop } from './itinerary';
import { getDailyScheduleForChar } from '../dailySchedule';
import { buildScheduleInjection } from '../scheduleInjection';
import { extractScheduleChangeDirectives } from '../scheduleChangeParse';
import { getScheduleDateKey } from '../scheduleTime';
import { resolveCharTimeZone } from '../timezone';
import { activeVoyageAt, replaceVoyageRegistrations } from './lifeClock';
import { hasOccupiedVoyageStop, projectVoyageDay, refreshVoyageLives, reviseVoyageStop } from './life';

const io = vi.hoisted(() => ({
    list: vi.fn<()=>Promise<TravelInvitation[]>>(), writeCloud: vi.fn(), update: vi.fn(), routine: vi.fn(),
}));
vi.mock('./invitations', () => ({ listInvitations: io.list, updateVoyageStopAdjustment: io.update }));
vi.mock('../activeMsgClient', () => ({ ActiveMsgClient: { writeClientStateValue: io.writeCloud, queueAdjustedVoyageStop:vi.fn() } }));
vi.mock('../db', () => ({ DB: { getDailySchedule: io.routine } }));

const stop = (day: number, startLocal: string, place: string, durationMinutes = 40): VoyageStop => ({
    day, startLocal, place, durationMinutes, route: '步行', cost: '免费', weatherPlan: '雨天备选',
    placeNotes: '展品说明', scene: '有一只猫趴在画室的窗台上。', choices: ['看看窗台'], sourceNumbers: [],
});
const createLetter = (): TravelInvitation => ({
    id: 'letter', charId: 'traveler', occasion: 'gift', note: '', sentAt: 0,
    approvedPlan: { version: 1, digest: 'f'.repeat(64), travelDates: {timeZone:'Asia/Tokyo', startDate:'2026-12-01',endDate:'2026-12-03'},
        content:{destination:'东京', outline:'慢游', weather:'多云', alternatives:'室内', sources:[],
            itinerary:{timeZone:'Asia/Tokyo',stops:[stop(1,'10:00','画室'), stop(1,'23:30','夜班列车',120),stop(3,'10:15','旧书店')]}}},
    journey:{jobId:'b'.repeat(64),registeredAt:Date.UTC(2026,10,15), status:'scheduled',experiences:[]},
});
const char = {id:'traveler', customTimezoneEnabled:true,customTimezone:'America/Chicago'} satisfies Partial<CharacterProfile>;
const start = new Date('2026-12-01T00:00:00+09:00');
let letter: TravelInvitation;
beforeEach(async () => {
    letter = createLetter();
    vi.clearAllMocks();
    io.routine.mockResolvedValue(null);
    io.list.mockImplementation(async()=>[letter]);
    io.update.mockImplementation(async (_id,_char,_job,i,adjustment)=>{
        letter = { ...letter, journey:{...letter.journey!, adjustments:{...letter.journey?.adjustments,[i]:adjustment}}};
        return letter;
    });
    await refreshVoyageLives();
});
afterEach(() => { replaceVoyageRegistrations([]); vi.useRealTimers(); });

describe('travel as the character’s daily schedule', () => {
    it('renders an approved future day in destination time and never overwrites a routine schedule', async () => {
        expect(resolveCharTimeZone(char, start)).toBe('Asia/Tokyo');
        expect(getScheduleDateKey(char,start)).toBe('2026-12-01');
        const schedule = await getDailyScheduleForChar(char,start);
        expect(schedule?.date).toBe('2026-12-01');
        expect(schedule?.generatedAt).toBe(letter.journey!.registeredAt);
        expect(schedule?.slots.every(slot => slot.homePosition?.kind === 'away')).toBe(true);
        expect(io.routine).not.toHaveBeenCalled();
        const returned = new Date('2026-12-04T00:00:00+09:00');
        expect(resolveCharTimeZone(char,returned)).toBe('America/Chicago');
        await getDailyScheduleForChar(char,returned);
        expect(io.routine).toHaveBeenCalledWith(char.id,'2026-12-03');
    });
    it('keeps next-day travel and downtime away even without newly scheduled stops', () => {
        const nextMorning = new Date('2026-12-02T11:00:00+09:00');
        const schedule = projectVoyageDay(letter,nextMorning)!;
        expect(schedule.slots.map(s=>[s.startTime,s.activity])).toEqual([['00:00','跨日行程 夜班列车'],['01:30','旅途中的自由时间']]);
        expect(hasOccupiedVoyageStop(letter,nextMorning.getTime())).toBe(false);
        expect(hasOccupiedVoyageStop(letter,new Date('2026-12-02T01:05:00+09:00').getTime())).toBe(true);
        expect(schedule.voyage?.outline).toBe('');
    });
    it('keeps planned scenes and exact future times out of chat, and recognizes only an actual reply', () => {
        const later = new Date('2026-12-01T12:00:00+09:00');
        const beforeReply = buildScheduleInjection(projectVoyageDay(letter,later));
        expect(beforeReply).toContain('画室');
        expect(beforeReply).not.toMatch(/窗台|10:00|23:30|旧书店/);
        expect(beforeReply).toContain('还没有到站经历');
        letter.journey!.experiences.push({ id:'e1', action:'skip',place:'画室',localDate:'2026-12-01',stopIndex:0,
            scheduledAt:later.getTime()-60_000,timestamp:later.getTime(),reply:'我决定留点力气坐夜车。' });
        const afterReply = buildScheduleInjection(projectVoyageDay(letter,later));
        expect(afterReply).toContain('画室（跳过）：我决定留点力气坐夜车。');
        expect(afterReply).not.toMatch(/窗台|23:30/);
    });
    it('excludes unregistered, cancelled, detached, and unacknowledged trips', () => {
        for (const status of [{journey:undefined},{journey:{...letter.journey!, status:'cancelled' as const}},
            {journey:{...letter.journey!,detached:true}},{journey:{...letter.journey!,registrationPending:true}}]) {
            replaceVoyageRegistrations([{...letter,...status}]);
            expect(activeVoyageAt(char.id,start)).toBeUndefined();
        }
    });
    it('posts only future adjustments before the following stop, and supports idempotent retries', async () => {
        vi.useFakeTimers(); vi.setSystemTime(start);
        const time = Date.parse('2026-12-01T11:00:00+09:00');
        const updated = await reviseVoyageStop(letter,0,{scheduledAt:time});
        expect(io.writeCloud).toHaveBeenCalledWith(expect.any(String),'adjust:0',JSON.stringify({planDigest:letter.approvedPlan!.digest,scheduledAt:time}));
        expect(projectVoyageDay(updated,start)?.slots[1].startTime).toBe('11:00');
        await reviseVoyageStop(letter,0,{scheduledAt:time});
        expect(io.writeCloud).toHaveBeenCalledOnce();
        await expect(reviseVoyageStop(letter,0,{scheduledAt:Date.parse('2026-12-01T23:30:00+09:00')})).rejects.toThrow('下一站');
        vi.setSystemTime(time);
        await expect(reviseVoyageStop(letter,0,{skip:true})).rejects.toThrow('已经开始');
        expect(io.writeCloud).toHaveBeenCalledOnce();
    });
    it('keeps the old time when the cloud rejects a change and parses trip changes without giving away the original time', async () => {
        vi.useFakeTimers(); vi.setSystemTime(start);
        io.writeCloud.mockRejectedValueOnce(new Error('offline'));
        await expect(reviseVoyageStop(letter,0,{skip:true})).rejects.toThrow('offline');
        expect(io.update).not.toHaveBeenCalled();
        const parsed = extractScheduleChangeDirectives('晚点去。[[ACTION:CHANGE_SCHEDULE | 旅迹 | 画室 | 延至11:30]]');
        expect(parsed.directives).toEqual([{ startTime:'旅迹',place:'画室',activity:'延至11:30' }]);
        expect(parsed.cleanedText).toBe('晚点去。');
    });
});
