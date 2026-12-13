import assert from 'node:assert/strict';
// @vitest-environment node
import { test, onTestFinished, vi } from 'vitest';
import { createRequest, digest, enableCharacterReview, enableChatReview, getRequest, review, reviewCharacter, submitDraft, supplementPhotos } from './plans.mjs';
import { deliverPending, subscription, subscribedGrants } from './events.mjs';
import { recordChatReview, referencePage, reviewCard } from './chat-review.mjs';
import { cardUri, cardMime } from './review-card.mjs';
import { issueWishPass, deliverWish, reviewWish, getRevisionContext } from './wishes.mjs';
import voyageWorker from './index.mjs';
import { fixture } from './testDatabase.mjs';
import {legacyRouteGuide} from './legacy-route.mjs';
const owner = 'test-space',
  id = 'trip-test-one';
const draft = {
  destination: '测试园林',
  outline: '上午散步',
  weather: '日期未定，临近出发再查分时预报',
  alternatives: '如有雨，在开放的连廊休息',
  sources: ['https://example.org/garden'],
  itinerary: { timeZone: 'Asia/Shanghai', stops: [{
    day: 1, startLocal: '10:30', durationMinutes: 40, place: '测试园林北门', route: '从车站步行约十分钟到北门',
    cost: '票价待核实', weatherPlan: '下雨时改走入口连廊', placeNotes: '园林导览标出了回廊和水池',
    scene: '若水面平静，可留意回廊的倒影', choices: ['在水池边多坐一会', '沿回廊看窗格'], sourceNumbers: [1],
    visuals: { photos: [], unavailableReason: '园林公开目录未标明摄影作品的授权' },
  }] },
};
const roleDraft = { ...draft, itinerary: { ...draft.itinerary,
  stops: draft.itinerary.stops.map(stop => ({ ...stop, effort: 'gentle', flexibleMinutes: 10 })) } };
