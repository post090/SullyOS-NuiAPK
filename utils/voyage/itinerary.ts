import { readStopPhotos, stopPhotosSchema, type StopPhotos } from './photos';
import { calendarDay } from './reviewDates';

export const MAX_VOYAGE_SOURCES = 32;
export const travelEffortLabels = { gentle: '轻松', moderate: '适中', active: '较费体力' } as const;
const localClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const maxStops = 48;
const textFields = {
    place: [160, '具体地点或路段'],
    route: [1200, '从上一站或出发点怎么到，交通方式、转场时间、开放与预约条件。未核实处说明。'],
    cost: [800, '当地币种、每人预计价格及包含项目。能核实免费才写免费，未查到写待核实。'],
    weatherPlan: [900, '本站受天气影响的条件、何时改走哪条备选；日期未定时使用条件句。'],
    placeNotes: [1800, '写有来源的景物、馆藏、当期活动、地方生活或历史。指出值得慢慢看的具体细节，标明有待复核的事实。'],
    scene: [1400, '虚拟到站现场。用现在时直接写眼前的景象、声音、食物或自然的偶遇，也可以静静无人。在角色可以自由选择的地方停笔。天气条件及备选写入 weatherPlan。'],
} as const;

export interface VoyageOffer {
    label: string;
    currency: string;
    amount: number;
    kind: 'souvenir' | 'consumable';
}
export interface VoyageStop {
    day: number;
    startLocal: string;
    durationMinutes: number;
    effort?: keyof typeof travelEffortLabels;
    flexibleMinutes?: number;
    availableOn?: string[];
    place: string;
    route: string;
    cost: string;
    weatherPlan: string;
    placeNotes: string;
    scene: string;
    choices: string[];
    sourceNumbers: number[];
    visuals?: StopPhotos;
    offers?: VoyageOffer[];
}
export interface VoyageRate { from: string; to: string; rate: number; asOf: string; sourceNumber: number }
export interface VoyageItinerary { timeZone: string; stops: VoyageStop[]; estimatedBudget?: { currency: string; amount: number }; exchangeRates?: VoyageRate[] }

