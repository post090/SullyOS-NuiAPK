import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { resolveDialogueApi } from '../characterApi';
import { ContextBuilder } from '../context';
import { getLocalDateKey } from '../localDate';
import { normalizeLlmBaseUrl } from '../llmEndpoint';
import { injectMemoryPalace } from '../memoryPalace/pipeline';
import { extractContent, extractJson, safeFetchJson } from '../safeApi';
import { getScheduleDateKey } from '../scheduleTime';
import { nowInTimeZone } from '../timezone';
import { resolveCharacterUser } from '../userPersona';
import { SESSION_SPACE_ID } from '../userSpaces';
import { clearCharacterReview, listInvitations, rememberCharacterReview } from './invitations';
import { companionBrief, type TravelInvitation, type TripDraft } from './letter';
import { plannerHash, plannerRequestId, readCharacterDecision, readPlan, submitCharacterReview, type PlannerConnection, type PlannerRequest } from './planner';
import { itineraryCalendarDays } from './reviewDates';
import { travelEffortLabels } from './itinerary';
import { saveVoyageReviewEvent } from './reviewHistory';
import { DB } from '../db';
import { checkAmendmentFunding, planSelfFunding, walletCurrency } from './finance';
import { amendmentParent } from './changeover';

export interface VoyageReviewer { actor: CharacterProfile; user: UserProfile; config: APIConfig }

export async function reconcileCharacterReceipt(c: PlannerConnection, row: PlannerRequest, letter: TravelInvitation) {
    const receipt = letter.pendingCharacterReview;
    if (!receipt || !row.draft || receipt.requestId !== row.id || receipt.serviceHash !== await plannerHash(c.origin)) return;
    const superseded = row.draft.version > receipt.version;
    const sameVersion = row.draft.version === receipt.version && row.draft.digest === receipt.digest;
    const completed = row.state === 'approved' || row.state === 'returned' || row.state === 'declined';
    const savedLater = row.state === 'character_later' && receipt.decision === 'later' && row.characterReview?.feedback === receipt.feedback;
    if (sameVersion && (completed || savedLater) && row.characterReview?.decision === receipt.decision && row.characterReview.feedback === receipt.feedback)
        await saveVoyageReviewEvent(letter,row.draft,receipt.decision,receipt.feedback,receipt);
    if (superseded || sameVersion && (completed || savedLater)) await clearCharacterReview(letter.id,letter.charId,receipt);
}

export function itineraryForCharacter(letter: TravelInvitation, draft: TripDraft, actor: CharacterProfile, now = new Date()) {
    const itinerary = draft.content.itinerary;
    if (!itinerary) throw new Error('请策划先补充分站行程和目的地时区。');
    const todayAtDestination = getLocalDateKey(nowInTimeZone(itinerary.timeZone, now));
    // Only project fields that the traveler may know before departure. Even the free-text outline may contain spoilers.
    const stops = itinerary.stops.map(stop => [
        '第 ' + stop.day + ' 天', stop.reviewLabel ?? stop.place, '约 ' + stop.durationMinutes + ' 分钟',
        stop.effort ? '强度' + travelEffortLabels[stop.effort] : '强度未注明',
        stop.flexibleMinutes === undefined ? '自由时间未注明' : '其中可自由安排 ' + stop.flexibleMinutes + ' 分钟',
        stop.availableOn?.length && '须在这些当地日期之一到访：' + stop.availableOn.join('、'),
    ].filter(Boolean).join('　'));
    const prompt = [
        '你收到一份待你审阅的虚拟旅行提案。行程尚未发生。',
        '目的地：' + draft.content.destination, '行程版本：' + draft.version, draft.content.revisionBrief, ...stops,
        '行程至少占 ' + itineraryCalendarDays(itinerary) + ' 个当地日历日。',
        '你所在地今天是 ' + getScheduleDateKey(actor, now) + '；目的地 ' + itinerary.timeZone + ' 今天是 ' + todayAtDestination + '。',
        letter.proposal ? '自费申请，预算 ' + letter.proposal.budget + ' ' + letter.proposal.currency
            + '。全程费用估计：' + (itinerary.estimatedBudget ? itinerary.estimatedBudget.amount + ' ' + itinerary.estimatedBudget.currency : '尚未核实，应退回补充') : companionBrief(letter.companion),
        letter.note && (letter.proposal ? '你提交的旅行想法：' : '邀请人给你的原信：') + letter.note,
        letter.reply && '你之前的回信：' + letter.reply.text,
    ].filter(Boolean).join('\n');
    return { prompt, todayAtDestination };
}

