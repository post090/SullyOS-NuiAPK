import { SESSION_SPACE_ID } from '../userSpaces';
import type { TravelInvitation, TripDraft } from './letter';
import { MAX_VOYAGE_REFERENCE_BYTES } from './referenceLimits.js';
import { MAX_VOYAGE_SOURCES, readItinerary } from './itinerary';
import { readTravelDates } from './reviewDates';

export interface PlannerConnection { origin: string; token: string }
export interface CharacterReviewBody {
    version: number;
    digest: string;
    decision: 'approve' | 'return' | 'later' | 'decline';
    feedback: string;
    startDate?: string;
    endDate?: string;
    previousFeedback?: string;
}
const reviewStates = { approve: 'approved', return: 'returned', later: 'character_later', decline: 'declined' } as const;
export interface PlannerRequest {
    id: string;
    brief: string;
    state: 'requested' | 'draft' | 'character_review' | 'character_later' | 'declined' | 'returned' | 'approved';
    feedback: string | null;
    draft: TripDraft | null;
    approvedDraft: TripDraft | null;
    referenceText: string;
    reviewMode: 'chat' | 'device';
    requireCharacterReview: boolean;
    characterReview: Omit<CharacterReviewBody, 'digest'> | null;
    previousCharacterFeedback?: string;
}
const sessionKey = 'voyage/planner/' + SESSION_SPACE_ID;
export const PLANNER_CONNECTION_CHANGED = 'sully-voyage-planner-connection';

