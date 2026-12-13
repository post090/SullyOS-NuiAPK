import {checkRevision,readRevisionStops,remainingStops} from '../../utils/voyage/revisionStops.ts';
import {voyageStationByIndex} from '../../utils/voyage/route.ts';
import { MAX_VOYAGE_REFERENCE_BYTES } from '../../utils/voyage/referenceLimits.js';
import { allVoyageStops, itinerarySchema, MAX_VOYAGE_SOURCES, readItinerary } from '../../utils/voyage/itinerary.ts';
import { readTravelDates } from '../../utils/voyage/reviewDates.ts';
import { travelerLetterText } from '../../utils/voyage/reviewProtocol.ts';
import { voyageStopAt } from '../../utils/voyage/execution.ts';
import { hasSubmissionNotes, restoreSubmissionNotes } from './submission-notes.mjs';
import { restoreLegacyRoute } from './legacy-route.mjs';
const encoder = new TextEncoder();
export async function digest(text) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('');
}
export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function cleanText(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new InputError('文字缺失或过长');
  return value.trim();
}
export function checkId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,96}$/.test(id)) throw new InputError('申请编号无效');
  return id;
}
const fields = { destination: 140, outline: 7000, weather: 2200, alternatives: 2200 };
export const draftSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...Object.keys(fields), 'sources', 'itinerary'],
  properties: {
    ...Object.fromEntries(Object.entries(fields).map(([k, maxLength]) => [k, { type: 'string', maxLength }])),
    outline: { type: 'string', minLength: 1, maxLength: fields.outline, description: '直接写给旅行者的完整信件正文，每版必填。原文分段寄出。自然写出风光、节奏和可选安排，现场惊喜仅写入 scene，班次与时长存入 itinerary。' },
    arrivalOnly: {type:'array',maxItems:48,items:{type:'string',minLength:1,maxLength:100},description:'到站才可揭晓的礼物或情景关键词。服务用来检查标题、信件和分支预览。'},
    revisionStops: {type:'array', minItems:1, maxItems:48, description:'替换原站填写原 stopIndex 和新主线下标 to；取消时 to 填 null 并写明 reason。下标从 0 起。',items:{type:'object',additionalProperties:false,required:['stopIndex','to'],properties:{stopIndex:{type:'integer',minimum:0,maximum:47},to:{anyOf:[{type:'integer',minimum:0,maximum:47},{type:'null'}]},reason:{type:'string',minLength:1,maxLength:100}}}},
    revisionBrief: { type: 'string', minLength: 1, maxLength: 1000, description: '途中改稿必填。给角色看的变化说明：回应原愿望、实际改动的时间和接驳、天气依据及可保留或跳过的安排。只写作决定所需的内容，将惊喜留在现场。' },
    sources: { type: 'array', minItems: 1, maxItems: MAX_VOYAGE_SOURCES, items: { type: 'string', format: 'uri' } },
    itinerary: itinerarySchema,
  },
};
function validateDraft(value) {
  if (!value || !Array.isArray(value.sources) || !value.sources.length || value.sources.length > MAX_VOYAGE_SOURCES)
    throw new InputError('请列出资料来源');
  let outline;
  try { outline = travelerLetterText(value.outline); }
  catch (error) { throw new InputError(error.message); }
  const draft = Object.fromEntries(
    Object.entries(fields).map(([key, max]) => [key, key === 'outline' ? outline : cleanText(value[key], max)]),
  );
  if (value.revisionBrief !== undefined) draft.revisionBrief = cleanText(value.revisionBrief, 1000);
  if (value.revisionStops !== undefined) {
    try { draft.revisionStops=readRevisionStops(value.revisionStops); }
    catch (error) { throw new InputError(error.message); }
  }
  if (value.arrivalOnly !== undefined) {
    if (!Array.isArray(value.arrivalOnly) || value.arrivalOnly.length > 48) throw new InputError('到站才揭晓的词条格式有误。');
    draft.arrivalOnly = value.arrivalOnly.map(term => cleanText(term,100));
  }
  draft.sources = value.sources.map((source) => {
    const url = URL.parse(cleanText(source, 500));
    if (!url || url.protocol !== 'https:' || url.username || url.password)
      throw new InputError('资料来源须为 HTTPS 链接');
    return url.href;
  });
  if (value.itinerary !== undefined) {
    try { draft.itinerary = readItinerary(value.itinerary, draft.sources.length); }
    catch (error) { throw new InputError(error.message); }
  }
  if (draft.arrivalOnly?.length) {
    const visible = [draft.destination, draft.outline, draft.revisionBrief, ...(draft.revisionStops ?? []).map(row=>row.reason),
      ...(draft.itinerary ? allVoyageStops(draft.itinerary).map(stop => stop.reviewLabel ?? stop.place) : []),
      ...(draft.itinerary?.branches ?? []).flatMap(branch => [branch.defaultLabel, branch.defaultCondition,
        ...branch.options.flatMap(option => [option.label, option.condition, option.impact])])];
    const fold = text => text.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
    if (visible.filter(Boolean).map(fold).some(text=>draft.arrivalOnly.some(term=>text.includes(fold(term)))))
      throw new InputError('提前可见的文字透露了到站才揭晓的内容。请策划修改这一版的正文、标题或选项后再提交。');
  }
  return draft;
}
export async function createRequest(db, owner, id, input, referenceText = '', reviewerGrant = null, requireCharacterReview = false, origin = null) {
  checkId(id);
  if (typeof requireCharacterReview !== 'boolean') throw new InputError('角色审核选项无效');
  const brief = cleanText(input, 2000);
  if (typeof referenceText !== 'string' || encoder.encode(referenceText).length > MAX_VOYAGE_REFERENCE_BYTES)
    throw new InputError('角色资料超过 256 KiB，请减少所选条目', 413);
  const now = Date.now();
  const event = await digest(JSON.stringify([owner, id, 0]));
  const create = origin
    ? db.prepare(`INSERT INTO requests(owner,id,brief,state,created) SELECT ?,?,?,'requested',?
        WHERE EXISTS(SELECT 1 FROM requests p JOIN drafts d USING(owner,id,version)
          WHERE p.owner=? AND p.id=? AND p.state='approved' AND d.digest=?)
        AND NOT EXISTS(SELECT 1 FROM voyage_amendments a JOIN voyage_transfer_receipts ack USING(owner,id)
          WHERE a.owner=? AND a.parent_id=? AND a.parent_digest=? AND ack.outcome='applied')
        ON CONFLICT DO NOTHING`).bind(owner,id,brief,now,owner,origin.parentId,origin.parentDigest,owner,origin.parentId,origin.parentDigest)
    : db.prepare("INSERT INTO requests(owner,id,brief,state,created) VALUES(?,?,?,'requested',?) ON CONFLICT DO NOTHING")
        .bind(owner,id,brief,now);
  await db.batch([
    create,
    db.prepare(
      'INSERT INTO request_options(owner,id,reference_text,reviewer_grant) SELECT owner,id,?,? FROM requests WHERE owner=? AND id=? AND changes()=1',
    ).bind(referenceText, reviewerGrant, owner, id),
    db.prepare(
      'INSERT INTO character_review_requests(owner,id) SELECT owner,id FROM requests WHERE owner=? AND id=? AND ?=1 AND changes()=1',
    ).bind(owner, id, Number(requireCharacterReview)),
    ...(origin ? [db.prepare(
      'INSERT INTO voyage_amendments(owner,id,parent_id,parent_digest,stop_index) SELECT owner,id,?,?,? FROM requests WHERE owner=? AND id=? AND changes()=1',
    ).bind(origin.parentId, origin.parentDigest, origin.stopIndex, owner, id)] : []),
    db
      .prepare(
        'INSERT INTO events SELECT ?,owner,id,created FROM requests WHERE owner=? AND id=? AND brief=? ON CONFLICT DO NOTHING',
      )
      .bind(event, owner, id, brief),
  ]);
  const row = await db.prepare(
    "SELECT r.brief,COALESCE(o.reference_text,'') AS referenceText,c.id IS NOT NULL AS requiresRole,a.parent_id AS parentId,a.parent_digest AS parentDigest,a.stop_index AS stopIndex FROM requests r LEFT JOIN request_options o USING(owner,id) LEFT JOIN character_review_requests c USING(owner,id) LEFT JOIN voyage_amendments a USING(owner,id) WHERE r.owner=? AND r.id=?",
  ).bind(owner, id).first();
  if (!row) throw new InputError('原来的安排已被另一份获准的新行程接替。',409);
  if (row.brief !== brief || row.referenceText !== referenceText || Boolean(row.requiresRole) !== requireCharacterReview ||
    (origin && (row.parentId !== origin.parentId || row.parentDigest !== origin.parentDigest || row.stopIndex !== origin.stopIndex)))
    throw new InputError('同一申请已提交其他内容', 409);
}
export async function enableChatReview(db, owner, id, grant) {
  const result = await db.prepare(
    "INSERT INTO request_options(owner,id,reviewer_grant) SELECT owner,id,? FROM requests WHERE owner=? AND id=? AND state NOT IN ('approved','declined') ON CONFLICT(owner,id) DO UPDATE SET reviewer_grant=excluded.reviewer_grant RETURNING id",
  ).bind(grant, owner, checkId(id)).first();
  if (!result) throw new InputError('这份申请已定稿或不存在', 409);
}
export async function enableCharacterReview(db, owner, id) {
  const row = await getRequest(db, owner, id);
  if (row.requireCharacterReview) return row;
  if (!['requested', 'draft', 'returned'].includes(row.state))
    throw new InputError('这份申请已定稿，不能更改审核方式', 409);
  if (row.state === 'draft') {
    const itinerary = row.draft?.content.itinerary;
    if (!itinerary?.stops?.length || allVoyageStops(itinerary).some(stop => !stop.visuals))
      throw new InputError('请先退回旧稿，补充分站资料及实景照片或缺图说明，再交给角色审阅', 409);
  }
  // If the existing edition was approved while the device was reading it, preserve that approval.
  await db.prepare(`INSERT INTO character_review_requests(owner,id)
    SELECT owner,id FROM requests WHERE owner=? AND id=? AND state=? AND version=? ON CONFLICT DO NOTHING`)
    .bind(owner, id, row.state, row.version).run();
  const updated = await getRequest(db, owner, id);
  if (!updated.requireCharacterReview) throw new InputError('申请状态已更新，请刷新后再设置', 409);
  return updated;
}
export async function getRequest(db, owner, id) {
  const row = await db
    .prepare(
      `SELECT r.id,r.brief,r.state,r.version,r.approved,r.feedback,COALESCE(o.reference_text,'') AS referenceText,
        CASE WHEN o.reviewer_grant IS NULL THEN 'device' ELSE 'chat' END AS reviewMode,
        c.id IS NOT NULL AS requiresRole,v.decision AS roleDecision,v.feedback AS roleFeedback,v.start_date AS startDate,v.end_date AS endDate,
        a.parent_id AS parentId,a.parent_digest AS parentDigest,a.stop_index AS stopIndex,
        (SELECT other.id FROM voyage_amendments other JOIN voyage_transfer_receipts done USING(owner,id)
         WHERE other.owner=a.owner AND other.parent_id=a.parent_id AND other.parent_digest=a.parent_digest
         AND other.id!=a.id AND done.outcome='applied' LIMIT 1) AS supersededBy,
        (SELECT p.feedback FROM character_reviews p WHERE p.owner=r.owner AND p.id=r.id AND p.version<r.version AND p.decision='return'
          ORDER BY p.version DESC LIMIT 1) AS priorRoleFeedback
       FROM requests r LEFT JOIN request_options o USING(owner,id) LEFT JOIN character_review_requests c USING(owner,id)
       LEFT JOIN voyage_amendments a USING(owner,id)
       LEFT JOIN character_reviews v ON v.owner=r.owner AND v.id=r.id AND v.version=r.version WHERE r.owner=? AND r.id=?`,
    )
    .bind(owner, checkId(id))
    .first();
  if (!row) throw new InputError('找不到申请', 404);
  const load = async (version) => {
    if (!version) return null;
    const d = await db
      .prepare('SELECT version,digest,content FROM drafts WHERE owner=? AND id=? AND version=?')
      .bind(owner, id, version)
      .first();
    return d && { version: d.version, digest: d.digest, content: JSON.parse(d.content) };
  };
  const draft = await load(row.version);
  const { requiresRole, roleDecision, roleFeedback, priorRoleFeedback, startDate, endDate, parentId, parentDigest, stopIndex, supersededBy, ...request } = row;
  const characterReview = roleDecision ? { version: row.version, decision: roleDecision, feedback: roleFeedback,
    ...(roleDecision === 'approve' && { startDate, endDate }) } : null;
  let approvedDraft = row.approved === row.version ? draft : await load(row.approved);
  if (approvedDraft && roleDecision === 'approve')
    approvedDraft = { ...approvedDraft, travelDates: { startDate, endDate, timeZone: approvedDraft.content.itinerary.timeZone } };
  return { ...request, requireCharacterReview: Boolean(requiresRole), characterReview,
    reviewStage: parentId || priorRoleFeedback || roleDecision === 'return' ? 'traveler_revision' : 'owner_initial',
    ...(parentId && { amendmentOrigin: { parentId, parentDigest, stopIndex } }), ...(supersededBy && {supersededBy}),
    ...(priorRoleFeedback && { previousCharacterFeedback: priorRoleFeedback }), draft, approvedDraft };
}
export async function submitDraft(db, owner, id, baseVersion, value) {
  checkId(id);
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) throw new InputError('草稿基础版本无效');
  const version = baseVersion + 1;
  try { value = restoreLegacyRoute(value); }
  catch (error) { throw new InputError(error.message); }
  let legacyRoute = false;
  if (hasSubmissionNotes(value)) {
    const policy = await db.prepare(`SELECT d.digest,d.content FROM character_review_requests c LEFT JOIN drafts d
      ON d.owner=c.owner AND d.id=c.id AND d.version=? WHERE c.owner=? AND c.id=?`).bind(version, owner, id).first();
    if (policy) {
      // A former version may have signed these exact lines as literal route text before the request opted in.
      if (policy.content && hasSubmissionNotes(JSON.parse(policy.content)) && JSON.stringify(validateDraft(value)) === policy.content)
        return { version, digest: policy.digest };
      try { value = restoreSubmissionNotes(value); }
      catch (error) { throw new InputError(error.message); }
    } else legacyRoute = true;
  }
  const draft = validateDraft(value);
  const content = JSON.stringify(draft);
  const hash = await digest(content);
  const stops = draft.itinerary && allVoyageStops(draft.itinerary);
  if (!stops || stops.some(stop => !stop.visuals)) {
    // A pre-upgrade client may retry a draft that D1 already saved before its connection dropped.
    const previous = await db.prepare('SELECT digest FROM drafts WHERE owner=? AND id=? AND version=?')
      .bind(owner, id, version).first();
    if (previous?.digest === hash) return { version, digest: hash };
    throw new InputError('新草稿需要每站的路线、费用、天气、现场资料、可选行动和实景参考照。找不到可用照片时请说明原因。');
  }
  const roleBriefing = !legacyRoute && stops.every(stop => stop.effort !== undefined && stop.flexibleMinutes !== undefined);
  if (!draft.revisionBrief && await db.prepare('SELECT id FROM voyage_amendments WHERE owner=? AND id=?').bind(owner,id).first()) {
    const saved = await db.prepare('SELECT digest FROM drafts WHERE owner=? AND id=? AND version=?').bind(owner,id,version).first();
    if (saved?.digest === hash) return {version,digest:hash};
    throw new InputError('补充方案需要填写 revisionBrief，让旅行者知道愿望怎样安排、接驳和天气核对结果，以及可以改期或跳过的选择。');
  }
  if (draft.revisionBrief || draft.revisionStops) {
    const row=await getRequest(db,owner,id);
    if (row.version===version && row.draft?.digest===hash) return {version,digest:hash};
    const context=await getRevisionContext(db,owner,row);
    if (context) {
      try { checkRevision(context.remainingOriginalSchedule,draft.itinerary.stops,draft.revisionStops); }
      catch (error) { throw new InputError(error.message); }
    } else if (draft.revisionStops) throw new InputError('首稿无需填写原站去向。');
  }
  return saveVersion(db, owner, id, baseVersion, content, hash, ['requested', 'returned', 'draft'], roleBriefing);
}

