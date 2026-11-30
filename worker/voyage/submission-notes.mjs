import { travelEffortLabels } from '../../utils/voyage/itinerary.ts';

export const submissionNotes = [
  '供角色审稿的每个站点优先直接填 effort（gentle、moderate、active）和 flexibleMinutes，固定场次或限日开放可填 availableOn。旧版工具没有这些字段时，在每站 route 的真实路线之后另起一行，例如「行程节奏：轻松 / 自由 30 分钟」。强度选轻松、适中或较费体力，自由分钟填停留时长内的非负整数，固定场次可以填 0。限定日期已核实才在末尾另起一行，例如「限定到访日：2027-05-01, 2027-05-02」。正常费用、交通和开放条件仍写在原字段。',
  '使用预设路段时先看 submit_draft 的工具是否可以直接传 itinerary.branches。已配对的旧工具按本次 get_trip_request 返回的 legacyRouteGuide 提交完整站点和路书索引，服务会还原为同一套原生字段。交稿后回读版本及完整路线，核实主线与各个分支都已保存。途中改稿的 revisionBrief 给旅行者说明改变的时间、具体接驳与天气理由。',
  '沿岸路线分别核实天气预报和船班公告；天气恶化与停航各有自己的依据。留出避风、改期或跳过这一站的实际走法，让旅行者选。缺少当前天气或运营证据时，标明待复核。',
].join('\n');

const reserved = /^[ \t]*(?:行程节奏|限定到访日)[：:]/m;
export function hasSubmissionNotes(draft) {
  return Array.isArray(draft?.itinerary?.stops) && draft.itinerary.stops.some(stop =>
    typeof stop?.route === 'string' && reserved.test(stop.route));
}

function readStopNotes(stop) {
  if (typeof stop?.route !== 'string' || !reserved.test(stop.route)) return stop;
  const source = stop.route.trimEnd();
  const first = source.search(reserved);
  const notes = {};
  for (const line of source.slice(first).split(/\r?\n/)) {
    const text = line.trim();
    const pace = /^行程节奏：[ \t]*(\S+)[ \t]*\/[ \t]*自由[ \t]+(0|[1-9]\d{0,3})[ \t]+分钟$/.exec(text);
    if (pace) {
      const effort = Object.keys(travelEffortLabels).find(key => travelEffortLabels[key] === pace[1]);
      if (!effort || notes.effort !== undefined) throw new Error('每站只能写一行行程节奏，强度选轻松、适中或较费体力');
      notes.effort = effort;
      notes.flexibleMinutes = Number(pace[2]);
      continue;
    }
    const dates = /^限定到访日：[ \t]*(\d{4}-\d{2}-\d{2}(?:[ \t]*,[ \t]*\d{4}-\d{2}-\d{2})*)$/.exec(text);
    if (dates) {
      if (notes.availableOn) throw new Error('每站只写一行限定到访日，用英文逗号分开日期');
      notes.availableOn = dates[1].split(',').map(date => date.trim());
      continue;
    }
    throw new Error('请按 submissionNotes 的固定格式，把行程节奏及限定到访日各自写在真实路线末尾的独立行');
  }
  for (const [field, value] of Object.entries(notes)) {
    if (stop[field] !== undefined && JSON.stringify(stop[field]) !== JSON.stringify(value))
      throw new Error('路线末尾的说明与分站字段 ' + field + ' 不一致，请核对后重交');
  }
  return { ...stop, ...notes, route: source.slice(0, first).trimEnd() };
}

// Restored values pass through the same source, duration, date and field validation as a native draft.
export function restoreSubmissionNotes(draft) {
  return { ...draft, itinerary: { ...draft.itinerary, stops: draft.itinerary.stops.map(readStopNotes) } };
}
