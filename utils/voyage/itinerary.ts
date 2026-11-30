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
    reviewLabel?: string;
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
export interface VoyageBranchOption {
    id: string;
    label: string;
    condition: string;
    impact: string;
    rejoinRoute: string;
    stops: VoyageStop[];
}
export interface VoyageBranch {
    atStop: number;
    rejoinAt: number;
    defaultLabel: string;
    defaultCondition: string;
    options: VoyageBranchOption[];
}
export interface VoyageItinerary { timeZone: string; stops: VoyageStop[]; branches?: VoyageBranch[]; estimatedBudget?: { currency: string; amount: number }; exchangeRates?: VoyageRate[] }

const stopSchema = {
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
        reviewLabel: { type: 'string', minLength: 1, maxLength: 100, description: '出发前可以告诉角色的短站名。含分支时主线各站必填；有惊喜时用普通地点或活动概括。具体安排只写进到站资料。' },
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
};

export const itinerarySchema = {
    type: 'object', additionalProperties: false, required: ['timeZone', 'stops'],
    properties: {
        timeZone: { type: 'string', description: '目的地 IANA 时区，例如 Asia/Shanghai' },
        estimatedBudget: {type:'object', description:'自费申请必填，用钱包币种估计整个旅程的交通、食宿、门票及购物总额；有分支时按可选组合中最高的预计费用预留。',additionalProperties:false,required:['amount','currency'],
            properties:{amount:{type:'number',minimum:0},currency:{type:'string',pattern:'^[A-Z]{3}$'}}},
        exchangeRates: {type:'array',maxItems:16,description:'外币消费折算的钱包币种汇率快照，1 单位 from 等于 rate 单位 to。仅使用来源中确有记录的报价及日期。',items:{
            type:'object',additionalProperties:false,required:['from','to','rate','asOf','sourceNumber'],properties:{
                from:{type:'string',pattern:'^[A-Z]{3}$'},to:{type:'string',pattern:'^[A-Z]{3}$'}, rate:{type:'number',exclusiveMinimum:0},
                asOf:{type:'string',format:'date'},sourceNumber:{type:'integer',minimum:1}}}},
        stops: { type: 'array', minItems: 1, maxItems: maxStops, items: stopSchema, description: '默认行程，保留角色主动提出的旅行目标。' },
        branches: { type: 'array', minItems: 1, maxItems: 8,
            description: '在少数可当场决定的主线站点提供完整的备选路段。主线及所有备选合计最多 48 站。普通站内行动仍写 choices。',
            items: { type: 'object', additionalProperties: false, required: ['atStop', 'rejoinAt', 'defaultLabel', 'defaultCondition', 'options'], properties: {
                atStop: { type: 'integer', minimum: 0, description: '发生选择的主线下标，首站为 0，按主线先后排列。' },
                rejoinAt: { type: 'integer', minimum: 1, description: '回接的主线下标。替换中间所有站；填主线站数代表此后直接返程。不得跨越另一分歧点。' },
                defaultLabel: { type: 'string', maxLength: 100, description: '当场给角色看的默认方向，不透露惊喜。默认选项的 id 固定为 default。' },
                defaultCondition: { type: 'string', maxLength: 240, description: '默认路线的已核实交通、天气等适用条件，可在分歧点告诉角色。' },
                options: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'object', additionalProperties: false,
                    required: ['id', 'label', 'condition', 'impact', 'rejoinRoute', 'stops'], properties: {
                        id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,31}$', description: '本节点内唯一，不能使用 default。' },
                        label: { type: 'string', maxLength: 100, description: '当场给角色看的简短选项，不透露惊喜。' },
                        condition: { type: 'string', maxLength: 240, description: '当场可以公开的适用条件。以核实资料为据，包含可行的交通、天气或体力限制。' },
                        impact: { type: 'string', maxLength: 600, description: '说明哪些后续活动被提前、延后、替换或取消，费用如何变化。' },
                        rejoinRoute: { type: 'string', maxLength: 1200, description: '从这段的最后一站到共同下一站或返程的实际接驳。注明交通、出发点、耗时与班次依据。' },
                        stops: { type: 'array', minItems: 1, maxItems: maxStops, items: stopSchema, description: '有完整日期、时刻、接驳、现场和照片资料的替代路段，与主线使用同一个目的地时区及旅程日。' },
                    },
                } },
            } },
        },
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
        ...(input.reviewLabel !== undefined && { reviewLabel: readText(input.reviewLabel, 100, '出发前的简短站名') }),
        ...(offers !== undefined && { offers }) };
}