export function makeConnection(address: string, password: string): PlannerConnection {
    let url: URL;
    try { url = new URL(address.trim()); } catch { throw new Error('请填写完整的 HTTPS 服务地址。'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !['/', '/mcp'].includes(url.pathname))
        throw new Error('请填写旅行服务的 HTTPS 根地址。');
    if (!/^[A-Za-z0-9_-]{36,96}$/.test(password.trim())) throw new Error('请填写设备配对码。');
    return { origin: url.origin, token: password.trim() };
}
export function rememberConnection(connection: PlannerConnection | null) {
    try {
        const previous = readConnection();
        if (connection) sessionStorage.setItem(sessionKey, JSON.stringify(connection));
        else sessionStorage.removeItem(sessionKey);
        if (previous?.origin !== connection?.origin || previous?.token !== connection?.token)
            window.dispatchEvent(new Event(PLANNER_CONNECTION_CHANGED));
    } catch { /* The current screen can still connect with session storage disabled. */ }
}
export function readConnection(): PlannerConnection | null {
    try {
        const saved = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
        return saved ? makeConnection(saved.origin, saved.token) : null;
    } catch { return null; }
}

// Copies imported as new characters get new request IDs. Neither local ID travels to the planner.
export async function plannerRequestId(letter: Pick<TravelInvitation, 'id' | 'charId' | 'amendmentOrigin'>) {
    if (letter.amendmentOrigin) {
        const source = letter.amendmentOrigin;
        const parent = await plannerHash(JSON.stringify([source.id,letter.charId]));
        return plannerHash(JSON.stringify([parent,'wish',source.stopIndex,source.digest]));
    }
    return plannerHash(JSON.stringify([letter.id, letter.charId]));
}
export async function plannerHash(text: string) {
    const data = new TextEncoder().encode(text);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
function parseDraft(value: unknown): TripDraft | null {
    if (value === null) return null;
    const error = () => new Error('服务返回的草稿格式无效。');
    if (!isRecord(value) || !isRecord(value.content) || typeof value.digest !== 'string' || !/^[\da-f]{64}$/.test(value.digest)
        || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 1) throw error();
    const { destination, outline, weather, alternatives, sources } = value.content;
    if (typeof destination !== 'string' || typeof outline !== 'string' || typeof weather !== 'string' || typeof alternatives !== 'string'
        || !Array.isArray(sources) || !sources.length || sources.length > MAX_VOYAGE_SOURCES) throw error();
    const links = sources.map((source: unknown) => {
        if (typeof source !== 'string') throw error();
        let url: URL;
        try { url = new URL(source); } catch { throw error(); }
        if (url.protocol !== 'https:' || url.username || url.password) throw error();
        return url.href;
    });
    const itinerary = value.content.itinerary === undefined ? undefined : readItinerary(value.content.itinerary, links.length);
    let travelDates;
    if (value.travelDates != null) {
        if (!itinerary || !isRecord(value.travelDates) || value.travelDates.timeZone !== itinerary.timeZone) throw error();
        travelDates = readTravelDates(value.travelDates.startDate, value.travelDates.endDate, itinerary);
    }
    return { version: value.version, digest: value.digest, ...(travelDates && {travelDates}), content: { destination, outline, weather, alternatives, sources: links, ...(itinerary && { itinerary }) } };
}
const isDecision = (v: unknown): v is CharacterReviewBody['decision'] => v === 'approve' || v === 'return' || v === 'later' || v === 'decline';
export function readCharacterDecision(value: unknown, draft: TripDraft): CharacterReviewBody {
    if (!isRecord(value) || !isDecision(value.decision) || typeof value.feedback !== 'string' || !value.feedback.trim() || value.feedback.trim().length > 1000)
        throw new Error('没有收到完整的角色审稿回信。');
    const base = {version:draft.version, digest:draft.digest, decision:value.decision, feedback:value.feedback.trim()};
    if (value.decision !== 'approve') return base;
    if (!draft.content.itinerary) throw new Error('请策划先补充分站行程和目的地时区。');
    const { startDate, endDate } = readTravelDates(value.startDate, value.endDate, draft.content.itinerary);
    return { ...base, startDate, endDate };
}
function parseRequest(value: unknown, id: string): PlannerRequest {
    if (!isRecord(value) || value.id !== id || typeof value.brief !== 'string'
        || value.state !== 'requested' && value.state !== 'draft' && value.state !== 'returned' && value.state !== 'approved'
        && value.state !== 'character_review' && value.state !== 'character_later' && value.state !== 'declined')
        throw new Error('旅行服务返回了不匹配的申请。');
    const draft = parseDraft(value.draft), approvedDraft = parseDraft(value.approvedDraft);
    if (value.state !== 'requested' && !draft ||
        value.state === 'approved' && (!approvedDraft || approvedDraft.digest !== draft?.digest || approvedDraft.version !== draft?.version))
        throw new Error('旅行服务返回的审批版本不一致。');
    if (approvedDraft && value.state !== 'approved') throw new Error('这份行程还未完成审批。');
    const reviewRequired = value.requireCharacterReview === true;
    let review: PlannerRequest['characterReview'] = null;
    if (isRecord(value.characterReview) && draft && value.characterReview.version === draft.version) {
        const {digest: _digest, ...decision} = readCharacterDecision(value.characterReview, draft);
        review = decision;
    }
    if (reviewRequired && value.state === 'approved' && approvedDraft) {
        if (review?.decision !== 'approve' || !approvedDraft.travelDates || review.startDate !== approvedDraft.travelDates.startDate
            || review.endDate !== approvedDraft.travelDates.endDate) throw new Error('旅行服务尚未返回角色确认的日期。');
        approvedDraft.characterFeedback = review.feedback;
    }
    if (['character_review','character_later','declined'].includes(value.state) && !reviewRequired) throw new Error('旅行服务的角色审核状态无效。');
    if (value.referenceText !== undefined && typeof value.referenceText !== 'string') throw new Error('角色资料格式无效。');
    return { id, brief: value.brief, state: value.state, feedback: typeof value.feedback === 'string' ? value.feedback : null, draft, approvedDraft,
        referenceText: typeof value.referenceText === 'string' ? value.referenceText : '', reviewMode: value.reviewMode === 'chat' ? 'chat' : 'device',
        requireCharacterReview:reviewRequired, characterReview:review,
        ...(typeof value.previousCharacterFeedback === 'string' && value.previousCharacterFeedback.length <= 1000 && {previousCharacterFeedback:value.previousCharacterFeedback}) };
}

async function deviceFetch(connection: PlannerConnection, path: string, signal: AbortSignal, body?: unknown, allowMissing = false): Promise<unknown> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal.aborted) cancel();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 20000);
    try {
        const response = await fetch(connection.origin + '/device/' + path, {
            method: body === undefined ? 'GET' : 'POST', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
            cache: 'no-store', signal: controller.signal,
            headers: { Authorization: 'Bearer ' + connection.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        if (allowMissing && response.status === 404) return null;
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) throw new Error('设备配对码无效，请重新连接。');
            if (response.status === 413) throw new Error('角色资料过长，请减少所选条目再提交。');
            if (response.status === 409) throw new Error('云端版本已改变，请刷新后再操作。');
            throw new Error('旅行服务暂时无法处理，请稍后刷新。');
        }
        return await response.json();
    } catch (error) {
        if (signal.aborted) throw error;
        if (controller.signal.aborted || error instanceof TypeError) throw new Error('旅行服务连接失败，请检查网络和服务地址后刷新。');
        throw error;
    } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
}
export async function readPlannerStatus(connection: PlannerConnection, signal: AbortSignal) {
    const result = await deviceFetch(connection, 'status', signal);
    if (!isRecord(result) || typeof result.subscriptions !== 'number' || !Number.isSafeInteger(result.subscriptions) || result.subscriptions < 0) throw new Error('该地址没有返回旅行服务状态。');
    return { subscriptions: result.subscriptions, chatReviewAvailable: result.chatReviewAvailable === true, characterReference: result.characterReference === true, requireCharacterReview: result.requireCharacterReview === true };
}

