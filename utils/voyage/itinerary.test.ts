import { describe, expect, it } from 'vitest';
import { readItinerary } from './itinerary';
import { readTravelDates } from './reviewDates';

const stop = {
    day: 2, startLocal: '19:00', durationMinutes: 90, place: '小剧场',
    route: '步行到剧场', cost: '票价待公布', weatherPlan: '雨天走连廊', placeNotes: '场馆演出季',
    scene: '台上的木椅在灯光里留下长影。', choices: ['留下看演出', '去河边散步'], sourceNumbers: [1],
};
const itinerary = (fields: Record<string, unknown>) =>
    readItinerary({ timeZone: 'Asia/Shanghai', stops: [{ ...stop, ...fields }] }, 1);

describe('分站节奏与已核实的演出日期', () => {
    it('区分旧稿未提供的自由时间与固定演出的零分钟', () => {
        expect(itinerary({}).stops[0]).not.toHaveProperty('flexibleMinutes');
        expect(itinerary({ effort: 'gentle', flexibleMinutes: 0 }).stops[0]).toMatchObject({ effort: 'gentle', flexibleMinutes: 0 });
        expect(() => itinerary({ flexibleMinutes: 91 })).toThrow(/自由支配/);
        expect(() => itinerary({ effort: 'unknown' })).toThrow(/强度/);
    });
    it('第 2 天的场次可以跨月，缺场次时不能确认那个出发日', () => {
        const plan = itinerary({ availableOn: ['2028-03-01', '2028-03-03'] });
        expect(readTravelDates('2028-02-29', '2028-03-01', plan).startDate).toBe('2028-02-29');
        expect(() => readTravelDates('2028-03-01', '2028-03-03', plan)).toThrow(/没有已核实的场次/);
        expect(readTravelDates('2028-03-02', '2028-03-03', plan).endDate).toBe('2028-03-03');
    });
    it('拒绝无效和重复的场次日期', () => {
        for (const availableOn of [[], ['2027-02-29'], ['2028-03-03', '2028-03-03']]) {
            expect(() => itinerary({ availableOn })).toThrow(/可到访日期/);
        }
    });
});
