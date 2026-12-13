import {restoreSubmissionNotes} from './submission-notes.mjs';

const heading = '【旅迹路书 v1】';
const continuation = '【旅迹路书续页】';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stopKeys = ['reviewLabel','effort','flexibleMinutes','availableOn','offers'];
function keys(value, allowed, name) {
    if (!record(value) || Object.keys(value).some(key=>!allowed.includes(key))) throw new Error(name+' 含有未识别的字段或格式不符');
}

// An older installed connector can already transport fully illustrated stops. Only the routing
// index and fields missing from its tool schema need an envelope. The envelope never enters a signed draft.
export const legacyRouteGuide = {
    when:'submit_draft 当前没有 itinerary.branches 或 draft.revisionBrief 时使用。同一申请、同一工具，无需重配对。能直接传当前字段就直接传。',
    steps:[
        '正常填写所有原有字段。把每站的交通、时刻、现场、费用、选项和图片写成普通完整站点。itinerary.stops 先放全部默认站，然后按 branches 顺序、每个分支的 options 顺序，依次追加每种备选的完整站点。',
        'outline 先写给角色看的无剧透总览，再另起一行写 '+heading+'，下一行写 JSON 对象。mainStopCount 是默认站数；atStop、rejoinAt 用默认站从 0 起的下标，rejoinAt 等于默认站数时回程。每个备选用 stopCount 指定它从追加站点中依次取几站。JSON 用真正的双引号。',
        'stopFields 按合并后的站点顺序一一对应。可填 reviewLabel、effort、flexibleMinutes、availableOn、offers。分支稿的默认站都要写无剧透 reviewLabel。将到站才揭晓的名称放入 arrivalOnly 数组供服务核对保密范围。途中改稿把 revisionBrief 与 revisionStops 放同一个 JSON；自费时也可放 estimatedBudget 与 exchangeRates。',
        '若索引加大纲会超出旧工具的字段字数，只在 JSON 标点后拆开，在 weather、alternatives、各站 placeNotes（按站点次序）正文后另起一行写 '+continuation+'，下一行续写剩下的 JSON。服务按此顺序拼合所有片段。所有平常的正文继续保留。',
        '只在 outline 使用起始标记，不要把路线只写进 choices。提交失败请按返回的字段错误修正。提交成功后用 get_trip_request 核对已保存的原生 itinerary.branches、主线与每个备选的站点、接驳和所需的 revisionBrief。',
    ],
    example:{mainStopCount:3,branches:[{atStop:0,rejoinAt:2,defaultLabel:'沿河步行',defaultCondition:'滨水步道开放',
        options:[{id:'shelter',label:'在街区避雨',condition:'雷雨或步道封闭时可走',impact:'用街区散步替换河岸段',rejoinRoute:'从街区东口步行十分钟到车站',stopCount:1}]}],
        stopFields:[{reviewLabel:'看展',effort:'gentle',flexibleMinutes:10},{reviewLabel:'沿河散步',effort:'moderate',flexibleMinutes:15},
            {reviewLabel:'回程',effort:'gentle',flexibleMinutes:0},{reviewLabel:'街区',effort:'gentle',flexibleMinutes:10}]},
};

export function restoreLegacyRoute(value) {
    if (!record(value) || typeof value.outline!=='string' || !Array.isArray(value.itinerary?.stops)) return value;
    const flat = value.itinerary.stops.map(stop=>record(stop) ? {...stop} : stop);
    const draft = {...value,itinerary:{...value.itinerary,stops:flat}};
    const slots = [[draft,'outline'],[draft,'weather'],[draft,'alternatives'],...flat.filter(record).map(stop=>[stop,'placeNotes'])];
    const containsMarker = slots.some(([object,key])=>typeof object[key]==='string' && object[key].includes('【旅迹路书'));
    if (!containsMarker) return value;
    const fragments = [];
    for (const [object,key] of slots) {
        if (typeof object[key] !== 'string' || !object[key].includes('【旅迹路书')) continue;
        const expected = key==='outline' ? heading : continuation;
        const lines = object[key].split(/\r?\n/);
        const index = lines.findIndex(line=>line.trim()===expected);
        if (index < 0 || (key!=='outline' && !fragments.length) ||
            lines.filter(line=>line.includes('【旅迹路书')).length!==1) throw new Error('请按 legacyRouteGuide 的标记顺序提交结构稿');
        const markerLine = object[key].match(/^.*【旅迹路书[^\r\n]*$/m);
        // Remove only the transport delimiter; preserve the author's paragraph breaks.
        object[key] = object[key].slice(0,markerLine.index).replace(/\r?\n$/, '');
        fragments.push(lines.slice(index+1).join('\n').trim());
    }
    let pack;
    try { pack = JSON.parse(fragments.join('')); } catch { throw new Error('路书索引 JSON 不完整，请核对引号、分支和续页顺序'); }
    keys(pack,['mainStopCount','stopFields','branches','revisionBrief','revisionStops','arrivalOnly','estimatedBudget','exchangeRates'],'路书索引');
    if (!Number.isInteger(pack.mainStopCount) || pack.mainStopCount<1 || pack.mainStopCount>flat.length || flat.length>48)
        throw new Error('mainStopCount 需在实际站数内，主线与全部备选合计最多 48 站');
    if (pack.stopFields!==undefined && (!Array.isArray(pack.stopFields) || pack.stopFields.length!==flat.length))
        throw new Error('stopFields 必须与展开后的每个站点逐一对应');
    if (!flat.every(record)) throw new Error('路书中有无效站点');
    for (const [i, extra] of (pack.stopFields ?? []).entries()) {
        keys(extra,stopKeys,'stopFields');
        if (Object.keys(extra).some(key=>Object.hasOwn(flat[i],key))) throw new Error('请只用一种方式提交同一个站点字段');
        Object.assign(flat[i],extra);
    }
    const normalized = restoreSubmissionNotes(draft);
    const stations = normalized.itinerary.stops;
    normalized.itinerary.stops = stations.slice(0,pack.mainStopCount);
    let next = pack.mainStopCount;
    if (pack.branches!==undefined) {
        if (draft.itinerary.branches!==undefined || !Array.isArray(pack.branches) || !pack.branches.length) throw new Error('请用一种方式完整提交 branches');
        normalized.itinerary.branches = pack.branches.map(branch=>{
            keys(branch,['atStop','rejoinAt','defaultLabel','defaultCondition','options'],'分歧点');
            if (!Array.isArray(branch.options)) throw new Error('分歧点缺少 options');
            return {...branch,options:branch.options.map(option=>{
                keys(option,['id','label','condition','impact','rejoinRoute','stopCount'],'备选路段');
                const {stopCount,...details} = option;
                if (!Number.isInteger(stopCount) || stopCount<1 || next+stopCount>stations.length) throw new Error('备选 stopCount 与追加站点不符');
                const stops = stations.slice(next,next+stopCount);
                next += stopCount;
                return {...details,stops};
            })};
        });
    }
    if (next!==stations.length) throw new Error('有剩余站点尚未分配到任何备选路段');
    for (const key of ['estimatedBudget','exchangeRates','revisionBrief','revisionStops','arrivalOnly']) {
        if (pack[key]===undefined) continue;
        const target = key==='revisionBrief' ||key==='revisionStops'|| key==='arrivalOnly' ? normalized : normalized.itinerary;
        if (Object.hasOwn(target,key)) throw new Error('请只用一种方式提交 '+key);
        target[key]=pack[key];
    }
    return normalized;
}