export async function requestWishPass(connection:PlannerConnection, letter:TravelInvitation) {
    if (!letter.approvedPlan || !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/i.test(connection.origin))
        throw new Error('途中寄出的策划心愿需要已配对的 workers.dev 旅行服务。');
    const data = await deviceFetch(connection,'requests/'+await plannerRequestId(letter)+'/wish-pass',
        AbortSignal.timeout(20000),{planDigest:letter.approvedPlan.digest});
    if (!isRecord(data) || typeof data.pass!=='string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(data.pass) || data.pass.length>1024)
        throw new Error('策划服务尚未支持途中收信，请先更新。');
    return {origin:connection.origin,pass:data.pass};
}

export async function postTravelWish(connection:PlannerConnection, parent:TravelInvitation, index:number, wish:string, funding?:TravelInvitation['proposal']) {
    const data = await deviceFetch(connection,'requests/'+await plannerRequestId(parent)+'/wish',
        AbortSignal.timeout(20000),{planDigest:parent.approvedPlan?.digest,stopIndex:index,wish,...(funding && {funding})});
    if (!isRecord(data) || typeof data.requestId!=='string') throw new Error('策划暂时没有确认收信。');
    return data.requestId;
}
export async function readPlan(c: PlannerConnection, id: string, signal: AbortSignal) {
    const result = await deviceFetch(c, 'requests/' + encodeURIComponent(id), signal, undefined, true);
    return result === null ? null : parseRequest(result, id);
}
export async function submitBrief(c: PlannerConnection, id: string, brief: string, signal: AbortSignal,
    referenceText = '', chatReview = false) {
    if (!brief.trim() || brief.length > 2000) throw new Error('请填写 1 至 2000 字的旅行想法。');
    if (new TextEncoder().encode(referenceText).length > MAX_VOYAGE_REFERENCE_BYTES) throw new Error('角色资料超过 256 KiB，请减少所选条目。');
    const body = { brief: brief.trim(), requireCharacterReview:true, ...(referenceText && { referenceText }), ...(chatReview && { reviewMode: 'chat' }) };
    const row = parseRequest(await deviceFetch(c, 'requests/' + encodeURIComponent(id), signal, body), id);
    if (!row.requireCharacterReview || row.referenceText !== referenceText || (chatReview && row.reviewMode !== 'chat')) {
        throw new Error('服务保存的资料或审核方式与本次提交不同，请刷新核对申请。');
    }
    return row;
}
export async function submitCharacterReview(c: PlannerConnection, id: string, decision: CharacterReviewBody, signal: AbortSignal) {
    const { version,digest,feedback,startDate,endDate } = decision;
    const body: CharacterReviewBody = { version,digest,decision:decision.decision,feedback,
        ...(decision.previousFeedback && {previousFeedback:decision.previousFeedback}), ...(decision.decision === 'approve' && {startDate,endDate}) };
    const row = parseRequest(await deviceFetch(c, 'requests/' + encodeURIComponent(id) + '/character-review', signal, body), id);
    if (row.state !== reviewStates[decision.decision] || row.draft?.version !== version || row.draft.digest !== digest ||
        row.characterReview?.decision !== decision.decision || row.characterReview.feedback !== feedback ||
        row.characterReview.startDate !== startDate || row.characterReview.endDate !== endDate)
        throw new Error('服务尚未确认这封角色回信，请刷新再试。');
    return row;
}
export async function allowChatReview(c: PlannerConnection, id: string, signal: AbortSignal) {
    return parseRequest(await deviceFetch(c, 'requests/' + encodeURIComponent(id) + '/chat-review', signal, {}), id);
}
export async function requireCharacterReview(c: PlannerConnection, id: string, signal: AbortSignal) {
    const row = parseRequest(await deviceFetch(c, 'requests/' + encodeURIComponent(id) + '/require-character-review', signal, {}), id);
    if (!row.requireCharacterReview) throw new Error('旅行服务尚未启用角色审核，请刷新后重试。');
    return row;
}
export async function reviewPlan(c: PlannerConnection, id: string, draft: TripDraft, decision: 'approve' | 'return', feedback: string, signal: AbortSignal) {
    if (decision === 'return' && (!feedback.trim() || feedback.length > 1000)) throw new Error('请填写修改意见，限 1000 字。');
    const body = { decision, version: draft.version, digest: draft.digest, ...(decision === 'return' ? { feedback: feedback.trim() } : {}) };
    return parseRequest(await deviceFetch(c, 'requests/' + encodeURIComponent(id) + '/review', signal, body), id);
}
