import { describe, expect, it } from 'vitest';
import { readItinerary } from './itinerary';
import { readTravelDates, voyageOptionAvailableOn } from './reviewDates';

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

describe('预设路段', () => {
    const stops = ['画廊', '河堤', '港口'].map((place, index) => ({
        ...stop, place, reviewLabel: place, day: 1, startLocal: ['09:00', '12:00', '18:00'][index], durationMinutes: 40,
    }));
    const option = {
        id: 'late-river', label: '再看一会儿展', condition: '能赶上中午的班车', impact: '午餐推迟，仍从港口离开',
        rejoinRoute: '从东岸坐傍晚班车到港口', stops: [{...stops[1], startLocal:'14:00', route:'坐午后班车到东岸'}],
    };
    const fork = {atStop:0, rejoinAt:2, defaultLabel:'直接去河堤', defaultCondition:'天气适合步行', options:[option]};
    const read = (branches:unknown, main = stops) => readItinerary({timeZone:'Asia/Shanghai', stops:main, branches}, 1);

    it('独立保存分支的站点、接驳与回接，旧稿维持原样', () => {
        const plan = read([fork]);
        expect(plan.stops[1].startLocal).toBe('12:00');
        expect(plan.branches).toEqual([fork]);
        expect(readItinerary({timeZone:'Asia/Shanghai', stops}, 1)).not.toHaveProperty('branches');
    });
    it('拒绝倒流、嵌套、跨过共同接驳、重复或缺项的选项', () => {
        for (const fields of [{rejoinAt:0}, {atStop:-1}, {rejoinAt:4}, {options:[]}, {defaultCondition:''}]) {
            expect(() => read([{...fork,...fields}])).toThrow();
        }
        expect(() => read([fork, {...fork, atStop:1}])).toThrow(/重叠/);
        for (const fields of [{id:'default'}, {label:fork.defaultLabel}, {impact:''}, {rejoinRoute:''}, {stops:[]},
            {stops:[{...stop,day:1,startLocal:'09:00'}]}, {stops:[{...stop,day:1,startLocal:'17:59'}]},
            {stops:[option.stops[0],option.stops[0]]}, {stops:[{...option.stops[0],sourceNumbers:[2]}]}]) {
            expect(() => read([{...fork, options:[{...option,...fields}]}])).toThrow();
        }
        expect(() => read([{...fork,options:[option,option]}])).toThrow(/唯一/);
        expect(() => read([{...fork,options:[{...option,stops:Array(46).fill(option.stops[0])}]}])).toThrow(/48/);
        expect(() => read([fork], stops.map(s=>({...s,reviewLabel:''})))).toThrow(/短站名/);
        expect(() => read([fork], stops.map((s,i)=>i===1 ? {...s,startLocal:stops[0].startLocal} : s))).toThrow(/同一分钟/);
    });
    it('次日再走的路线须有完整旅行日期；限日期备选只在适用时提供', () => {
        const nextDay = {...option, stops:[{...option.stops[0], day:2, availableOn:['2028-03-01']}]};
        const plan = read([{...fork, rejoinAt:stops.length, options:[nextDay]}]);
        expect(() => readTravelDates('2028-02-29', '2028-02-29', plan)).toThrow(/覆盖完整行程/);
        expect(readTravelDates('2028-02-29','2028-03-01',plan).endDate).toBe('2028-03-01');
        expect(voyageOptionAvailableOn(nextDay,'2028-02-29')).toBe(true);
        expect(voyageOptionAvailableOn(nextDay,'2028-03-01')).toBe(false);
        expect(readTravelDates('2028-03-01','2028-03-02',plan).startDate).toBe('2028-03-01');
    });
});