// Reconstruct from the immutable base version. A photo supplement cannot edit text or make a review decision.
export async function supplementPhotos(db, owner, id, baseVersion, baseDigest, entries) {
  checkId(id);
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 1 || typeof baseDigest !== 'string' || !/^[0-9a-f]{64}$/.test(baseDigest))
    throw new InputError('请先读取待审版本');
  const base = await db.prepare('SELECT content FROM drafts WHERE owner=? AND id=? AND version=? AND digest=?')
    .bind(owner, id, baseVersion, baseDigest).first();
  if (!base) throw new InputError('请刷新待审版本', 409);
  const draft = JSON.parse(base.content);
  const stops = draft.itinerary && allVoyageStops(draft.itinerary);
  if (!stops || !Array.isArray(entries) || !entries.length || entries.length > stops.length)
    throw new InputError('请给待审分站稿指定要补图的站点');
  const seen = new Set();
  for (const entry of entries) {
    const n = entry?.stopNumber;
    if (!Number.isSafeInteger(n) || n < 1 || n > stops.length || seen.has(n) || !entry.visuals)
      throw new InputError('补图站点序号无效或重复');
    seen.add(n);
    if (stops[n - 1].visuals?.photos?.length) throw new InputError('更换已有照片需退回修改');
    if (stops[n - 1].visuals && !entry.visuals.photos?.length) throw new InputError('本站已有缺图说明，请提供新照片');
    stops[n - 1].visuals = entry.visuals;
  }
  const content = JSON.stringify(validateDraft(draft));
  return saveVersion(db, owner, id, baseVersion, content, await digest(content), ['draft']);
}

