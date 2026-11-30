import { OAuthProvider, getOAuthApi } from '@cloudflare/workers-oauth-provider';
import {deliverWish, deviceTransfer, getRevisionContext, issueWishPass, reviewWish} from './wishes.mjs';
import {
  checkId,
  createRequest,
  digest,
  draftSchema,
  enableCharacterReview,
  enableChatReview,
  getRequest,
  InputError,
  review,
  reviewCharacter,
  submitDraft,
  supplementPhotos,
} from './plans.mjs';
import { stopPhotosSchema } from '../../utils/voyage/photos.ts';
import { CallbackVerificationError, catalog, deliverPending, subscribedGrants, subscription } from './events.mjs';
import { recordChatReview, referencePage, reviewCard } from './chat-review.mjs';
import { cardHtml, cardMime, cardSchema, cardUri, reviewInstructions } from './review-card.mjs';
import { plannerFormat, voyagePlanningGuide } from './planning-guide.mjs';
import { submissionNotes } from './submission-notes.mjs';
import { legacyRouteGuide } from './legacy-route.mjs';

const scope = 'travel:plan';
const noArgs = { type: 'object', properties: {}, additionalProperties: false };
const idArg = { type: 'string', minLength: 8, maxLength: 96 };
const tools = [
  {
    name: 'list_pending_requests',
    description: '列出当前账户待策划的虚拟旅行申请。',
    inputSchema: noArgs,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_trip_request',
    description: '读取最新版本、plannerFormat、reviewStage、修改意见和主人选发的角色资料。按 planningGuide 调研，按 submissionNotes 交稿。若 reference.nextOffset 有值，接着调用 get_trip_reference。',
    inputSchema: {
      type: 'object',
      required: ['requestId'],
      properties: { requestId: idArg },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_trip_reference',
    description: '按 get_trip_request 或上一页返回的 nextOffset 读取该申请的角色资料原文。',
    inputSchema: { type: 'object', required: ['requestId','offset'], additionalProperties: false,
      properties: { requestId: idArg, offset: { type: 'integer', minimum: 0 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'show_draft_review',
    description: '在当前聊天展示已讲解的这版首稿审阅卡。按钮和此卡的答复只审核这份申请的指定版本。完整稿及备选仍在聊天里展示。',
    inputSchema:{type:'object',additionalProperties:false,required:['requestId','version','digest'],properties:{
      requestId:idArg,version:{type:'integer',minimum:1},digest:{type:'string',pattern:'^[0-9a-f]{64}$'}}},
    outputSchema:cardSchema,
    annotations:{readOnlyHint:true,openWorldHint:false},
    _meta:{ui:{resourceUri:cardUri},'openai/outputTemplate':cardUri},
  },
  {
    name: 'record_chat_review',
    description: '转交本人看过该版后的新答复。回复审阅卡或明确的单版审批问题时，用该卡的 requestId、version 和 digest，可原样提交嗯、OK、通过或修改意见。不明确指向时用原申请编号。ownerReply 必须是本人当下原话。character_review 表示仍待旅行者答复。',
    _meta:{ui:{visibility:['model','app']},'openai/widgetAccessible':true},
    inputSchema: { type: 'object', additionalProperties: false,
      required: ['requestId','version','digest','decision','ownerReply'],
      properties: { requestId: idArg, version: { type: 'integer', minimum: 1 },
        digest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, decision: { type: 'string', enum: ['approve','return'] },
        ownerReply: { type: 'string', minLength: 1, maxLength: 1000 } } },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'submit_draft',
    description: '按 get_trip_request 的最新版本提交完整稿。首次由主人审主线与全部备选，之后由角色确认改稿。先查生活、文化、交通、天气、费用和有许可的实景照片。用 itinerary.branches 提交会替换后续接驳的完整备选；choices 仅写站内活动。outline、reviewLabel 和现场选择摘要不透露惊喜；scene 写当下现场，角色自行回应。交稿后读回核对。',
    inputSchema: {
      type: 'object',
      required: ['requestId', 'baseVersion', 'draft'],
      additionalProperties: false,
      properties: { requestId: idArg, baseVersion: { type: 'integer', minimum: 0 }, draft: draftSchema },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'supplement_stop_photos',
    description: '为已有待审分站稿补充缺少的实景照片。序号从 1 开始，先按主线顺序，再按分歧点、备选、备选站依次计数。保留行程原文，生成新的待审版本。按申请的 reviewStage 交回相应审稿人。',
    inputSchema: { type: 'object', additionalProperties: false, required: ['requestId','baseVersion','baseDigest','stops'],
      properties: { requestId: idArg, baseVersion: { type: 'integer', minimum: 1 }, baseDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        stops: { type: 'array', minItems: 1, maxItems: 48, items: { type: 'object', additionalProperties: false, required: ['stopNumber','visuals'],
          properties: { stopNumber: { type: 'integer', minimum: 1 }, visuals: stopPhotosSchema } } } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
const rpc = (id, result) => Response.json({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message, data) =>
  Response.json({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
async function jsonBody(req, max = 64000) {
  if (Number(req.headers.get('content-length')) > max) throw new InputError('请求过大', 413);
  const reader = req.body?.getReader();
  if (!reader) throw new InputError('缺少正文');
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new InputError('请求过大', 413);
    }
    parts.push(value);
  }
  try {
    return JSON.parse(await new Blob(parts).text());
  } catch {
    throw new InputError('无效 JSON');
  }
}
const planner = {
  async fetch(req, env, ctx) {
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    if (!ctx.props?.owner || !ctx.auth?.scope?.includes(scope)) return new Response(null, { status: 403 });
    const { owner } = ctx.props;
    let id = null,
      method = '';
    try {
      const input = await jsonBody(req, 524288);
      if (input?.jsonrpc !== '2.0' || typeof input.method !== 'string')
        return rpcError(null, -32600, 'Invalid request');
      ({ method, id = null } = input);
      const params = input.params ?? {};
      if (method.startsWith('notifications/') && input.id === undefined)
        return new Response(null, { status: 202 });
      if (method === 'initialize')
        return rpc(id, {
          protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(params.protocolVersion)
            ? params.protocolVersion
            : '2025-11-25',
          capabilities: { tools: {}, events: {}, resources: {} },
          serverInfo: { name: 'sully-voyage', version: '1.0.0' },
        });
      if (method === 'ping') return rpc(id, {});
      if (method === 'tools/list') return rpc(id, { tools });
      if (method === 'resources/list') return rpc(id,{resources:[{uri:cardUri,name:'旅行审阅卡',mimeType:cardMime}]});
      if (method === 'resources/templates/list') return rpc(id,{resourceTemplates:[]});
      if (method === 'resources/read') {
        if (params.uri !== cardUri) return rpcError(id,-32002,'找不到这张审阅卡');
        return rpc(id,{contents:[{uri:cardUri,mimeType:cardMime,text:cardHtml,
          _meta:{ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}}}}]});
      }
      if (method === 'events/list') {
        console.info('voyage.events', method);
        return rpc(id, catalog);
      }
      if (method === 'events/subscribe' || method === 'events/unsubscribe') {
        console.info('voyage.events', method, 'received');
        const grant = await env.OAUTH_PROVIDER.unwrapToken(ctx.auth.token);
        const sub = await subscription(env, owner, method, params, grant?.grantId);
        console.info('voyage.events', method, 'saved');
        if (method === 'events/subscribe') ctx.waitUntil(deliverPending(env, owner));
        return rpc(id, sub);
      }
      if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
      const args = params.arguments ?? {};
      let result;
      if (params.name === 'list_pending_requests') {
        result = (
          await env.DB.prepare(
            "SELECT id,version,state,created FROM requests WHERE owner=? AND state IN ('requested','returned') ORDER BY created LIMIT 100",
          )
            .bind(owner)
            .all()
        ).results;
      } else if (params.name === 'get_trip_request' || params.name === 'get_trip_reference' || params.name === 'show_draft_review') {
        const { referenceText, ...row } = await getRequest(env.DB, owner, args.requestId);
        let card = null;
        if (params.name !== 'get_trip_reference' && row.state === 'draft' && row.reviewMode === 'chat') {
          const grant = await env.OAUTH_PROVIDER.unwrapToken(ctx.auth.token);
          card = await reviewCard(env.DB, owner, grant?.grantId, row);
        }
        if (params.name === 'show_draft_review') {
          if (row.version !== args.version || row.draft?.digest !== args.digest)
            throw new InputError('请先展示当前第 ' + row.version + ' 版。' + (row.draft?.content.revisionBrief || row.draft?.content.outline || ''));
          if (!card) throw new InputError('这份稿现在无需由此连接审批，请查看最新回执。');
          return rpc(id,{structuredContent:card,content:[{type:'text',text:JSON.stringify(card)}]});
        }
        result = params.name === 'get_trip_reference'
          ? referencePage(referenceText, args.offset)
          : { ...row, ...(row.amendmentOrigin && {revisionContext:await getRevisionContext(env.DB,owner,row)}),
            plannerFormat, planningGuide: voyagePlanningGuide, submissionNotes, legacyRouteGuide, reviewInstructions,
            ...(card && {ownerReviewCard:card}), reference: referencePage(referenceText) };
      } else if (params.name === 'record_chat_review') {
        const grant = await env.OAUTH_PROVIDER.unwrapToken(ctx.auth.token);
        if (!grant?.grantId) throw new InputError('缺少聊天审核授权', 403);
        const row = await recordChatReview(env.DB, owner, grant.grantId, args);
        if (row.state === 'returned') ctx.waitUntil(deliverPending(env, owner));
        const labels={character_review:'已通过，待旅行者审阅',approved:row.requireCharacterReview?'旅行者已确认行程':'行程已通过',
          returned:row.characterReview?'旅行者已寄出修改意见':'修改意见已寄给策划',character_later:'旅行者想稍后决定',declined:'旅行者已婉拒'};
        result = { id: row.id, state: row.state, version: row.version, feedback: row.feedback, reviewStatus:labels[row.state] };
      } else if (params.name === 'submit_draft') {
        const saved = await submitDraft(env.DB, owner, args.requestId, args.baseVersion, args.draft);
        const current = await getRequest(env.DB,owner,args.requestId);
        result = {...saved,currentVersion:current.version,state:current.state,reviewStage:current.reviewStage,
          nextAction:current.version!==saved.version?'已有更新，请读取当前版本。':current.state==='character_review'
            ?'这份稿已交旅行者。等旅行者的实际答复，修改意见会回到这份申请。'
            :current.state==='draft'?'请展示初始方案及所有备选，等主人决定。':'请读取当前状态。'};
      } else if (params.name === 'supplement_stop_photos')
        result = await supplementPhotos(env.DB, owner, args.requestId, args.baseVersion, args.baseDigest, args.stops);
      else return rpcError(id, -32602, 'Unknown tool');
      return rpc(id, { content: [{ type: 'text', text: JSON.stringify(result) }] });
    } catch (e) {
      const message = e instanceof InputError ? e.message : '处理失败，请重试';
      if (method === 'tools/call')
        return rpc(id, { isError: true, content: [{ type: 'text', text: message }] });
      if (method === 'events/subscribe' || method === 'events/unsubscribe') {
        if (e instanceof CallbackVerificationError) {
          console.warn('voyage.events', method, e.reason, e.httpStatus ?? 0);
          return rpcError(id, -32015, 'CallbackEndpointError', { reason: e.reason });
        }
        console.warn('voyage.events', method, e instanceof InputError ? e.message : 'internal_error');
      }
      return rpcError(id, e instanceof InputError ? -32602 : -32603, message);
    }
  },
};

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => '&#' + char.charCodeAt(0) + ';');
async function authorize(req, env) {
  const oauth = env.OAUTH_PROVIDER;
  if (req.method === 'GET') {
    const auth = await oauth.parseAuthRequest(req);
    const info = await oauth.describeConsent(auth);
    const consent = await oauth.beginConsent(auth);
    consent.headers.set('Content-Type', 'text/html; charset=utf-8');
    consent.headers.set('Cache-Control', 'no-store');
    const body =
      '<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>旅迹 · 连接 Dot</title>' +
      '<main style="max-width:30em;margin:12vh auto;padding:1em;font:16px/1.6 system-ui"><h1>连接旅行策划</h1><p>' +
      escape(info.clientName) +
      ' 可读取你选发的简报和角色资料，并提交草稿。你在旅迹启用聊天审核后，这个连接可以转达你对该申请的决定。</p>' +
      '<p>授权返回 ' +
      escape(info.redirectHost) +
      '</p>' +
      (info.clientDomain ? '<p>客户端域名 ' + escape(info.clientDomain) + '</p>' : '') +
      (info.redirectIsLoopback ? '<p>授权将返回此设备上的客户端。</p>' : '') +
      '<form method="post"><input type="hidden" name="handle" value="' +
      escape(consent.handle) +
      '"><label>旅行策划配对码 <input type="password" name="code" maxlength="100" autocomplete="off"></label><p><button name="decision" value="allow">同意连接</button> <button name="decision" value="deny">取消</button></p></form></main></html>';
    return new Response(body, { headers: consent.headers });
  }
  if (req.method !== 'POST' || req.headers.get('origin') !== new URL(req.url).origin)
    return new Response(null, { status: 403 });
  const form = await req.formData(),
    handle = String(form.get('handle') ?? '');
  if (form.get('decision') !== 'allow') {
    const denied = await oauth.denyConsent(req, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const owner = await lookup(env, 'consent_hash', form.get('code'));
  if (!owner)
    return new Response('配对码不正确。请返回重试。', {
      status: 403,
      headers: { 'Content-Type': 'text/plain;charset=utf-8', 'Cache-Control': 'no-store' },
    });
  const grant = await oauth.approveConsent(req, handle);
  const granted = grant.request.scope.filter((s) => s === scope || s === 'offline_access');
  if (!grant.request.scope.length) granted.push(scope);
  if (!granted.includes(scope)) return new Response('这项连接需要 travel:plan 授权。', { status: 403 });
  const result = await oauth.completeAuthorization({
    request: grant.request,
    userId: owner,
    scope: granted,
    metadata: { label: '旅行策划' },
    props: { owner },
  });
  grant.headers.set('Location', result.redirectTo);
  return new Response(null, { status: 302, headers: grant.headers });
}
async function lookup(env, column, code) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{36,96}$/.test(code)) return null;
  const sql =
    column === 'consent_hash'
      ? 'SELECT id FROM accounts WHERE consent_hash=?'
      : 'SELECT id FROM accounts WHERE device_hash=?';
  return (
    (
      await env.DB.prepare(sql)
        .bind(await digest(code))
        .first()
    )?.id ?? null
  );
}
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
};
async function device(req, env, ctx) {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const owner = await lookup(
    env,
    'device_hash',
    (req.headers.get('authorization') || '').replace(/^Bearer /, ''),
  );
  const json = (value, status = 200) => Response.json(value, { status, headers: cors });
  if (!owner) return json({ error: '设备配对码无效' }, 401);
  const path = new URL(req.url).pathname;
  try {
    if (path === '/device/status' && req.method === 'GET') {
      const grants = await subscribedGrants(env, owner);
      return json({ subscriptions: grants.length, chatReviewAvailable: new Set(grants).size === 1, characterReference: true, requireCharacterReview: true,
        travelWishes: true, travelerRevisions: true, plannerFormat });
    }
    const match = /^\/device\/requests\/([A-Za-z0-9_-]+)(\/review|\/chat-review|\/character-review|\/require-character-review|\/wish-pass|\/wish|\/transfer)?$/.exec(path);
    if (!match) return json({ error: '不存在的入口' }, 404);
    const id = checkId(match[1]);
    if (match[2] === '/transfer' && req.method === 'POST') {
      const row = await deviceTransfer(env.DB,owner,id,await jsonBody(req,2000));
      if (row.state==='returned') ctx.waitUntil(deliverPending(env,owner));
      return json(row);
    }
    if (match[2] === '/wish-pass' && req.method === 'POST') {
      const input = await jsonBody(req,1000);
      return json({pass:await issueWishPass(env,owner,id,input.planDigest)});
    }
    if (match[2] === '/wish' && req.method === 'POST') {
      const input = await jsonBody(req,6000);
      const pass = await issueWishPass(env,owner,id,input.planDigest);
      const {requestId} = await deliverWish(env,pass,input);
      ctx.waitUntil(deliverPending(env,owner));
      return json({requestId});
    }
    if (req.method === 'POST' && match[2] === '/require-character-review')
      return json(await enableCharacterReview(env.DB, owner, id));
    if (req.method === 'POST' && (match[2] === '/review' || match[2] === '/character-review')) {
      const handle = match[2] === '/review' ? review : reviewCharacter;
      const row = await handle(env.DB, owner, id, await jsonBody(req, 16000));
      if (row.state === 'returned') ctx.waitUntil(deliverPending(env, owner));
      return json(row);
    }
    if (req.method === 'POST') {
      const body = await jsonBody(req, match[2] ? 1000 : 1600000);
      let reviewer = null;
      if (match[2] || body.reviewMode === 'chat') {
        const grants = [...new Set(await subscribedGrants(env, owner))];
        if (grants.length !== 1) throw new InputError('请先确认唯一的 Dot 订阅，再开启聊天审核', 409);
        reviewer = grants[0];
      }
      if (match[2]) await enableChatReview(env.DB, owner, id, reviewer);
      else {
        await createRequest(env.DB, owner, id, body.brief, body.referenceText, reviewer, body.requireCharacterReview);
        ctx.waitUntil(deliverPending(env, owner));
      }
    } else if (req.method !== 'GET' || match[2]) return json({ error: '请求方式无效' }, 405);
    const row = await getRequest(env.DB, owner, id);
    if (req.method === 'GET' && ['requested', 'returned'].includes(row.state))
      ctx.waitUntil(deliverPending(env, owner));
    return json(row);
  } catch (e) {
    return json(
      { error: e instanceof InputError ? e.message : '暂时无法处理，请重试' },
      e instanceof InputError ? e.status : 500,
    );
  }
}
const fallback = {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    if (path === '/authorize') return authorize(req, env);
    if (path.startsWith('/device/')) return device(req, env, ctx);
    if ((path === '/travel-wish' || path === '/travel-wish/review') && req.method === 'POST') {
      try {
        const pass = (req.headers.get('authorization') || '').replace(/^Bearer /,'');
        const input = await jsonBody(req,16000);
        if (path === '/travel-wish/review') {
          const {owner,response} = await reviewWish(env,pass,input);
          if ((input.decision || input.unavailable) && response.state==='returned') ctx.waitUntil(deliverPending(env,owner));
          return Response.json(response,{headers:{'Cache-Control':'no-store'}});
        }
        const {owner, requestId} = await deliverWish(env,pass,input);
        ctx.waitUntil(deliverPending(env,owner));
        return Response.json({requestId},{headers:{'Cache-Control':'no-store'}});
      } catch (error) {
        return Response.json({error:error instanceof InputError ? error.message : '心愿未送达'},{status:error instanceof InputError ? error.status : 500});
      }
    }
    if (path === '/health') return Response.json({ service: 'sully-voyage', protocol: 1, travelWishes: true, travelerRevisions: true, plannerFormat });
    return new Response(null, { status: 404 });
  },
};
const options = {
  apiRoute: '/mcp',
  apiHandler: planner,
  defaultHandler: fallback,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  scopesSupported: [scope, 'offline_access'],
  requiredScopes: [scope],
  clientIdMetadataDocumentEnabled: true,
};
export default {
  async fetch(req, env, ctx) {
    const origin = new URL(req.url).origin;
    const provider = new OAuthProvider({
      ...options,
      resourceMetadata: { resource: origin + '/mcp', authorization_servers: [origin] },
    });
    return provider.fetch(req, env, ctx);
  },
  async scheduled(_event, env) {
    const now = Date.now();
    const { results } = await env.DB.prepare(
      `SELECT s.owner FROM deliveries d JOIN subscriptions s ON s.id=d.sub
        JOIN events e ON e.id=d.event JOIN requests r ON r.owner=e.owner AND r.id=e.request_id
        WHERE d.received IS NULL AND d.attempts<12 AND d.lease_until<=? AND s.expires>? AND r.state IN ('requested','returned')
        AND e.rowid=(SELECT MAX(x.rowid) FROM events x WHERE x.owner=e.owner AND x.request_id=e.request_id)
        GROUP BY s.owner ORDER BY MIN(d.lease_until) LIMIT 8`,
    )
      .bind(now, now)
      .all();
    if (!results.length) return;
    const retryEnv = { ...env, OAUTH_PROVIDER: getOAuthApi(options, env) };
    for (const { owner } of results) await deliverPending(retryEnv, owner);
  },
};
