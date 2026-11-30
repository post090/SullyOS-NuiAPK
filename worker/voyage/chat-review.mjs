import { checkId, cleanText, InputError, review } from './plans.mjs';

const normalize = text => text.normalize('NFKC').trim().toLowerCase();
function approvalLabel(reply, version, bound) {
  const words = normalize(reply).replace(/[。.!！]+$/u, '').trim();
  if (bound && /^(嗯+|好|好的|可以|同意|ok|okay|yes)$/u.test(words)) return '';
  const terms = ['确认通过', '确认批准', '就按这版走', '按这版走', '批准', '通过', 'approved', 'approve'];
  const editions = [...words.matchAll(/第\s*(\d+)\s*版/gu)];
  if (editions.some(match => Number(match[1]) !== version)) return null;
  const label = words.replace(/第\s*\d+\s*版/gu, '').replace(/^[\s,:，：]+|[\s,:，：]+$/gu, '');
  for (const term of terms) {
    if (label.endsWith(term)) return label.slice(0, -term.length).replace(/[\s,:，：]+$/u, '');
    if (label.startsWith(term)) return label.slice(term.length).replace(/^[\s,:，：]+/u, '');
  }
  return null;
}
function identifies(label, row) {
  if (label === '') return true;
  if (label === '[' + normalize(row.id) + ']') return true;
  if (['分站版', '详细版', '详版'].includes(label)) return !!row.detailed;
  if (['简版', '简稿', '简略版'].includes(label)) return !row.detailed;
  // Match the place the person named, without treating a negative or hypothetical reply as a title.
  if (label.length < 2 || /^(?:不想|不要|暂不|还没|没有|绝不|不能|能否|是否|如果|假如|要是)/u.test(label)) return false;
  return normalize(row.destination).includes(label);
}

export async function reviewCard(db, owner, grant, row) {
  if (!grant || row.state !== 'draft' || row.reviewMode !== 'chat' || row.reviewStage !== 'owner_initial' || !row.draft) return null;
  const { version, digest, content } = row.draft;
  const key = [owner, row.id, version, grant];
  // Keep the same handle for redisplay and concurrent reads. The OAuth grant is checked again on every decision.
  await db.prepare("INSERT INTO owner_review_cards(owner,id,version,reviewer_grant,handle) SELECT r.owner,r.id,r.version,o.reviewer_grant,? FROM requests r JOIN request_options o USING(owner,id) WHERE r.owner=? AND r.id=? AND r.version=? AND o.reviewer_grant=? AND r.state='draft' ON CONFLICT(owner,id,version,reviewer_grant) DO NOTHING")
    .bind('card_' + crypto.randomUUID(), ...key).run();
  const card = await db.prepare('SELECT handle FROM owner_review_cards WHERE owner=? AND id=? AND version=? AND reviewer_grant=?').bind(...key).first();
  return card && { requestId:card.handle, version, digest, destination:content.destination, outline:content.outline };
}

async function newerEdition(db,owner,target) {
  const changes=[];
  const {results}=await db.prepare('SELECT content FROM drafts WHERE owner=? AND id=? AND version IN (?,?) ORDER BY version')
    .bind(owner,target.id,target.version,target.currentVersion).all();
  const [previous,current]=results.map(row=>JSON.parse(row.content));
  if (previous && current) {
    if (previous.destination!==current.destination) changes.push(previous.destination+' 改为 '+current.destination);
    if (previous.outline!==current.outline) changes.push('给旅行者的信已改写');
    const oldStops=previous.itinerary?.stops ?? [], stops=current.itinerary?.stops ?? [];
    if (stops.length!==oldStops.length) changes.push('站数从 '+oldStops.length+' 调整到 '+stops.length);
    for (const [i,stop] of stops.entries()) {
      const old=oldStops[i]; if (!old) continue;
      if (old.startLocal!==stop.startLocal || old.day!==stop.day)
        changes.push('第 '+(i+1)+' 站从第 '+old.day+' 天 '+old.startLocal+' 改为第 '+stop.day+' 天 '+stop.startLocal);
      else if (old.route!==stop.route || old.place!==stop.place) changes.push('第 '+(i+1)+' 站的地点或接驳已调整');
      if (changes.length>=4) break;
    }
  }
  const difference = [changes.join('，'),target.changeNote || target.currentOutline].filter(Boolean).join('。');
  return '这张是第 ' + target.version + ' 版，当前是「' + target.currentDestination + '」第 ' + target.currentVersion
    + ' 版。请刷新并展示新版后再审阅。' + difference;
}