async function saveVersion(db, owner, id, baseVersion, content, hash, fromStates, roleBriefing = true) {
  const version = baseVersion + 1;
  // A device may opt into character review at the same time an older planner submits its draft.
  const eligible = roleBriefing ? '' : ' AND NOT EXISTS(SELECT 1 FROM character_review_requests c WHERE c.owner=requests.owner AND c.id=requests.id)';
  const allowedStates = fromStates.map(() => '?').join(',');
  const nextState = `CASE WHEN EXISTS(SELECT 1 FROM voyage_amendments a WHERE a.owner=requests.owner AND a.id=requests.id)
    OR EXISTS(SELECT 1 FROM character_reviews v WHERE v.owner=requests.owner AND v.id=requests.id AND v.decision='return')
    THEN 'character_review' ELSE 'draft' END`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO drafts SELECT owner,id,?,?,? FROM requests WHERE owner=? AND id=? AND version=? AND state IN (${allowedStates})` + eligible + ' ON CONFLICT DO NOTHING',
      )
      .bind(version, hash, content, owner, id, baseVersion, ...fromStates),
    db
      .prepare(
        `UPDATE requests SET state=${nextState}, version=? WHERE owner=? AND id=? AND version=? AND state IN (${allowedStates}) AND EXISTS(SELECT 1 FROM drafts WHERE owner=? AND id=? AND version=? AND digest=?)` + eligible,
      )
      .bind(version, owner, id, baseVersion, ...fromStates, owner, id, version, hash),
  ]);
  const row = await db
    .prepare('SELECT digest FROM drafts WHERE owner=? AND id=? AND version=?')
    .bind(owner, id, version)
    .first();
  if (row?.digest !== hash) {
    if (!row && !roleBriefing && await db.prepare('SELECT id FROM character_review_requests WHERE owner=? AND id=?').bind(owner, id).first())
      throw new InputError('供角色审阅的新稿每站都需注明活动强度（effort）和可自由支配的分钟数（flexibleMinutes），没有自由时间填 0。请读取申请里的 submissionNotes，按当前工具格式重交。');
    throw new InputError('申请不存在或版本已改变', 409);
  }
  return { version, digest: hash };
}
export async function review(db, owner, id, input, reviewerGrant = null) {
  const { decision, version, digest: hash } = input;
  if (
    !['approve', 'return'].includes(decision) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof hash !== 'string'
  )
    throw new InputError('审批参数无效');
  const feedback = decision === 'return' ? cleanText(input.feedback, 1000) : null;
  const travelerOnly = await db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM voyage_amendments WHERE owner=? AND id=?)
    OR EXISTS(SELECT 1 FROM character_reviews WHERE owner=? AND id=? AND version<? AND decision='return')`)
    .bind(owner, checkId(id), owner, id, version).first();
  if (travelerOnly) throw new InputError('首版已经通过，这份改稿交给旅行者确认。', 409);
  const policy = await db.prepare('SELECT id FROM character_review_requests WHERE owner=? AND id=?').bind(owner, checkId(id)).first();
  const state = decision === 'return' ? 'returned' : policy ? 'character_review' : 'approved';
  const event = await digest(JSON.stringify([owner, checkId(id), version]));
  const change = db
    .prepare(
      `UPDATE requests SET state=?,feedback=?,approved=CASE WHEN ?='approved' THEN version ELSE approved END
       WHERE owner=? AND id=? AND version=? AND state='draft'
       AND ?=EXISTS(SELECT 1 FROM character_review_requests c WHERE c.owner=requests.owner AND c.id=requests.id)
       AND EXISTS (SELECT 1 FROM drafts WHERE owner=? AND id=? AND version=? AND digest=?)
       AND (? IS NULL OR EXISTS (SELECT 1 FROM request_options o WHERE o.owner=requests.owner AND o.id=requests.id AND o.reviewer_grant=?))`,
    )
    .bind(state, feedback, state, owner, id, version, Number(Boolean(policy)), owner, id, version, hash, reviewerGrant, reviewerGrant);
  const statements = [change];
  if (reviewerGrant && typeof input.ownerReply === 'string') {
    statements.push(db.prepare(`INSERT INTO owner_review_cards(owner,id,version,reviewer_grant,handle,decision,owner_reply)
      SELECT ?,?,?,?,?,?,? WHERE changes()=1
      ON CONFLICT(owner,id,version,reviewer_grant) DO UPDATE SET decision=excluded.decision,owner_reply=excluded.owner_reply`)
      .bind(owner,id,version,reviewerGrant,'card_' + crypto.randomUUID(),decision,input.ownerReply));
  }
  if (state === 'returned')
    statements.push(
      db
        .prepare(
          "INSERT INTO events SELECT ?,owner,id,? FROM requests WHERE owner=? AND id=? AND version=? AND state='returned' AND changes()=1 ON CONFLICT DO NOTHING",
        )
        .bind(event, Date.now(), owner, id, version),
    );
  await db.batch(statements);
  const r = await getRequest(db, owner, id);
  // The device may have recorded the traveler's reply before Dot received the owner's acknowledgement.
  const alreadyPassedToCharacter = state === 'character_review' && r.characterReview?.version === version;
  if (r.version !== version || r.draft?.digest !== hash || (!alreadyPassedToCharacter &&
    (r.state !== state || r.feedback !== feedback || r.characterReview)))
    throw new InputError('请刷新后审阅当前版本', 409);
  return r;
}