const [garden] = draft.itinerary.stops;
test('Dot round trips the full reviewed branches, validates every station and preserves its sources', async () => {
  const {DB: db} = fixture();
  await createRequest(db, owner, id, '在港边散步', '', null, true);
  const anchor = {...roleDraft.itinerary.stops[0], reviewLabel:'园林'};
  const afternoon = {...anchor, startLocal:'13:30', place:'老船坞', route:'从园林乘午间班车到船坞'};
  const option = {id:'tomorrow',label:'明早再去',condition:'次日上午有班车',impact:'将散步改到次晨，今晚先休息',
    rejoinRoute:'从码头乘返程渡轮',stops:[{...afternoon,day:2,startLocal:'09:30',route:'由住处搭早班车至船坞'}]};
  const makeDraft = variant => ({...roleDraft,itinerary:{...roleDraft.itinerary,stops:[anchor,afternoon],
    branches:[{atStop:0,rejoinAt:2,defaultLabel:'午后去船坞',defaultCondition:'当天能够乘车往返',options:[variant]}]}});
  for (const omitted of [{visuals:undefined}, {effort:undefined}, {sourceNumbers:[4]}]) {
    await assert.rejects(submitDraft(db,owner,id,0,makeDraft({...option,stops:[{...option.stops[0],...omitted}]})));
  }
  for (const preview of [{label:'拆开蓝信封'}, {condition:'蓝信封到了'}, {impact:'留下蓝信封'}]) {
    const early = {...makeDraft({...option,...preview}),arrivalOnly:['蓝信封']};
    await assert.rejects(submitDraft(db,owner,id,0,early), /到站才揭晓/);
  }
  const plan=makeDraft(option);
  const receipt=await submitDraft(db,owner,id,0,plan);
  assert.deepEqual(await submitDraft(db,owner,id,0,plan),receipt);
  const persisted=(await getRequest(db,owner,id)).draft;
  assert.equal(persisted.digest,receipt.digest);
  assert.deepEqual(persisted.content.itinerary.branches,plan.itinerary.branches);
  assert.equal(persisted.content.itinerary.stops[1].route,afternoon.route);
  // This envelope uses only keys accepted by the installed, older Dot tool.
  const {stops:altStops,...optionMeta}=option;
  const all=[anchor,afternoon,...altStops];
  const metadata={mainStopCount:2,branches:[{...plan.itinerary.branches[0],options:[{...optionMeta,stopCount:1}]}],
    stopFields:all.map(({reviewLabel,effort,flexibleMinutes})=>({reviewLabel,effort,flexibleMinutes}))};
  const transport=meta=>{
    const index=JSON.stringify(meta);
    const cut=index.indexOf(',')+1;
    return {...draft,outline:draft.outline+'\n【旅迹路书 v1】\n'+index.slice(0,cut),
      alternatives:draft.alternatives+'\n【旅迹路书续页】\n'+index.slice(cut),
      itinerary:{timeZone:draft.itinerary.timeZone,stops:all.map(({reviewLabel,effort,flexibleMinutes,...legacy})=>legacy)}};
  };
  assert.deepEqual(await submitDraft(db,owner,id,0,transport(metadata)),receipt);
  const markerOnly=transport({...metadata,mainStopCount:3});
  await assert.rejects(submitDraft(db,owner,id,1,markerOnly),/stopCount/);
  await assert.rejects(submitDraft(db,owner,id,1,transport({...metadata,typo:true})),/未识别/);
  await assert.rejects(submitDraft(db,owner,id,1,{...transport(metadata),alternatives:'只有第一段'}),/JSON/);
  assert.equal((await getRequest(db,owner,id)).version,1);
  const withBrief=transport({...metadata,revisionBrief:'如果船停航，可以等明早或略过。'});
  const v2=await submitDraft(db,owner,id,1,withBrief);
  assert.equal(v2.version,2);
  const saved=(await getRequest(db,owner,id)).draft.content;
  assert.equal(saved.revisionBrief,'如果船停航，可以等明早或略过。');
  assert.deepEqual(saved.itinerary,plan.itinerary);
  assert.equal(saved.outline,plan.outline);
  assert.equal(saved.alternatives,plan.alternatives);
  assert.ok(!JSON.stringify(saved).includes('旅迹路书'));
});
const theaterRoute = '从东门步行到剧院。\r\n入场前留十分钟检票。';
const oldToolDraft = { ...draft, itinerary: { ...draft.itinerary, stops: [
  { ...garden, route: garden.route + '\n行程节奏：轻松 / 自由 30 分钟' },
  { ...garden, place:'园林小剧场', startLocal:'14:00', durationMinutes:50, cost:'虚拟演出费用以场馆公示为准',
    route: theaterRoute + '\r\n行程节奏：适中 / 自由 0 分钟\r\n限定到访日：2027-01-01, 2027-01-02' },
] } };
test('only the owner can see a draft, revisions require review, same operation is idempotent', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '一日步行');
  await createRequest(db, owner, id, '一日步行');
  await assert.rejects(createRequest(db, owner, id, '另一人'), /其他内容/);
  await assert.rejects(getRequest(db, 'other', id), /找不到/);
  const v1 = await submitDraft(db, owner, id, 0, draft);
  assert.deepEqual(await submitDraft(db, owner, id, 0, draft), v1);
  assert.equal((await getRequest(db, owner, id)).approvedDraft, null);
  await assert.rejects(review(db, owner, id, { version: 1, digest: 'wrong', decision: 'approve' }), /刷新/);
  await review(db, owner, id, { ...v1, decision: 'return', feedback: '增加室内备选' });
  const v2 = await submitDraft(db, owner, id, 1, { ...draft, alternatives: '室内展览，闭馆时回酒店' });
  await assert.rejects(submitDraft(db, owner, id, 0, { ...draft, outline: '旧稿' }), /版本/);
  const approved = await review(db, owner, id, { ...v2, decision: 'approve' });
  assert.equal(approved.approvedDraft.digest, v2.digest);
  assert.equal((await review(db, owner, id, { ...v2, decision: 'approve' })).state, 'approved');
});
test('a character can revise, defer and confirm an owner-reviewed edition with explicit local dates', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '夜游', '', null, true);
  await createRequest(db, owner, id, '夜游', '', null, true);
  await assert.rejects(createRequest(db, owner, id, '夜游'), /其他内容/);
  for (const missing of [{ effort: undefined }, { flexibleMinutes: undefined }]) {
    const stops = roleDraft.itinerary.stops.map(stop => ({ ...stop, ...missing }));
    await assert.rejects(submitDraft(db, owner, id, 0, { ...roleDraft, itinerary:{...roleDraft.itinerary, stops} }), /活动强度/);
  }
  const first = await submitDraft(db, owner, id, 0, roleDraft);
  const change = { ...first, decision: 'return', feedback: '我想晚一点出发' };
  await assert.rejects(reviewCharacter(db, owner, id, change), /刷新/);
  const held = await review(db, owner, id, { ...first, decision: 'approve' });
  assert.equal(held.state, 'character_review');
  assert.equal(held.approvedDraft, null);
  assert.equal((await review(db, owner, id, { ...first, decision: 'approve' })).approvedDraft, null);
  await assert.rejects(submitDraft(db, owner, id, 1, roleDraft), /版本/);
  await assert.rejects(reviewCharacter(db, 'someone-else', id, change), /找不到/);
  const returned = await reviewCharacter(db, owner, id, change);
  assert.equal(returned.state, 'returned');
  assert.equal(returned.feedback, change.feedback);
  assert.deepEqual(returned.characterReview, { version: 1, decision: 'return', feedback: change.feedback });
  assert.equal((await reviewCharacter(db, owner, id, change)).state, 'returned');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE owner=? AND request_id=?').bind(owner, id).first().n, 2);
  const late = { ...roleDraft.itinerary.stops[0], day: 2, startLocal: '23:50' };
  const second = await submitDraft(db, owner, id, 1, { ...draft, itinerary: { ...draft.itinerary, stops: [late] } });
  const pause = { ...second, decision: 'later', feedback: '我先看看假期' };
  const revised = await getRequest(db, owner, id);
  assert.equal(revised.state,'character_review');
  assert.equal(revised.reviewStage,'traveler_revision');
  await assert.rejects(review(db, owner, id, { ...second, decision: 'approve' }),/旅行者确认/);
  await assert.rejects(review(db, owner, id, { ...second, decision: 'return', feedback:'其他人想替换这版' }),/旅行者确认/);
  assert.equal(revised.previousCharacterFeedback, change.feedback);
  await assert.rejects(reviewCharacter(db, owner, id, change), /刷新/);
  assert.equal((await reviewCharacter(db, owner, id, pause)).state, 'character_later');
  assert.equal((await reviewCharacter(db, owner, id, pause)).approvedDraft, null);
  const deferAgain = { ...pause, previousFeedback: pause.feedback, feedback: '我还在等答复' };
  assert.equal((await reviewCharacter(db, owner, id, deferAgain)).characterReview.feedback, deferAgain.feedback);
  assert.equal((await reviewCharacter(db, owner, id, deferAgain)).characterReview.feedback, deferAgain.feedback);
  const yes = { ...second, decision: 'approve', feedback: '这三天有空，就这么走。', previousFeedback: deferAgain.feedback };
  await assert.rejects(reviewCharacter(db, owner, id, { ...yes, decision: ['approve'] }), /参数/);
  for (const dates of [{}, { startDate: '2027-02-29', endDate: '2027-03-05' }, { startDate: '2028-02-28', endDate: '2028-02-29' }]) {
    await assert.rejects(reviewCharacter(db, owner, id, { ...yes, ...dates }), /日期/);
  }
  const confirmation = { ...yes, startDate: '2028-02-28', endDate: '2028-03-01' };
  await assert.rejects(reviewCharacter(db, owner, id, { ...confirmation, previousFeedback: pause.feedback }), /刷新/);
  const result = await reviewCharacter(db, owner, id, confirmation);
  assert.equal(result.state, 'approved');
  assert.deepEqual(result.approvedDraft.travelDates, { startDate: confirmation.startDate, endDate: confirmation.endDate, timeZone: 'Asia/Shanghai' });
  assert.equal(await digest(JSON.stringify(result.approvedDraft.content)), second.digest);
  assert.deepEqual(await reviewCharacter(db, owner, id, confirmation), result);
  await assert.rejects(reviewCharacter(db, owner, id, { ...confirmation, endDate: '2028-03-02' }), /刷新/);
});