export async function recordChatReview(db, owner, grant, args) {
  const reference = checkId(args.requestId);
  if (!Number.isSafeInteger(args.version) || args.version < 1 || !/^[a-f0-9]{64}$/.test(args.digest))
    throw new InputError('请指定你展示给用户的草稿版本');
  const binding = await db.prepare('SELECT id,version FROM owner_review_cards WHERE owner=? AND reviewer_grant=? AND handle=?')
    .bind(owner,grant,reference).first();
  if (binding && binding.version !== args.version) throw new InputError('这张卡绑定了另一版。请刷新并展示要审核的版本。',409);
  const id = binding?.id ?? reference;
  const target = await db.prepare(
    "SELECT r.id,r.state,r.version AS currentVersion,d.version,json_extract(d.content,'$.destination') AS destination,json_type(d.content,'$.itinerary') IS NOT NULL AS detailed,json_extract(latest.content,'$.destination') AS currentDestination,json_extract(latest.content,'$.revisionBrief') AS changeNote,json_extract(latest.content,'$.outline') AS currentOutline FROM request_options o JOIN requests r USING(owner,id) JOIN drafts d ON d.owner=r.owner AND d.id=r.id AND d.version=? AND d.digest=? JOIN drafts latest ON latest.owner=r.owner AND latest.id=r.id AND latest.version=r.version WHERE o.owner=? AND o.id=? AND o.reviewer_grant=?",
  ).bind(args.version, args.digest, owner, id, grant).first();
  if (!target) throw new InputError('请核对本次聊天审核的授权和草稿版本', 403);
  if (target.currentVersion !== target.version) throw new InputError(await newerEdition(db,owner,target), 409);
  const reply = cleanText(args.ownerReply, 1000);
  let label = '';
  if (args.decision === 'approve') {
    label = approvalLabel(reply, args.version, !!binding);
    if (label === null || !identifies(label, target))
      throw new InputError('这句没有明确回复是否同意这份稿。请问「' + target.destination + '」第 ' + args.version + ' 版可以交给旅行者吗？');
  } else if (args.decision !== 'return') {
    throw new InputError('审核决定无效');
  }
  if (!binding && target.state === 'draft') {
    const { results } = await db.prepare(
      "SELECT r.id,r.version,json_extract(d.content,'$.destination') AS destination,json_type(d.content,'$.itinerary') IS NOT NULL AS detailed FROM requests r JOIN request_options o USING(owner,id) JOIN drafts d ON d.owner=r.owner AND d.id=r.id AND d.version=r.version WHERE r.owner=? AND o.reviewer_grant=? AND r.state='draft' ORDER BY r.created,r.id",
    ).bind(owner, grant).all();
    const hasVersion = /第\s*\d+\s*版/u.test(normalize(reply));
    const matches = results.filter(row => (!hasVersion || row.version === args.version) && identifies(label, row));
    if (matches.length > 1)
      throw new InputError('有多份待审草稿，你想审哪一份？' + matches.map(row => row.destination + '（第 ' + row.version + ' 版）').join('、'));
  }
  return review(db, owner, id, {
    decision: args.decision, version: args.version, digest: args.digest, feedback: reply, ownerReply:args.ownerReply,
  }, grant);
}

// Keep long verbatim references readable via MCP without splitting a Unicode character.
export function referencePage(text, offset = 0) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length ||
      (offset < text.length && /[\uDC00-\uDFFF]/u.test(text[offset]))) throw new InputError('角色资料起点无效');
  let end = Math.min(offset + 6000, text.length);
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}