const roleStates = { approve: 'approved', return: 'returned', later: 'character_later', decline: 'declined' };
export async function reviewCharacter(db, owner, id, input, allowLateReceipt = false) {
  if (!input || typeof input.decision !== 'string' || !Object.hasOwn(roleStates, input.decision) || !Number.isSafeInteger(input.version)
    || input.version < 1 || typeof input.digest !== 'string' || !/^[0-9a-f]{64}$/.test(input.digest))
    throw new InputError('角色审核参数无效');
  const { version, decision } = input;
  const feedback = cleanText(input.feedback, 1000);
  const current = await getRequest(db, owner, id);
  if (!current.requireCharacterReview || current.version !== version || current.draft?.digest !== input.digest)
    throw new InputError('请刷新后由角色审阅当前版本', 409);
  const state = roleStates[decision];
  let dates;
  if (decision === 'approve') {
    try { dates = readTravelDates(input.startDate, input.endDate, current.draft.content.itinerary); }
    catch (error) { throw new InputError(error.message); }
  } else if (input.startDate != null || input.endDate != null) {
    throw new InputError('只有确认出行时才记录旅行日期');
  }
  const matches = (request) => request.version === version && request.state === state &&
    request.characterReview?.decision === decision && request.characterReview.feedback === feedback &&
    request.characterReview.startDate === dates?.startDate && request.characterReview.endDate === dates?.endDate;
  if (matches(current)) return current;
  if (current.supersededBy) throw new InputError('原来的安排已被另一份获准的新行程接替。', 409);
  if (!allowLateReceipt && current.amendmentOrigin && dates && voyageStopAt({...current.draft.content.itinerary,...dates},0) <= Date.now())
    throw new InputError('新安排的第一站已过，请旅行者另选未来的到站时间或退回策划。', 409);
  const previousFeedback = current.state === 'character_later' ? current.characterReview?.feedback : undefined;
  if (!['character_review', 'character_later'].includes(current.state) || input.previousFeedback !== previousFeedback)
    throw new InputError('请刷新后由角色审阅当前版本', 409);

  const changes = [
    db.prepare(`UPDATE requests SET state=?,feedback=?,approved=CASE WHEN ?='approved' THEN version ELSE approved END
      WHERE owner=? AND id=? AND version=? AND state=? AND
       (?!='approve' OR NOT EXISTS (SELECT 1 FROM voyage_amendments mine JOIN voyage_amendments alt
         ON alt.owner=mine.owner AND alt.parent_id=mine.parent_id AND alt.parent_digest=mine.parent_digest AND alt.id!=mine.id
         JOIN requests done ON done.owner=alt.owner AND done.id=alt.id AND done.state='approved'
         WHERE mine.owner=requests.owner AND mine.id=requests.id)) AND
       (state!='character_later' OR EXISTS (SELECT 1 FROM character_reviews v WHERE v.owner=requests.owner AND v.id=requests.id
        AND v.version=requests.version AND v.feedback=?))`)
      .bind(state, decision === 'return' ? feedback : null, state, owner, id, version, current.state, decision, previousFeedback ?? null),
    db.prepare(`INSERT INTO character_reviews(owner,id,version,decision,feedback,start_date,end_date)
      SELECT owner,id,version,?,?,?,? FROM requests WHERE owner=? AND id=? AND version=? AND changes()=1
      ON CONFLICT(owner,id,version) DO UPDATE SET decision=excluded.decision,feedback=excluded.feedback,
        start_date=excluded.start_date,end_date=excluded.end_date`)
      .bind(decision, feedback, dates?.startDate ?? null, dates?.endDate ?? null, owner, id, version),
  ];
  if (decision === 'return') {
    const event = await digest(JSON.stringify([owner, id, version]));
    changes.push(db.prepare(`INSERT INTO events SELECT ?,owner,id,? FROM requests WHERE owner=? AND id=? AND version=?
      AND state='returned' AND changes()=1 ON CONFLICT DO NOTHING`).bind(event, Date.now(), owner, id, version));
  }
  await db.batch(changes);
  const result = await getRequest(db, owner, id);
  if (!matches(result)) throw new InputError('请刷新后由角色审阅当前版本', 409);
  return result;
}