export function allVoyageStops(itinerary: Pick<VoyageItinerary, 'stops' | 'branches'>): VoyageStop[] {
    return [...itinerary.stops, ...(itinerary.branches ?? []).flatMap(branch => branch.options.flatMap(option => option.stops))];
}

const localMinute = (stop:VoyageStop) => stop.day * 1440 + Number(stop.startLocal.slice(0,2)) * 60 + Number(stop.startLocal.slice(3));

function readBranches(raw: unknown, main: VoyageStop[], sourceCount: number): VoyageBranch[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) throw new Error('请在一至八个分歧点安排备选路段');
    if (main.some(stop => !stop.reviewLabel)) throw new Error('带分支的主线每站须提供出发前可公开的简短站名 reviewLabel');
    if (main.some((stop, i) => i > 0 && localMinute(stop) === localMinute(main[i - 1])))
        throw new Error('带分支的同一条路线不能在同一分钟抵达两站');
    let nextAllowed = 0;
    let total = main.length;
    return raw.map((branch: unknown) => {
        if (!record(branch) || !integer(branch.atStop) || !integer(branch.rejoinAt) || branch.atStop < nextAllowed
            || branch.rejoinAt <= branch.atStop || branch.rejoinAt > main.length)
            throw new Error('分歧点和汇合点须按主线下标向前排列，替换的路段不能重叠');
        const {atStop, rejoinAt} = branch;
        nextAllowed = rejoinAt;
        const defaultLabel = readText(branch.defaultLabel, 100, '默认方向');
        const defaultCondition = readText(branch.defaultCondition, 240, '默认路线的适用条件');
        if (!Array.isArray(branch.options) || !branch.options.length || branch.options.length > 3)
            throw new Error('每个分歧点需要一至三条预设备选路线');
        const labels = new Set([defaultLabel]);
        const ids = new Set(['default']);
        const at = localMinute(main[atStop]);
        const rejoin = main[rejoinAt] ? localMinute(main[rejoinAt]) : Infinity;
        let defaultEarliest = at + 1;
        for (const stop of main.slice(atStop + 1, rejoinAt)) {
            const start = localMinute(stop);
            if (start < defaultEarliest) throw new Error('请检查默认路段的接驳与停留时间');
            defaultEarliest = start + stop.durationMinutes;
        }
        if (defaultEarliest > rejoin) throw new Error('主线路段须在共同下一站前结束');
        const options = branch.options.map((option:unknown) => {
            if (!record(option) || typeof option.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(option.id) || ids.has(option.id))
                throw new Error('同一分歧点的备选编号须唯一且不能使用 default');
            ids.add(option.id);
            const label = readText(option.label, 100, '备选方向');
            if (labels.has(label)) throw new Error('请给每个方向不同的简短说明');
            labels.add(label);
            if (!Array.isArray(option.stops) || !option.stops.length || total + option.stops.length > maxStops)
                throw new Error('备选需包含完整分站，所有路线合计最多 48 站');
            total += option.stops.length;
            const stops = option.stops.map((stop:unknown) => readStop(stop, sourceCount));
            let earliest = at + 1;
            for (const stop of stops) {
                const start = localMinute(stop);
                const end = start + stop.durationMinutes;
                if (start < earliest || end > rejoin)
                    throw new Error('请核对备选接驳与停留时间：离开分歧点后各站须依次到达，并在共同下一站前结束');
                earliest = end;
            }
            return { id: option.id, label, condition: readText(option.condition, 240, '备选适用条件'),
                impact: readText(option.impact, 600, '变动的后续安排'), rejoinRoute: readText(option.rejoinRoute, 1200, '汇合或返程接驳'), stops };
        });
        return { atStop, rejoinAt, defaultLabel, defaultCondition, options };
    });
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
    if (value.branches !== undefined) itinerary.branches = readBranches(value.branches, stops, sourceCount);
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