async function askReviewer(letter: TravelInvitation, draft: TripDraft, reviewer: VoyageReviewer, row: PlannerRequest, signal: AbortSignal) {
    const { actor, user, config } = reviewer;
    const api = resolveDialogueApi(config, actor);
    if (!api.baseUrl || !api.model) throw new Error('请先配置角色或全局对话 API，再请角色看行程。');
    const char = { ...actor };
    const { prompt, todayAtDestination } = itineraryForCharacter(letter, draft, actor);
    let balanceNote = '';
    let budgetIssue = '';
    if (letter.proposal) {
        const wallet = await DB.getWalletProfile(char.id);
        const unit = walletCurrency(wallet);
        const cash = wallet?.accounts.find(account => account.type === 'cash')?.balance ?? 0;
        try {
            const {required} = planSelfFunding({...letter,approvedPlan:draft});
            if (letter.amendmentOrigin) checkAmendmentFunding({...letter,approvedPlan:draft},amendmentParent(letter,await listInvitations()),wallet,true);
            else if (!wallet || unit !== letter.proposal.currency || required > cash) budgetIssue = '可用旅费不足或钱包币种有变，请降低预算或推迟出发。';
        } catch (error) { budgetIssue = error instanceof Error ? error.message : '整体费用尚未核实。'; }
        const rent = (wallet?.properties ?? []).reduce((sum,p)=>sum + (p.mode === 'renting' ? p.rentMonthly ?? 0 : p.mode === 'mortgaged' ? p.loanMonthly ?? 0 : 0),0);
        const loans = (wallet?.loans ?? []).reduce((sum,loan)=>sum + (loan.monthly ?? 0),0);
        balanceNote = '仅供你自己权衡：零钱 ' + cash + ' ' + unit + '，每月收入 ' + (wallet?.monthlyIncome ?? 0)
            + '，每月房租、月供及贷款 ' + (rent+loans) + '。还要留出平时生活费。回复策划只说明是否负担得起或想怎样改，无须透露账目。'
            + (budgetIssue ? '预算核对：' + budgetIssue + '。请选择退回、稍后或婉拒。' : '');
    }
    const content = [
        prompt,
        balanceNote,
        row.previousCharacterFeedback && '你对之前版本提出过的修改：' + row.previousCharacterFeedback,
        row.characterReview && '你上一次看本版时说：' + row.characterReview.feedback,
    ].filter(Boolean).join('\n');
    await injectMemoryPalace(char, undefined, content, resolveCharacterUser(user,char).name);
    const messages = await ContextBuilder.buildCharacterRequest({ char, user, instructions:
        '你是收信的旅行者。首版由邀请人审阅过，后续修改由你和策划商定。以自己的意愿、作息和同行安排决定是否接受，没想好可以缓一缓，也可以婉拒。'
        + '只输出 JSON。decision 填 approve、return、later 或 decline。feedback 是以你的口吻写给旅行策划、也可以给邀请人看的短笺，1 至 1000 字；需要修改时写清想改的地方，只分享与旅程有关的意见。'
        + '同意时必须自己明确确定出发与结束两个日期，在 startDate 与 endDate 填目的地当地的 YYYY-MM-DD；用现在或将来的日期，覆盖全部行程。标明可到访日期的站点必须在旅程对应那天能参加，排不开可换日期或退回请策划调整。时间或请假还没定时选 later 或 return。'
        + '你还没出发，抵达时才会知道现场的人和事。'
    }, [{ role:'user', content }]);
    signal.throwIfAborted();
    const data = await safeFetchJson(normalizeLlmBaseUrl(api.baseUrl,api.apiType) + '/chat/completions', {
        method:'POST', signal, headers: { 'Content-Type':'application/json', Authorization:'Bearer ' + (api.apiKey || 'sk-none') },
        body:JSON.stringify({model:api.model, messages, stream:api.stream ?? false, max_tokens:api.maxTokens ?? 1200})
    }, 0, 0, {appId:'voyage', appName:'旅迹', purpose:'旅行行程审阅', charId:char.id, charName:char.name});
    await saveVoyageReviewEvent(letter,draft,'received',`已收到第 ${draft.version} 版行程。`,{roleText:content});
    signal.throwIfAborted();
    const decision = readCharacterDecision(extractJson(extractContent(data), {silent:true}), draft);
    if (decision.decision === 'approve' && budgetIssue) return {version:draft.version,digest:draft.digest,decision:'return' as const,feedback:'旅费核对：' + budgetIssue};
    if (decision.startDate && decision.startDate < todayAtDestination) throw new Error('角色选择的出发日期已过，请再请对方确认。');
    return decision;
}