test('declining closes the invitation and two reviewers racing cannot both commit different answers', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '散步', '', null, true);
  const first = await submitDraft(db, owner, id, 0, roleDraft);
  await review(db, owner, id, { ...first, decision: 'approve' });
  const no = { ...first, decision: 'decline', feedback: '这次先留在家里' };
  const results = await Promise.allSettled([
    reviewCharacter(db, owner, id, no),
    reviewCharacter(db, owner, id, { ...no, feedback: '同一版的另一条答复' }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const row = await getRequest(db, owner, id);
  assert.equal(row.state, 'declined');
  assert.equal(row.approvedDraft, null);
  assert.equal((await reviewCharacter(db, owner, id, { ...no, feedback: row.characterReview.feedback })).state, 'declined');
  assert.equal((await review(db, owner, id, { ...first, decision: 'approve' })).state, 'declined');
  await assert.rejects(submitDraft(db, owner, id, 1, roleDraft), /版本/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE owner=? AND request_id=?').bind(owner, id).first().n, 1);
});
test('only explicitly labelled route lines can supply missing fields on dual-review submissions', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '散步看戏', '', null, true);
  const single = stop => ({...draft,itinerary:{...draft.itinerary,stops:[stop]}});
  const labeled = oldToolDraft.itinerary.stops[1];
  for (const changes of [
    { effort:'active' }, { flexibleMinutes:1 }, { availableOn:['2027-01-03'] },
    { route:theaterRoute + '\n行程节奏：大概挺轻松的' }, { route:labeled.route + '\n还有一家便利店' },
    { route:labeled.route + '\n行程节奏：适中 / 自由 0 分钟' },
    { route:labeled.route.replace('自由 0','自由 51') },
    { route:labeled.route.replace('2027-01-01','2027-02-29') }, {cost:''},
  ]) await assert.rejects(submitDraft(db, owner, id, 0, single({...labeled,...changes})));
  await assert.rejects(submitDraft(db, owner, id, 0, single({...garden,
    route:'出站后轻松散步十分钟，到剧场看免费开放的 1 月 1 日演出。'})), /活动强度/);
  const saved = await submitDraft(db, owner, id, 0, oldToolDraft);
  const { content } = (await getRequest(db, owner, id)).draft;
  const [walk, show] = content.itinerary.stops;
  assert.equal(walk.route, garden.route);
  assert.equal(walk.effort, 'gentle');
  assert.equal(walk.flexibleMinutes, 30);
  assert.equal(walk.availableOn, undefined);
  assert.equal(show.route, theaterRoute);
  assert.equal(show.effort, 'moderate');
  assert.equal(show.flexibleMinutes, 0);
  assert.deepEqual(show.availableOn, ['2027-01-01','2027-01-02']);
  assert.deepEqual(await submitDraft(db, owner, id, 0, content), saved);
  assert.deepEqual(await submitDraft(db, owner, id, 0, oldToolDraft), saved);
  // A legacy request can have the same literal text in an already signed edition, even after opting in.
  const oldId = 'old-literal-route';
  await createRequest(db, owner, oldId, '旧申请');
  const signed = await submitDraft(db, owner, oldId, 0, oldToolDraft);
  assert.notEqual(signed.digest, saved.digest);
  await enableCharacterReview(db, owner, oldId);
  assert.deepEqual(await submitDraft(db, owner, oldId, 0, oldToolDraft), signed);
  assert.deepEqual((await getRequest(db, owner, oldId)).draft.content.itinerary.stops, oldToolDraft.itinerary.stops);
});
test('an upgraded D1 database retains old approvals and only devices opting in change an unfinished request', async () => {
  const { DB: db, applySchema } = fixture();
  const signedId = 'legacy-final', pendingId = 'legacy-pending', outlineId = 'legacy-outline';
  for (const key of [signedId, pendingId, outlineId]) await createRequest(db, owner, key, '走走');
  const signed = await submitDraft(db, owner, signedId, 0, draft);
  await review(db, owner, signedId, { ...signed, decision: 'approve' });
  const pending = await submitDraft(db, owner, pendingId, 0, draft);
  const { itinerary: omitted, ...outline } = draft;
  const oldContent = JSON.stringify(outline);
  const oldHash = await digest(oldContent);
  db.prepare('INSERT INTO drafts VALUES(?,?,1,?,?)').bind(owner, outlineId, oldHash, oldContent).run();
  db.prepare("UPDATE requests SET version=1,state='draft' WHERE owner=? AND id=?").bind(owner, outlineId).run();
  // Restore the schema shape used by the previous release, then apply the real upgrade twice.
  db.prepare('DROP TABLE character_reviews').bind().run();
  db.prepare('DROP TABLE character_review_requests').bind().run();
  applySchema();
  applySchema();
  assert.equal((await getRequest(db, owner, signedId)).approvedDraft.digest, signed.digest);
  await assert.rejects(enableCharacterReview(db, owner, signedId), /已定稿/);
  await assert.rejects(enableCharacterReview(db, 'other-account', pendingId), /找不到/);
  await assert.rejects(enableCharacterReview(db, owner, outlineId), /请先退回旧稿/);
  await review(db, owner, outlineId, { version:1, digest:oldHash, decision:'return', feedback:'补充分站' });
  assert.equal((await enableCharacterReview(db, owner, outlineId)).state, 'returned');
  await assert.rejects(submitDraft(db, owner, outlineId, 1, draft), /活动强度/);
  assert.equal((await submitDraft(db, owner, outlineId, 1, roleDraft)).version, 2);
  const opted = await enableCharacterReview(db, owner, pendingId);
  assert.equal(opted.requireCharacterReview, true);
  assert.deepEqual(await enableCharacterReview(db, owner, pendingId), opted);
  assert.deepEqual(await submitDraft(db, owner, pendingId, 0, draft), pending);
  assert.equal((await review(db, owner, pendingId, { ...pending, decision:'approve' })).approvedDraft, null);
  const racingId = 'upgrade-race';
  await createRequest(db, owner, racingId, '园林散步');
  const version = await submitDraft(db, owner, racingId, 0, draft);
  const operations = await Promise.allSettled([
    enableCharacterReview(db, owner, racingId),
    review(db, owner, racingId, { ...version, decision:'approve' }),
  ]);
  assert.ok(operations.some(operation => operation.status === 'fulfilled'));
  const winner = await getRequest(db, owner, racingId);
  if (winner.requireCharacterReview) {
    assert.equal(winner.approvedDraft, null);
    assert.equal((await review(db, owner, racingId, { ...version, decision:'approve' })).state, 'character_review');
  } else {
    assert.equal(winner.approvedDraft.digest, version.digest);
    await assert.rejects(enableCharacterReview(db, owner, racingId), /已定稿/);
  }
});
test('events verify their callback and send only a scoped stable request ID; retries and unsubscribe', async () => {
  const env = fixture();
  const delivery = {
    mode: 'webhook',
    url: 'https://chatgpt.com/test-callback',
    secret: 'whsec_' + btoa('s'.repeat(32)),
  };
  const params = { name: 'trip.requested', arguments: {}, delivery };
  let ids = [],
    challengeCount = 0,
    deliveryStatus = 503;
  async function receiver(url, options) {
    assert.equal(url, delivery.url);
    assert.equal(options.redirect, 'manual');
    const event = JSON.parse(options.body);
    const headers = options.headers;
    const signedData = [headers['webhook-id'], headers['webhook-timestamp'], options.body].join('.');
    const mac = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('s'.repeat(32)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = Buffer.from(
      await crypto.subtle.sign('HMAC', mac, new TextEncoder().encode(signedData)),
    ).toString('base64');
    assert.equal(headers['webhook-signature'], 'v1,' + signature);
    if (event.type === 'verification') {
      challengeCount++;
      return Response.json({ challenge: event.challenge });
    }
    assert.deepEqual(event.data, { requestId: id });
    assert.equal(event.eventId, headers['webhook-id']);
    ids.push(event.eventId);
    return deliveryStatus === 307
      ? Response.redirect('https://example.org/another-receiver', 307)
      : new Response(null, { status: deliveryStatus });
  }
  await assert.rejects(
    subscription(
      env,
      owner,
      'events/subscribe',
      { ...params, delivery: { ...delivery, url: 'https://invalid.test/' } },
      'test-grant',
      receiver,
    ),
  );
  let redirected = 0;
  await assert.rejects(
    subscription(env, owner, 'events/subscribe', params, 'test-grant', async (url, options) => {
      redirected++;
      assert.equal(url, delivery.url);
      assert.equal(options.redirect, 'manual');
      return Response.redirect('https://example.org/another-receiver', 307);
    }),
    /challenge_failed/,
  );
  assert.equal(redirected, 1);
  assert.equal((await subscribedGrants(env, owner)).length, 0);
  const sub = await subscription(env, owner, 'events/subscribe', params, 'test-grant', receiver);
  assert.equal(
    (await subscription(env, owner, 'events/subscribe', params, 'test-grant', receiver)).id,
    sub.id,
  );
  assert.equal((await subscribedGrants(env, owner)).length, 1);
  assert.equal(challengeCount, 1);
  await createRequest(env.DB, owner, id, 'brief');
  await deliverPending(env, owner, receiver);
  env.DB.prepare('UPDATE deliveries SET lease_until=0 WHERE event=?').bind(ids[0]).run();
  deliveryStatus = 307;
  await deliverPending(env, owner, receiver);
  const redirectedDelivery = env.DB.prepare('SELECT status,received FROM deliveries WHERE event=?')
    .bind(ids[0])
    .first();
  assert.equal(redirectedDelivery.status, 307);
  assert.equal(redirectedDelivery.received, null);
  env.DB.prepare('UPDATE deliveries SET lease_until=0 WHERE event=?').bind(ids[0]).run();
  deliveryStatus = 202;
  await deliverPending(env, owner, receiver);
  await deliverPending(env, owner, receiver);
  assert.deepEqual(ids, [ids[0], ids[0], ids[0]]);
  env.grants.length = 0;
  assert.equal((await subscribedGrants(env, owner)).length, 0);
  await createRequest(env.DB, owner, 'second-test', 'brief');
  await deliverPending(env, owner, receiver);
  assert.equal(ids.length, 3);
  await subscription(env, owner, 'events/unsubscribe', params, 'test-grant', receiver);
  assert.equal(
    env.DB.prepare('SELECT COUNT(*) AS n FROM subscriptions WHERE owner=?').bind(owner).first().n,
    0,
  );
});

test('a trip wish can only open one new, unapproved brief per stop in its own signed journey', async () => {
  const env=fixture(),db=env.DB;
  vi.useFakeTimers({toFake:['Date']});
  onTestFinished(()=>vi.useRealTimers());
  vi.setSystemTime(new Date('2026-12-01T05:00:00Z'));
  await createRequest(db,owner,id,'原来的行程','只给原策划看的私密参考','reviewer',true);
  const v=await submitDraft(db,owner,id,0,roleDraft);
  await review(db,owner,id,{...v,decision:'approve'});
  await assert.rejects(issueWishPass(env,owner,id,v.digest),/还没有定稿/);
  await reviewCharacter(db,owner,id,{...v,decision:'approve',feedback:'这天出发',startDate:'2026-12-01',endDate:'2026-12-01'});
  await assert.rejects(issueWishPass(env,'different-owner',id,v.digest),/找不到/);
  await assert.rejects(issueWishPass(env,owner,id,'0'.repeat(64)),/还没有定稿/);
  const pass=await issueWishPass(env,owner,id,v.digest),input={planDigest:v.digest,stopIndex:0,wish:'我想看看附近修船的地方。',funding:{budget:40,currency:'CNY'}};
  // Concurrent delivery is possible when the APK catches up while the cloud is retrying.
  const [first,again]=await Promise.all([deliverWish(env,pass,input),deliverWish(env,pass,input)]);
  assert.deepEqual(first,again);
  const wish=await getRequest(db,owner,first.requestId);
  assert.equal(wish.state,'requested');
  assert.equal(wish.approvedDraft,null);
  assert.equal(wish.requireCharacterReview,true);
  assert.match(wish.brief,/附近修船/);
  assert.match(wish.brief,/可用上限 40 CNY/);
  assert.deepEqual(await deliverWish(env,pass,{...input,funding:{budget:18,currency:'CNY'}}),first);
  assert.equal((await getRequest(db,owner,first.requestId)).brief,wish.brief);
  assert.ok(!wish.brief.includes('只给原策划看的私密参考'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events WHERE owner=? AND request_id=?').bind(owner,first.requestId).first().n,1);
  assert.equal(db.prepare('SELECT reviewer_grant FROM request_options WHERE owner=? AND id=?').bind(owner,first.requestId).first().reviewer_grant,'reviewer');
  await assert.rejects(getRequest(db,'different-owner',first.requestId),/找不到/);
  await assert.rejects(deliverWish(env,pass,{...input,wish:'替换已经提出的愿望'}),/其他内容/);
  await assert.rejects(deliverWish(env,pass,{...input,planDigest:'f'.repeat(64)}),/失效/);
  await assert.rejects(deliverWish(env,pass,{...input,stopIndex:99}),/核对/);
  const [body,signature]=pass.split('.');
  await assert.rejects(deliverWish(env,body+'.'+(signature[0]==='A'?'B':'A')+signature.slice(1),input),/失效/);
  const toUrl = raw=>Buffer.from(raw).toString('base64url');
  const legacyBody=toUrl(JSON.stringify([owner,id,v.digest,Date.parse('2026-12-03T00:00:00Z')]));
  const legacyKey=await crypto.subtle.importKey('raw',Buffer.from(env.EVENT_ENCRYPTION_KEY,'base64'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const legacySig=toUrl(await crypto.subtle.sign('HMAC',legacyKey,new TextEncoder().encode('voyage-wish/v1/'+legacyBody)));
  const oldPass=legacyBody+'.'+legacySig;
  assert.deepEqual(await deliverWish(env,oldPass,input),first);
  await assert.rejects(reviewWish(env,oldPass,input),/更新这段旅程的策划授权/);
  vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  await assert.rejects(deliverWish(env,pass,input),/失效/);
  assert.equal((await getRequest(db,owner,id)).approvedDraft.digest,v.digest);
});

test('an owner can compare an expanded first draft, while an already reviewed edition stays signed',async () => {
  const {DB:db}=fixture();
  await createRequest(db,owner,id,'沿江散步','',null,true);
  const old=await submitDraft(db,owner,id,0,roleDraft);
  const expanded=await submitDraft(db,owner,id,old.version,{...roleDraft,outline:'沿江散步，午后可以早点回去'});
  assert.equal((await getRequest(db,owner,id)).state,'draft');
  await assert.rejects(review(db,owner,id,{...old,decision:'approve'}),/刷新/);
  assert.equal(db.prepare('SELECT digest FROM drafts WHERE owner=? AND id=? AND version=1').bind(owner,id).first().digest,old.digest);
  await review(db,owner,id,{...expanded,decision:'approve'});
  await assert.rejects(submitDraft(db,owner,id,expanded.version,roleDraft),/版本/);
});

test('a signed amendment can be reviewed after the original return, stays separate, and yields a grant for its own next revision',async () => {
  const env=fixture(), db=env.DB;
  vi.useFakeTimers({toFake:['Date']});
  onTestFinished(()=>vi.useRealTimers());
  vi.setSystemTime(new Date('2026-12-01T00:00Z'));
  const stops=[roleDraft.itinerary.stops[0],{...roleDraft.itinerary.stops[0],startLocal:'16:00',place:'码头'}];
  const itinerary={...roleDraft.itinerary,stops};
  await createRequest(db,owner,id,'逛完展览想去水边。','','paired-planner',true);
  const first=await submitDraft(db,owner,id,0,{...roleDraft,itinerary});
  await review(db,owner,id,{...first,decision:'approve'});
  await reviewCharacter(db,owner,id,{...first,decision:'approve',feedback:'出发',startDate:'2026-12-01',endDate:'2026-12-01'});
  const pass=await issueWishPass(env,owner,id,first.digest);
  const before={planDigest:first.digest,stopIndex:-1,wish:'出发前先商量换一天乘船'};
  await assert.rejects(deliverWish(env,pass,{...before,progress:[{stopIndex:-1,action:'visit'}]}),/不符/);
  const early=await deliverWish(env,pass,before);
  const earlyContext=await getRevisionContext(db,owner,await getRequest(db,owner,early.requestId));
  assert.equal(earlyContext.phase,'before_departure');
  assert.equal(earlyContext.wishFrom,undefined);
  assert.deepEqual(earlyContext.remainingOriginalSchedule.map(stop=>stop.stopIndex),[0,1]);
  assert.deepEqual(earlyContext.reportedActions,[]);
  const partial={...roleDraft,revisionBrief:'只改出发时间，后面的行程照旧。'};
  await assert.rejects(submitDraft(db,owner,early.requestId,0,partial),/遗漏.*码头/);
  assert.equal((await getRequest(db,owner,early.requestId)).state,'requested');
  await assert.rejects(submitDraft(db,owner,early.requestId,0,{...partial,revisionStops:[{stopIndex:1,to:null}]}),/取消|原因|去向/);
  const scope={planDigest:first.digest,stopIndex:0};
  const event={...scope,wish:'想等风小一点再去。',progress:[{stopIndex:0,action:'stay',reply:'这句私话不应转交'}]};
  const {requestId}=await deliverWish(env,pass,event);
  assert.equal((await reviewWish(env,pass,scope)).response.state,'requested');
  const pending=await getRequest(db,owner,requestId);
  assert.equal(pending.reviewStage,'traveler_revision');
  const context=await getRevisionContext(db,owner,pending);
  assert.deepEqual(context.remainingOriginalSchedule.map(stop=>stop.place),['码头']);
  assert.equal(context.reportedActions[0].action,'stay');
  assert.ok(!JSON.stringify(context).includes('这句私话'));
  await assert.rejects(submitDraft(db,owner,requestId,0,roleDraft),/revisionBrief/);
  const adapted={...roleDraft,revisionBrief:'这次渡船停航，可以改天走，也可以略过码头。'};
  const amendment=await submitDraft(db,owner,requestId,0,adapted);
  assert.equal((await reviewWish(env,pass,scope)).response.state,'character_review');
  await assert.rejects(recordChatReview(db,owner,'paired-planner',{requestId,...amendment,decision:'approve',ownerReply:'通过'}),/旅行者确认/);
  await assert.rejects(reviewWish(env,pass,{...scope,stopIndex:1,decision:amendment}),/找不到/);
  const siblingScope={...scope,stopIndex:1};
  const sibling=await deliverWish(env,pass,{...siblingScope,wish:'还想看一次夜航'});
  const siblingVersion=await submitDraft(db,owner,sibling.requestId,0,adapted);
  const back=await reviewWish(env,pass,{...scope,decision:{...amendment,decision:'return',feedback:'希望能早点回来'}});
  assert.equal(back.response.state,'returned');
  const resubmitted=await submitDraft(db,owner,requestId,amendment.version,{...adapted,revisionBrief:'去程改为上午，午后坐船回来。'});
  vi.setSystemTime(new Date('2026-12-05T00:00Z'));
  await assert.rejects(deliverWish(env,pass,{...scope,wish:'原旅途已经结束'}),/失效/);
  const decision={...resubmitted,decision:'approve',feedback:'现在天气合适了。',startDate:'2026-12-10',endDate:'2026-12-10'};
  await assert.rejects(reviewCharacter(db,owner,requestId,{...decision,startDate:'2026-12-01'}),/已过/);
  const approved=(await reviewWish(env,pass,{...scope,decision})).response;
  assert.equal((await reviewWish(env,pass,siblingScope)).response.state,'character_review');
  await assert.rejects(reviewWish(env,pass,{...siblingScope,decision:{...decision,...siblingVersion}}),/刷新/);
  assert.equal(approved.draft.digest,resubmitted.digest);
  assert.equal(approved.draft.travelDates.startDate,decision.startDate);
  assert.ok(approved.nextPass);
  assert.deepEqual((await reviewWish(env,pass,{...scope,decision})).response,approved);
  vi.setSystemTime(new Date('2026-12-10T09:00Z'));
  const missed={...resubmitted,kind:'missed_connection'};
  const backToPlanner=(await reviewWish(env,pass,{...scope,unavailable:missed})).response;
  assert.equal(backToPlanner.state,'returned');
  assert.equal(backToPlanner.characterReview.feedback,decision.feedback);
  assert.match((await getRequest(db,owner,requestId)).feedback,/第一班接驳/);
  assert.equal((await reviewWish(env,pass,{...scope,unavailable:missed})).response.state,'returned');
  await assert.rejects(reviewWish(env,pass,{...scope,applied:resubmitted}),/交接结果/);
  await assert.rejects(deliverWish(env,approved.nextPass,{planDigest:resubmitted.digest,stopIndex:0,wish:'误用错过的路线'}),/改变/);
  const next=await submitDraft(db,owner,requestId,resubmitted.version,{...adapted,revisionBrief:'换乘明早的第一班船。'});
  assert.equal((await reviewWish(env,pass,{...scope,unavailable:missed})).response.version,next.version);
  const signed=(await reviewWish(env,pass,{...scope,decision:{...decision,...next,startDate:'2026-12-11',endDate:'2026-12-11'}})).response;
  assert.equal((await reviewWish(env,pass,{...scope,applied:next})).response.state,'approved');
  assert.equal((await reviewWish(env,pass,{...scope,applied:next})).response.state,'approved');
  assert.equal((await reviewWish(env,pass,siblingScope)).response.state,'superseded');
  await assert.rejects(reviewWish(env,pass,{...siblingScope,decision:{...decision,...siblingVersion}}),/接替/);
  await assert.rejects(reviewWish(env,pass,{...scope,unavailable:{...next,kind:'insufficient_budget'}}),/交接结果/);
  const following=await deliverWish(env,signed.nextPass,{planDigest:next.digest,stopIndex:0,wish:'明早再来'});
  assert.equal((await getRequest(db,owner,following.requestId)).amendmentOrigin.parentId,requestId);
  assert.equal((await getRequest(db,owner,id)).approvedDraft.digest,first.digest);
  assert.equal((await getRequest(db,owner,requestId)).approvedDraft.digest,next.digest);
});

test('real OAuth PKCE keeps legacy approvals on the device and permits chat review only for device-authorized requests', async () => {
  const { OAUTH_PROVIDER: unused, ...env } = fixture();
  const kv = new Map();
  env.OAUTH_KV = {
    get: async (key, options) => {
      const value = kv.get(key) ?? null;
      return value && (options?.type === 'json' || options === 'json') ? JSON.parse(value) : value;
    },
    put: async (key, value) => {
      kv.set(key, value);
    },
    delete: async (key) => {
      kv.delete(key);
    },
    list: async ({ prefix = '' }) => ({
      keys: [...kv.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
  const origin = 'https://voyage.example.org';
  const clientRedirect = 'https://client.example.org/approved';
  const deviceCode = 'd'.repeat(43),
    dotCode = 'p'.repeat(43);
  env.DB.prepare('INSERT INTO accounts VALUES(?,?,?)')
    .bind(owner, await digest(deviceCode), await digest(dotCode))
    .run();
  async function call(path, init = {}) {
    const pending = [];
    const request = new Request(new URL(path, origin), init);
    const response = await voyageWorker.fetch(request, env, {
      waitUntil: (promise) => pending.push(promise),
    });
    await Promise.all(pending);
    return response;
  }
  const health=await call('/health');
  assert.equal(health.status,200);
  assert.deepEqual(await health.json(),{service:'sully-voyage',protocol:1,travelWishes:true,travelerRevisions:true,plannerFormat:'voyage-branches-v1'});
  const json = (value) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  const form = (fields) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  assert.equal((await call('/mcp', json({}))).status, 401);
  const registration = await call(
    '/oauth/register',
    json({
      client_name: 'Local test planner',
      redirect_uris: [clientRedirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'travel:plan offline_access',
    }),
  );
  assert.equal(registration.status, 201);
  const clientId = (await registration.json()).client_id;
  const verifier = 'v'.repeat(60);
  const challenge = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  ).toString('base64url');
  const authorization = await call(
    '/authorize?' +
      new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: clientRedirect,
        scope: 'travel:plan offline_access',
        state: 'local-test',
        resource: origin + '/mcp',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
  );
  assert.equal(authorization.status, 200);
  const handle = (await authorization.text()).match(/name="handle" value="([^"]+)"/)?.[1];
  assert.ok(handle);
  const consent = form({ handle, code: dotCode, decision: 'allow' });
  consent.headers.Origin = origin;
  consent.headers.Cookie = authorization.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
  const callback = await call('/authorize', consent);
  assert.equal(callback.status, 302);
  const returned = new URL(callback.headers.get('Location'));
  assert.equal(returned.origin, new URL(clientRedirect).origin);
  assert.equal(returned.searchParams.get('state'), 'local-test');
  const tokenResponse = await call(
    '/oauth/token',
    form({
      grant_type: 'authorization_code',
      client_id: clientId,
      code: returned.searchParams.get('code'),
      redirect_uri: clientRedirect,
      code_verifier: verifier,
      resource: origin + '/mcp',
    }),
  );
  assert.equal(tokenResponse.status, 200);
  const { access_token: token, refresh_token: refresh } = await tokenResponse.json();
  assert.ok(token && refresh);
  async function api(path, auth, body) {
    const init = body ? json(body) : { headers: {} };
    init.headers.Authorization = 'Bearer ' + auth;
    return call(path, init);
  }
  const route = '/device/requests/' + id;
  assert.equal((await api(route, dotCode, { brief: '测试' })).status, 401);
  assert.equal((await api(route, deviceCode, { brief: '测试' })).status, 200);
  const rpc = async (method, params) =>
    (await api('/mcp', token, { jsonrpc: '2.0', id: 1, method, params })).json();
  assert.ok((await rpc('tools/list', {})).result.tools.some((tool) => tool.name === 'submit_draft'));
  const delivery = {
    mode: 'webhook',
    url: 'https://chatgpt.com/local-contract-only',
    secret: 'whsec_' + btoa('s'.repeat(32)),
  };
  const delivered = [];
  let verificationTimeout = true;
  vi.stubGlobal('fetch', async (url, init) => {
    assert.equal(url, delivery.url);
    const event = JSON.parse(init.body);
    if (event.type === 'verification') {
      if (verificationTimeout) throw new DOMException('timed out', 'TimeoutError');
      return Response.json({ challenge: event.challenge });
    }
    delivered.push(event.data);
    return new Response(null, { status: 202 });
  });
  onTestFinished(() => vi.unstubAllGlobals());
  const subscribe = { name: 'trip.requested', arguments: {}, delivery };
  const timedOut = await rpc('events/subscribe', subscribe);
  assert.deepEqual(timedOut.error, {
    code: -32015, message: 'CallbackEndpointError', data: { reason: 'timeout' },
  });
  assert.equal((await (await api('/device/status', deviceCode)).json()).subscriptions, 0);
  verificationTimeout = false;
  assert.ok((await rpc('events/subscribe', subscribe)).result.id);
  assert.deepEqual(delivered, [{ requestId: id }]);
  assert.equal((await (await api('/device/status', deviceCode)).json()).subscriptions, 1);
  const submitted = await rpc('tools/call', {
    name: 'submit_draft',
    arguments: { requestId: id, baseVersion: 0, draft },
  });
  const version = JSON.parse(submitted.result.content[0].text);
  assert.equal(version.version, 1);
  assert.equal((await api(route + '/review', token, { ...version, decision: 'approve' })).status, 401);
  assert.equal((await (await api(route, deviceCode)).json()).approvedDraft, null);
  const result = await api(route + '/review', deviceCode, { ...version, decision: 'approve' });
  assert.equal((await result.json()).approvedDraft.digest, version.digest);
  const nextId = 'chat-review-flow';
  const reference = '【角色主提示词】\n' + '持'.repeat(5988) + '🎒\n【世界书 · 自选】\n  原文  ';
  const newPath = '/device/requests/' + nextId;
  const deviceRow = await (await api(newPath, deviceCode, { brief: '半日', referenceText: reference, reviewMode: 'chat' })).json();
  assert.equal(deviceRow.reviewMode, 'chat');
  const callTool = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  const readResult = async (name, args) => JSON.parse((await callTool(name, args)).content[0].text);
  const row = await readResult('get_trip_request', { requestId: nextId });
  const rest = await readResult('get_trip_reference', { requestId: nextId, offset: row.reference.nextOffset });
  assert.equal(row.reference.text + rest.text, reference);
  const receipt = await readResult('submit_draft', { requestId: nextId, baseVersion: 0, draft });
  const picture = { imageUrl:'https://media.example.org/pool.jpg', sourceUrl:'https://example.org/works/pool',
    caption:'回廊旁的水池', credit:'测试摄影者', license:'CC BY 4.0', licenseUrl:'https://creativecommons.org/licenses/by/4.0/' };
  const illustrated = await readResult('supplement_stop_photos', { requestId: nextId, baseVersion:receipt.version, baseDigest:receipt.digest,
    stops:[{stopNumber:1, visuals:{photos:[picture]}}] });
  const deviceView = await (await api(newPath, deviceCode)).json();
  assert.deepEqual(deviceView.draft.content.itinerary.stops[0].visuals.photos, [picture]);
  assert.equal(deviceView.approvedDraft, null);
  const chat = { requestId: nextId, ...illustrated, decision: 'approve' };
  assert.equal((await callTool('record_chat_review', { ...chat, ownerReply: '看起来不错' })).isError, true);
  assert.equal((await (await api(newPath, deviceCode)).json()).state, 'draft');
  const decision = await readResult('record_chat_review', { ...chat, ownerReply: '通过' });
  assert.equal(decision.state, 'approved');
  assert.equal((await (await api(newPath, deviceCode)).json()).approvedDraft.digest, illustrated.digest);
  assert.equal((await (await api('/device/status', deviceCode)).json()).requireCharacterReview, true);
  const dualId = 'character-review-flow';
  const dualPath = '/device/requests/' + dualId;
  const created = await (await api(dualPath, deviceCode, { brief: '赏园', reviewMode: 'chat', requireCharacterReview: true })).json();
  assert.equal(created.requireCharacterReview, true);
  assert.equal((await api(dualPath + '/require-character-review', token, {})).status, 401);
  assert.equal((await api(newPath + '/require-character-review', deviceCode, {})).status, 409);
  const instructions = await readResult('get_trip_request', { requestId:dualId });
  assert.deepEqual(instructions.legacyRouteGuide.example,legacyRouteGuide.example);
  assert.match(instructions.submissionNotes, /行程节奏：轻松 \/ 自由 30 分钟/);
  assert.match(instructions.submissionNotes, /限定到访日/);
  const dual = await readResult('submit_draft', { requestId: dualId, baseVersion: 0, draft: oldToolDraft });
  const shown = await callTool('show_draft_review',{requestId:dualId,version:dual.version,digest:dual.digest});
  const card = shown.structuredContent;
  assert.equal(card.version,dual.version);
  assert.equal(card.digest,dual.digest);
  const {result:resource} = await rpc('resources/read',{uri:cardUri});
  assert.equal(resource.contents[0].mimeType,cardMime);
  assert.match(resource.contents[0].text,/提修改意见/);
  const ownerVote = await readResult('record_chat_review', { requestId: card.requestId, ...dual, decision: 'approve', ownerReply: '通过' });
  assert.equal(ownerVote.state, 'character_review');
  assert.equal(ownerVote.reviewStatus, '已通过，待旅行者审阅');
  const actorPath = dualPath + '/character-review';
  const actorVote = { ...dual, decision: 'approve', feedback: '元旦去走走。', startDate: '2027-01-01', endDate: '2027-01-01' };
  assert.equal((await api(actorPath, token, actorVote)).status, 401);
  assert.equal((await (await api(dualPath + '/review', deviceCode, { ...dual, decision: 'approve' })).json()).approvedDraft, null);
  assert.equal((await (await api(actorPath, deviceCode, actorVote)).json()).approvedDraft.travelDates.startDate, actorVote.startDate);
});

test('pins the owner, grant, reply and shown version across revisions and concurrent trips', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '散步', '  主设原文\n');
  const v1 = await submitDraft(db, owner, id, 0, draft);
  const decision = { requestId: id, ...v1, ownerReply: '通过', decision: 'approve' };
  const apply = (args = decision, account = owner, grant = 'chosen') => recordChatReview(db, account, grant, args);
  await assert.rejects(apply(), /授权/);
  await enableChatReview(db, owner, id, 'chosen');
  await assert.rejects(apply(decision, 'another'), /授权/);
  await assert.rejects(apply(decision, owner, 'other-grant'), /授权/);
  for (const ownerReply of ['不错', '不通过', '如果通过呢？', '通过第2版']) await assert.rejects(apply({ ...decision, ownerReply }), /明确回复/);
  const feedback = { ...decision, decision: 'return', ownerReply: '把博物馆放到上午' };
  assert.equal((await apply(feedback)).feedback, feedback.ownerReply);
  assert.equal((await apply(feedback)).state, 'returned');
  const v2 = await submitDraft(db, owner, id, 1, { ...draft, outline: '上午参观博物馆' });
  await assert.rejects(apply(), /刷新/);
  await createRequest(db, owner, 'second-trip', '另一份', '', 'chosen');
  await submitDraft(db, owner, 'second-trip', 0, { ...draft, destination: '另一座园林' });
  const pending = { ...decision, ...v2 };
  await assert.rejects(apply(pending), /多份/);
  await assert.rejects(apply({ ...pending, ownerReply: '分站版通过' }), /多份/);
  await assert.rejects(apply({ ...pending, ownerReply: '通过另一座园林' }), /明确回复/);
  assert.equal((await apply({ ...pending, ownerReply: '测试园林，通过' })).approvedDraft.version, 2);
  assert.equal((await apply({ ...pending, ownerReply: '测试园林，通过' })).approvedDraft.version, 2);
  await assert.rejects(createRequest(db, owner, id, '散步', '换了资料'), /其他内容/);
  assert.equal((await getRequest(db, owner, id)).referenceText, '  主设原文\n');
});
test.each(['通过','嗯','OK','第6版 海岛 通过'])('binds an owner reply “%s” to the displayed edition among multiple trips', async ownerReply => {
  const {DB:db}=fixture();
  const grant='my-reviewer';
  const simple={...draft,itinerary:{...draft.itinerary,stops:draft.itinerary.stops.map(stop=>({...stop,effort:'gentle',flexibleMinutes:5}))}};
  await createRequest(db,owner,id,'去海岛','',grant,true);
  let edition, oldCard;
  for (let n=1; n<=6; n++) {
    edition=await submitDraft(db,owner,id,n-1,{...simple,destination:'海岛',outline:'看港口 '+n});
    if (n===5) oldCard=await reviewCard(db,owner,grant,await getRequest(db,owner,id));
    if (n<6) await review(db,owner,id,{...edition,decision:'return',feedback:'调整一下'});
  }
  const other='lakeside-trip';
  await createRequest(db,owner,other,'去湖边','',grant,true);
  await submitDraft(db,owner,other,0,{...simple,destination:'湖畔'});
  const card=await reviewCard(db,owner,grant,await getRequest(db,owner,id));
  assert.deepEqual(await reviewCard(db,owner,grant,await getRequest(db,owner,id)),card);
  const vote=(requestId,reply,version=card.version,digest=card.digest)=>
    recordChatReview(db,owner,grant,{requestId,version,digest,ownerReply:reply,decision:'approve'});
  await assert.rejects(vote(id,'通过'),/海岛（第 6 版）.*湖畔（第 1 版）/);
  await assert.rejects(vote(card.requestId,'好哦'),/明确回复/);
  await assert.rejects(vote(id,'嗯'),/明确回复/);
  await assert.rejects(vote(oldCard.requestId,'嗯',oldCard.version,oldCard.digest),/第 5 版.*第 6 版.*看港口 6/);
  await assert.rejects(vote(oldCard.requestId,'通过'),/绑定了另一版/);
  await assert.rejects(recordChatReview(db,owner,'another-grant',{...card,ownerReply:'嗯',decision:'approve'}),/授权/);
  const ref=ownerReply.includes('海岛') ? id : card.requestId;
  assert.equal((await vote(ref,ownerReply)).state,'character_review');
  assert.equal((await vote(ref,ownerReply)).state,'character_review');
  assert.equal((await getRequest(db,owner,other)).state,'draft');
  assert.equal((await getRequest(db,owner,id)).approvedDraft,null);
  const receipt=await db.prepare('SELECT owner_reply FROM owner_review_cards WHERE owner=? AND id=? AND version=6').bind(owner,id).all();
  assert.deepEqual(receipt.results.map(row=>row.owner_reply),[ownerReply]);
});

test('long character reference pages round-trip intact, including supplementary characters', () => {
  const text = 'a'.repeat(5999) + '🎒后续';
  const first = referencePage(text);
  assert.equal(first.nextOffset, 5999);
  assert.equal(first.text + referencePage(text, first.nextOffset).text, text);
  assert.throws(() => referencePage(text, 6000), /起点/);
});
test('requires both layers per stop on new submissions and preserves prior-format drafts', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '慢慢走');
  const { itinerary, ...old } = draft;
  await assert.rejects(submitDraft(db, owner, id, 0, old), /每站/);
  const stop = itinerary.stops[0];
  for (const change of [{ scene: '' }, { cost: '' }, { choices: ['走走'] }, { sourceNumbers: [2] }, { startLocal: '24:10' }]) {
    await assert.rejects(submitDraft(db, owner, id, 0, { ...draft, itinerary: { ...itinerary, stops: [{ ...stop, ...change }] } }));
  }
  const saved = JSON.stringify(old), hash = await digest(saved);
  db.prepare('INSERT INTO drafts(owner,id,version,digest,content) VALUES(?,?,1,?,?)').bind(owner, id, hash, saved).run();
  db.prepare("UPDATE requests SET version=1,state='draft' WHERE owner=? AND id=?").bind(owner,id).run();
  assert.deepEqual(await submitDraft(db, owner, id, 0, old), { version: 1, digest: hash });
  assert.deepEqual((await getRequest(db, owner, id)).draft.content, old);
  await enableChatReview(db, owner, id, 'chosen');
  const detailedId = 'another-lake-trip';
  await createRequest(db, owner, detailedId, '同一座园林的分站版', '', 'chosen');
  const detailedVersion = await submitDraft(db, owner, detailedId, 0, draft);
  const reply = { requestId: detailedId, ...detailedVersion, decision: 'approve', ownerReply: '分站版通过' };
  await assert.rejects(recordChatReview(db, owner, 'chosen', { ...reply, requestId:id, digest:hash }), /明确回复/);
  assert.equal((await recordChatReview(db, owner, 'chosen', reply)).state, 'approved');
  assert.equal((await getRequest(db, owner, id)).state, 'draft');
  await review(db, owner, id, { decision:'return', version:1, digest:hash, feedback:'补充具体资料' });
  const updated = await submitDraft(db, owner, id, 1, draft);
  assert.equal(updated.version, 2);
  assert.deepEqual((await getRequest(db, owner, id)).draft.content.itinerary, itinerary);
});

test('preserves old signed stops and adds attributed photos only to the reviewed base, once', async () => {
  const { DB: db } = fixture();
  await createRequest(db, owner, id, '旧分站稿');
  const old = structuredClone(draft);
  delete old.itinerary.stops[0].visuals;
  await assert.rejects(submitDraft(db, owner, id, 0, old), /参考照/);
  const content = JSON.stringify(old), baseDigest = await digest(content);
  db.prepare('INSERT INTO drafts(owner,id,version,digest,content) VALUES(?,?,1,?,?)').bind(owner,id,baseDigest,content).run();
  db.prepare("UPDATE requests SET version=1,state='draft' WHERE owner=? AND id=?").bind(owner,id).run();
  assert.deepEqual(await submitDraft(db, owner, id, 0, old), { version:1, digest:baseDigest });
  const photo = { imageUrl:'https://media.example.org/garden.jpg', sourceUrl:'https://example.org/work/garden',
    caption:'园林北门的回廊', credit:'摄影者', license:'CC BY 4.0', licenseUrl:'https://creativecommons.org/licenses/by/4.0/' };
  const stops = [{ stopNumber:1, visuals:{ photos:[photo] } }];
  const add = (items, account=owner, hash=baseDigest) => supplementPhotos(db, account, id, 1, hash, items);
  for (const change of [{ imageUrl:'data:image/jpeg;base64,AAAA' }, { imageUrl:photo.sourceUrl },
    { sourceUrl:'https://127.0.0.1/work' }, { licenseUrl:'javascript:alert(1)' }, { credit:'' }, { license:'' }])
    await assert.rejects(add([{ stopNumber:1, visuals:{ photos:[{ ...photo, ...change }] } }]));
  await assert.rejects(add([{ stopNumber:1, visuals:{ photos:[] } }]), /原因/);
  await assert.rejects(add(stops,'other'), /刷新/);
  await assert.rejects(add(stops,owner,'f'.repeat(64)), /刷新/);
  const [receipt, retry] = await Promise.all([add(stops), add(stops)]);
  assert.deepEqual(receipt, retry);
  const pending = await getRequest(db, owner, id);
  assert.equal(receipt.version, 2);
  assert.equal(pending.state, 'draft');
  assert.equal(pending.approvedDraft, null);
  assert.deepEqual(pending.draft.content, { ...old, itinerary:{ ...old.itinerary, stops:[{ ...old.itinerary.stops[0], visuals:stops[0].visuals }] } });
  await assert.rejects(review(db,owner,id,{ version:1, digest:baseDigest, decision:'approve' }), /刷新/);
  await review(db,owner,id,{ ...receipt, decision:'approve' });
  await assert.rejects(supplementPhotos(db,owner,id,2,receipt.digest,stops), /已有照片/);
  await assert.rejects(add([{ stopNumber:1, visuals:{photos:[], unavailableReason:'没有授权'} }]), /版本/);
  assert.equal((await getRequest(db, owner, id)).approvedDraft.digest, receipt.digest);
});