export const itinerarySchema = {
    type: 'object', additionalProperties: false, required: ['timeZone', 'stops'],
    properties: {
        timeZone: { type: 'string', description: '目的地 IANA 时区，例如 Asia/Shanghai' },
        estimatedBudget: {type:'object', description:'自费申请必填，用钱包币种估计整个旅程的交通、食宿、门票及购物总额；费用和来源分站写入 cost。',additionalProperties:false,required:['amount','currency'],
            properties:{amount:{type:'number',minimum:0},currency:{type:'string',pattern:'^[A-Z]{3}$'}}},
        exchangeRates: {type:'array',maxItems:16,description:'外币消费折算的钱包币种汇率快照，1 单位 from 等于 rate 单位 to。仅使用来源中确有记录的报价及日期。',items:{
            type:'object',additionalProperties:false,required:['from','to','rate','asOf','sourceNumber'],properties:{
                from:{type:'string',pattern:'^[A-Z]{3}$'},to:{type:'string',pattern:'^[A-Z]{3}$'}, rate:{type:'number',exclusiveMinimum:0},
                asOf:{type:'string',format:'date'},sourceNumber:{type:'integer',minimum:1}}}},
        stops: { type: 'array', minItems: 1, maxItems: maxStops, items: {
            type: 'object', additionalProperties: false,
            required: ['day', 'startLocal', 'durationMinutes', ...Object.keys(textFields), 'choices', 'sourceNumbers', 'visuals'],
            properties: {
                offers: { type: 'array', maxItems: 8, description: '仅收录有对应来源且有明确单价的可选商品。价格是当地货币的十进制金额，不录入估价、区间或待核实价格。', items: {
                    type: 'object', additionalProperties: false, required: ['label', 'currency', 'amount', 'kind'], properties: {
                        label: { type: 'string', maxLength: 120 }, currency: { type: 'string', pattern: '^[A-Z]{3}$' },
                        amount: { type: 'number', exclusiveMinimum: 0 }, kind: { enum: ['souvenir', 'consumable'] },
                    },
                } },
                visuals: stopPhotosSchema,
                day: { type: 'integer', minimum: 1, description: '旅程第几天，从 1 开始' },
                startLocal: { type: 'string', pattern: localClock.source, description: '建议抵达的当地时间 HH:mm' },
                durationMinutes: { type: 'integer', minimum: 1, maximum: 2880, description: '预计停留分钟，可调整' },
                effort: { type: 'string', enum: Object.keys(travelEffortLabels), description: '新双审稿必填。依据步行、站立与休息条件填写：gentle 轻松，moderate 适中，active 较费体力。' },
                flexibleMinutes: { type: 'integer', minimum: 0, maximum: 2880, description: '新双审稿必填。本站停留中可自由支配的分钟数，不超过 durationMinutes，固定场次可以为 0。' },
                availableOn: { type: 'array', minItems: 1, maxItems: 90, uniqueItems: true, items: { type: 'string', format: 'date' },
                    description: '指定场次或限日开放且已官宣时，列出候选旅行期间经来源证实可到访的当地日期（YYYY-MM-DD）。角色按本站所在旅程日选出发日。不限日期或仍待官宣时省略，并在开放条件中说明。' },
                ...Object.fromEntries(Object.entries(textFields).map(([key, [maxLength, description]]) =>
                    [key, { type: 'string', minLength: 1, maxLength, description }])),
                choices: { type: 'array', minItems: 2, maxItems: 6, uniqueItems: true, items: { type: 'string', maxLength: 480 },
                    description: '至少两个真实可选方向，与地点和角色相关，可停留、改变主意或休息' },
                sourceNumbers: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'integer', minimum: 1 },
                    description: '支撑本站事实的来源序号，对应草稿 sources，第一个是 1' },
            },
        } },
    },
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
function readText(value: unknown, limit: number, label: string) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('请补全或缩短' + label);
    return value.trim();
}
function readStop(input: unknown, sourceCount: number): VoyageStop {
    if (!record(input) || !integer(input.day) || input.day < 1 || typeof input.startLocal !== 'string' || !localClock.test(input.startLocal)
        || !integer(input.durationMinutes) || input.durationMinutes < 1 || input.durationMinutes > 2880) throw new Error('分站资料需要有效的天数、当地时间与停留时长');
    const { effort, flexibleMinutes } = input;
    if (effort !== undefined && effort !== 'gentle' && effort !== 'moderate' && effort !== 'active') throw new Error('本站活动强度无效');
    if (flexibleMinutes !== undefined && (!integer(flexibleMinutes) || flexibleMinutes < 0 || flexibleMinutes > input.durationMinutes))
        throw new Error('自由支配分钟数须在本站停留时长以内');
    const dates = input.availableOn;
    if (dates !== undefined && (!Array.isArray(dates) || !dates.length || dates.length > 90
        || !dates.every((date: unknown): date is string => Number.isFinite(calendarDay(date))) || new Set(dates).size !== dates.length))
        throw new Error('请列出经核实的可到访日期，每个日期只填写一次');
    if (!Array.isArray(input.choices) || input.choices.length < 2 || input.choices.length > 6) throw new Error('每站需要两至六个可选行动');
    const choices = input.choices.map((choice: unknown) => readText(choice, 480, '可选行动'));
    if (new Set(choices).size !== choices.length) throw new Error('请给出不同的可选行动');
    if (!Array.isArray(input.sourceNumbers) || !input.sourceNumbers.length || input.sourceNumbers.length > sourceCount
        || !input.sourceNumbers.every((n: unknown): n is number => integer(n) && n >= 1 && n <= sourceCount)
        || new Set(input.sourceNumbers).size !== input.sourceNumbers.length) throw new Error('请关联本站实际使用的来源序号');
    const field = (key: keyof typeof textFields) => readText(input[key], textFields[key][0], textFields[key][1]);
    let offers: VoyageOffer[] | undefined;
    if (input.offers !== undefined) {
        if (!Array.isArray(input.offers) || input.offers.length > 8) throw new Error('每站最多八项有明确单价的商品');
        offers = input.offers.map((offer: unknown) => {
            if (!record(offer) || typeof offer.currency !== 'string' || !/^[A-Z]{3}$/.test(offer.currency)
                || typeof offer.amount !== 'number' || !Number.isFinite(offer.amount) || offer.amount <= 0 || offer.amount > Number.MAX_SAFE_INTEGER
                || (offer.kind !== 'souvenir' && offer.kind !== 'consumable')) throw new Error('请核对商品单价、币种和类型');
            return { label: readText(offer.label, 120, '商品名称'), currency: offer.currency, amount: offer.amount, kind: offer.kind };
        });
    }
    return { day: input.day, startLocal: input.startLocal, durationMinutes: input.durationMinutes, place: field('place'),
        route: field('route'), cost: field('cost'), weatherPlan: field('weatherPlan'), placeNotes: field('placeNotes'), scene: field('scene'),
        choices, sourceNumbers: input.sourceNumbers, ...(effort !== undefined && { effort }), ...(flexibleMinutes !== undefined && { flexibleMinutes }),
        ...(dates !== undefined && { availableOn: dates }), ...(input.visuals !== undefined && { visuals: readStopPhotos(input.visuals) }),
        ...(offers !== undefined && { offers }) };
}
export function readItinerary(value: unknown, sourceCount: number): VoyageItinerary {
    if (!record(value) || !Array.isArray(value.stops) || !value.stops.length || value.stops.length > maxStops) throw new Error('请提交按站展开的行程资料');
    const timeZone = readText(value.timeZone, 80, '目的地时区');
    try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw new Error('目的地时区无效'); }
    const stops = value.stops.map((stop: unknown) => readStop(stop, sourceCount));
    for (let i = 1; i < stops.length; i++) {
        const prev = stops[i - 1], next = stops[i];
        if (next.day < prev.day || (next.day === prev.day && next.startLocal < prev.startLocal)) throw new Error('分站资料须按目的地当地时间排序');
    }
    const itinerary: VoyageItinerary = { timeZone, stops };
    const currency = (code:unknown): code is string => typeof code === 'string' && /^[A-Z]{3}$/u.test(code);
    if (value.estimatedBudget !== undefined) {
        const estimate = value.estimatedBudget;
        if (!record(estimate) || !currency(estimate.currency) || typeof estimate.amount !== 'number' || !Number.isFinite(estimate.amount)
            || estimate.amount < 0 || estimate.amount > Number.MAX_SAFE_INTEGER) throw new Error('请核对整个旅程的预计费用与币种');
        itinerary.estimatedBudget = { currency:estimate.currency, amount:estimate.amount };
    }
    if (value.exchangeRates !== undefined) {
        if (!Array.isArray(value.exchangeRates) || value.exchangeRates.length > 16) throw new Error('旅程汇率过多');
        const pairs = new Set<string>();
        itinerary.exchangeRates = value.exchangeRates.map((entry:unknown) => {
            if (!record(entry) || !currency(entry.from) || !currency(entry.to) || entry.from === entry.to || typeof entry.rate !== 'number'
                || !Number.isFinite(entry.rate) || entry.rate <= 0 || typeof entry.asOf !== 'string' || !Number.isFinite(calendarDay(entry.asOf))
                || typeof entry.sourceNumber !== 'number' || !Number.isInteger(entry.sourceNumber) || entry.sourceNumber < 1 || entry.sourceNumber > sourceCount)
                throw new Error('汇率须有明确币种、有效日期和可核对的来源');
            const pair = entry.from + '/' + entry.to;
            if (pairs.has(pair)) throw new Error('同一币种对存在重复报价');
            pairs.add(pair);
            return { from:entry.from, to:entry.to, rate:entry.rate, asOf:entry.asOf, sourceNumber:entry.sourceNumber };
        });
    }
    return itinerary;
}