export async function getRevisionContext(db, owner, row) {
    if (!row.amendmentOrigin) return;
    const {parentId,parentDigest,stopIndex} = row.amendmentOrigin;
    const parent = await getRequest(db,owner,parentId);
    const plan = parent.approvedDraft;
    if (plan?.digest !== parentDigest) throw new InputError('原行程版本已改变',409);
    const itinerary = plan.content.itinerary;
    const {results} = await db.prepare(`SELECT stop_index AS stopIndex,action,branch_choice AS branchChoice
        FROM voyage_amendment_progress WHERE owner=? AND id=? ORDER BY stop_index`).bind(owner,row.id).all();
    const place = index => voyageStationByIndex(itinerary,index).place;
    return {destination:plan.content.destination,travelDates:plan.travelDates,...(stopIndex===-1 ? {phase:'before_departure'} : {wishFrom:place(stopIndex)}),
        reportedActions:results.map(record=>({...record,place:place(record.stopIndex)})),
        remainingOriginalSchedule:remainingStops(itinerary,stopIndex,results).map(({stopIndex,day,startLocal,durationMinutes,place,route,sourceNumbers})=>
            ({stopIndex,day,startLocal,durationMinutes,place,route,sourceNumbers})),
        sources:plan.content.sources,weather:plan.content.weather,
        instruction:'只有 reportedActions 是本站收到的实际进度。remainingOriginalSchedule 可能包含尚未回传的活动；按目的地此刻的时间核对尚可调整的部分，保留已发生的行动。请提交完整余程。保留同名站点可省略映射；替换时在 revisionStops 填原 stopIndex 和新主线下标 to（从 0 开始），取消时填 to=null 并写 reason。需要原稿详情时用 parentId 读取。'};
}
