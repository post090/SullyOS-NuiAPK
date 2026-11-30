import { MAX_VOYAGE_REFERENCE_BYTES } from '../../utils/voyage/referenceLimits.js';
import { itinerarySchema, MAX_VOYAGE_SOURCES, readItinerary } from '../../utils/voyage/itinerary.ts';
import { readTravelDates } from '../../utils/voyage/reviewDates.ts';
import { hasSubmissionNotes, restoreSubmissionNotes } from './submission-notes.mjs';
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
    outline: { type: 'string', maxLength: fields.outline, description: '供出发前了解的大概安排和节奏；分站时间、在地资料与探索选择单独放在 itinerary。' },
    sources: { type: 'array', minItems: 1, maxItems: MAX_VOYAGE_SOURCES, items: { type: 'string', format: 'uri' } },
    itinerary: itinerarySchema,
  },
};
function validateDraft(value) {
  if (!value || !Array.isArray(value.sources) || !value.sources.length || value.sources.length > MAX_VOYAGE_SOURCES)
    throw new InputError('请列出资料来源');
  const draft = Object.fromEntries(
    Object.entries(fields).map(([key, max]) => [key, cleanText(value[key], max)]),
  );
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
  return draft;
}
export async function createRequest(db, owner, id, input, referenceText = '', reviewerGrant = null, requireCharacterReview = false) {
  checkId(id);
  if (typeof requireCharacterReview !== 'boolean') throw new InputError('角色审核选项无效');
  const brief = cleanText(input, 2000);
  if (typeof referenceText !== 'string' || encoder.encode(referenceText).length > MAX_VOYAGE_REFERENCE_BYTES)
    throw new InputError('角色资料超过 256 KiB，请减少所选条目', 413);
  const now = Date.now();
  const event = await digest(JSON.stringify([owner, id, 0]));
  await db.batch([
    db
      .prepare(
        "INSERT INTO requests(owner,id,brief,state,created) VALUES(?,?,?,'requested',?) ON CONFLICT DO NOTHING",
      )
      .bind(owner, id, brief, now),
    db.prepare(
      'INSERT INTO request_options(owner,id,reference_text,reviewer_grant) SELECT owner,id,?,? FROM requests WHERE owner=? AND id=? AND changes()=1',
    ).bind(referenceText, reviewerGrant, owner, id),
    db.prepare(
      'INSERT INTO character_review_requests(owner,id) SELECT owner,id FROM requests WHERE owner=? AND id=? AND ?=1 AND changes()=1',
    ).bind(owner, id, Number(requireCharacterReview)),
    db
      .prepare(
        'INSERT INTO events SELECT ?,owner,id,created FROM requests WHERE owner=? AND id=? AND brief=? ON CONFLICT DO NOTHING',
      )
      .bind(event, owner, id, brief),
  ]);
  const row = await db.prepare(
    "SELECT r.brief,COALESCE(o.reference_text,'') AS referenceText,c.id IS NOT NULL AS requiresRole FROM requests r LEFT JOIN request_options o USING(owner,id) LEFT JOIN character_review_requests c USING(owner,id) WHERE r.owner=? AND r.id=?",
  ).bind(owner, id).first();
  if (row.brief !== brief || row.referenceText !== referenceText || Boolean(row.requiresRole) !== requireCharacterReview)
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
    if (!itinerary?.stops?.length || itinerary.stops.some(stop => !stop.visuals))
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
        (SELECT p.feedback FROM character_reviews p WHERE p.owner=r.owner AND p.id=r.id AND p.version<r.version AND p.decision='return'
          ORDER BY p.version DESC LIMIT 1) AS priorRoleFeedback
       FROM requests r LEFT JOIN request_options o USING(owner,id) LEFT JOIN character_review_requests c USING(owner,id)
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
  const { requiresRole, roleDecision, roleFeedback, priorRoleFeedback, startDate, endDate, ...request } = row;
  const characterReview = roleDecision ? { version: row.version, decision: roleDecision, feedback: roleFeedback,
    ...(roleDecision === 'approve' && { startDate, endDate }) } : null;
  let approvedDraft = row.approved === row.version ? draft : await load(row.approved);
  if (approvedDraft && roleDecision === 'approve')
    approvedDraft = { ...approvedDraft, travelDates: { startDate, endDate, timeZone: approvedDraft.content.itinerary.timeZone } };
  return { ...request, requireCharacterReview: Boolean(requiresRole), characterReview,
    ...(priorRoleFeedback && { previousCharacterFeedback: priorRoleFeedback }), draft, approvedDraft };
}
export async function submitDraft(db, owner, id, baseVersion, value) {
  checkId(id);
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) throw new InputError('草稿基础版本无效');
  const version = baseVersion + 1;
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
  if (!draft.itinerary || draft.itinerary.stops.some(stop => !stop.visuals)) {
    // A pre-upgrade client may retry a draft that D1 already saved before its connection dropped.
    const previous = await db.prepare('SELECT digest FROM drafts WHERE owner=? AND id=? AND version=?')
      .bind(owner, id, version).first();
    if (previous?.digest === hash) return { version, digest: hash };
    throw new InputError('新草稿需要每站的路线、费用、天气、现场资料、可选行动和实景参考照。找不到可用照片时请说明原因。');
  }
  const roleBriefing = !legacyRoute && draft.itinerary.stops.every(stop => stop.effort !== undefined && stop.flexibleMinutes !== undefined);
  return saveVersion(db, owner, id, baseVersion, content, hash, 'requested', 'returned', roleBriefing);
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
  const stops = draft.itinerary?.stops;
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
  return saveVersion(db, owner, id, baseVersion, content, await digest(content), 'draft', 'draft');
}

async function saveVersion(db, owner, id, baseVersion, content, hash, firstState, secondState, roleBriefing = true) {
  const version = baseVersion + 1;
  // A device may opt into character review at the same time an older planner submits its draft.
  const eligible = roleBriefing ? '' : ' AND NOT EXISTS(SELECT 1 FROM character_review_requests c WHERE c.owner=requests.owner AND c.id=requests.id)';
  await db.batch([
    db
      .prepare(
        'INSERT INTO drafts SELECT owner,id,?,?,? FROM requests WHERE owner=? AND id=? AND version=? AND state IN (?,?)' + eligible + ' ON CONFLICT DO NOTHING',
      )
      .bind(version, hash, content, owner, id, baseVersion, firstState, secondState),
    db
      .prepare(
        "UPDATE requests SET state='draft', version=? WHERE owner=? AND id=? AND version=? AND state IN (?,?) AND EXISTS(SELECT 1 FROM drafts WHERE owner=? AND id=? AND version=? AND digest=?)" + eligible,
      )
      .bind(version, owner, id, baseVersion, firstState, secondState, owner, id, version, hash),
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
export async function reviewCharacter(db, owner, id, input) {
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
  const previousFeedback = current.state === 'character_later' ? current.characterReview?.feedback : undefined;
  if (!['character_review', 'character_later'].includes(current.state) || input.previousFeedback !== previousFeedback)
    throw new InputError('请刷新后由角色审阅当前版本', 409);

  const changes = [
    db.prepare(`UPDATE requests SET state=?,feedback=?,approved=CASE WHEN ?='approved' THEN version ELSE approved END
      WHERE owner=? AND id=? AND version=? AND state=? AND
       (state!='character_later' OR EXISTS (SELECT 1 FROM character_reviews v WHERE v.owner=requests.owner AND v.id=requests.id
        AND v.version=requests.version AND v.feedback=?))`)
      .bind(state, decision === 'return' ? feedback : null, state, owner, id, version, current.state, previousFeedback ?? null),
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