export async function deliverCharacterReview(c: PlannerConnection, expected: PlannerRequest, letter: TravelInvitation, reviewer: VoyageReviewer, signal: AbortSignal, savedReplyOnly = false) {
    if (reviewer.actor.id !== letter.charId || expected.id !== await plannerRequestId(letter)) throw new Error('找不到这封邀请的收信人。');
    const serviceHash = await plannerHash(c.origin);
    const run = async () => {
        const [row, letters] = await Promise.all([readPlan(c, expected.id, signal), listInvitations()]);
        const saved = letters.find(entry => entry.charId === letter.charId && entry.id === letter.id);
        if (!row || !saved || saved.reply?.decision !== 'accept') throw new Error('找不到已接受的旅行邀请。');
        const draft = row.draft;
        if (!row.requireCharacterReview || !draft || !expected.draft || draft.digest !== expected.draft.digest || draft.version !== expected.draft.version
            || row.state !== expected.state || row.characterReview?.feedback !== expected.characterReview?.feedback)
            throw new Error('行程版本或角色回信已更新，请刷新查看。');
        if (row.state !== 'character_review' && row.state !== 'character_later') throw new Error('这份行程当前无需角色审稿。');

        let receipt = saved.pendingCharacterReview;
        if (receipt && (receipt.serviceHash !== serviceHash || receipt.requestId !== row.id || receipt.version !== draft.version || receipt.digest !== draft.digest)) receipt = undefined;
        // A lost POST response can leave the earlier "later" receipt in storage. This explicit second invitation asks anew.
        if (receipt && row.state === 'character_later' && receipt.decision === 'later' && row.characterReview?.feedback === receipt.feedback) {
            await clearCharacterReview(saved.id, saved.charId, receipt);
            receipt = undefined;
        }
        if (receipt && row.state === 'character_later' && receipt.previousFeedback !== row.characterReview?.feedback) {
            await clearCharacterReview(saved.id, saved.charId, receipt);
            throw new Error('角色上次的想法已更新，请刷新后再问。');
        }
        if (!receipt) {
            if (savedReplyOnly) return expected;
            const decision = await askReviewer(saved, draft, reviewer, row, signal);
            const previousFeedback = row.state === 'character_later' ? row.characterReview?.feedback : undefined;
            const persisted = await rememberCharacterReview(saved.id, saved.charId, {requestId:row.id, serviceHash, ...decision, ...(previousFeedback && {previousFeedback})});
            receipt = persisted.pendingCharacterReview;
            if (!receipt || receipt.serviceHash !== serviceHash || receipt.requestId !== row.id || receipt.digest !== draft.digest || receipt.version !== draft.version)
                throw new Error('角色回信尚未保存，请刷新重试。');
        }
        signal.throwIfAborted();
        const acknowledged = await submitCharacterReview(c, row.id, receipt, signal);
        await saveVoyageReviewEvent(saved,draft,receipt.decision,receipt.feedback,receipt);
        await clearCharacterReview(saved.id, saved.charId, receipt);
        return acknowledged;
    };
    return navigator.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-review/' + letter.id, {signal}, run) : run();
}
