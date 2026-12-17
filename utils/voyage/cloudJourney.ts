import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { ActiveMsgClient } from '../activeMsgClient';
import { buildCharChatCredRow } from '../amsgLlmCredentials';
import { ContextBuilder } from '../context';
import { injectMemoryPalace } from '../memoryPalace/pipeline';
import { resolveCharacterUser } from '../userPersona';
import { SESSION_SPACE_ID } from '../userSpaces';
import { companionBrief, matchesTripDigest, type TravelInvitation } from './letter';
import { listInvitations, writeLetter } from './invitations';
import { parseVoyageExecutionJob, voyageRegistrationStops, voyageReturnAt, voyageRunNamespace, voyageTaskUuid, VOYAGE_STOP_KIND } from './execution';
import { plannerHash, readConnection, requestWishPass } from './planner';
import { beginSelfFundedJourney, finishCancelledJourney, planSelfFunding } from './finance';
import { applyVoyageResult } from './journal';
import { trackVoyageResult } from './analytics';
import { publicVoyageCompanions, syncVoyageParty } from './party';
import { assertAmendmentReady } from './changeover';

export function setJourneyConsent(letter: TravelInvitation, enabled: boolean) {
    return writeLetter(letter.id, letter.charId, current => {
        if (!current || current.journey) throw new Error('旅行登记状态已变，请重新查看。');
        return { letter: { ...current, journeyConsent: enabled } };
    });
}

export function setJourneyVision(letter: TravelInvitation, enabled: boolean) {
    return writeLetter(letter.id, letter.charId, current => {
        if (!current || current.journey) throw new Error('出发安排已经确定。');
        return {letter:{...current, journeyUseVision:enabled}};
    });
}

export async function prepareJourney(saved:TravelInvitation, actor:CharacterProfile, user:UserProfile, config:APIConfig, letters:TravelInvitation[]) {
    const draft=saved.approvedPlan!;
    const itinerary=draft.content.itinerary!;
    const dates=draft.travelDates!;
    const jobId=await plannerHash(JSON.stringify([SESSION_SPACE_ID, actor.id,saved.id,draft.digest]));
    const self = saved.proposal ? planSelfFunding(saved) : undefined;
    if (dates.timeZone !== itinerary.timeZone) throw new Error('行程时区与已确认日期不符。');
    if (letters.some(other => other.id !== saved.id && other.id !== saved.amendmentOrigin?.id && other.charId === actor.id && other.journey && !other.journey.detached
        && ['scheduled','traveling'].includes(other.journey.status) && other.approvedPlan?.travelDates
        && other.approvedPlan.travelDates.startDate <= dates.endDate && dates.startDate <= other.approvedPlan.travelDates.endDate))
        throw new Error('这段时间已经有一趟旅行了。');
    const credRow = buildCharChatCredRow(actor, actor.activeMsg2Config, config);
    if (!credRow) throw new Error('请先配置角色的对话 API。');
    if (!await ActiveMsgClient.supportsVoyageExecution({ branches: !!itinerary.branches?.length, characterRevisions: !!saved.sendTravelWishes }))
        throw new Error('请到设置的「主动消息 2.0」更新自己的 Worker 后重试。');
    const char = { ...actor };
    await injectMemoryPalace(char, undefined, draft.content.destination, resolveCharacterUser(user,char).name);
    const instructions = saved.proposal ? '这趟旅行由你自己提出、自费出发。你的旅行想法：' + saved.note : companionBrief(saved.companion);
    const messages = await ContextBuilder.buildCharacterRequest({ scene:'apps.voyage', char, user, instructions }, []);
    const identityContext = messages.map(message => message.content).filter((part): part is string => typeof part === 'string').join('\n');
    const deskConnection = saved.sendTravelWishes && readConnection();
    if (saved.sendTravelWishes && !deskConnection) throw new Error('请先连接旅行策划，或收起途中寄心愿的选项。');
    const changeDesk = deskConnection ? await requestWishPass(deskConnection,saved) : undefined;
    const job = parseVoyageExecutionJob({ v:1, jobId, charId:actor.id, letterId:saved.id, planDigest:draft.digest,
        ...dates, destination:draft.content.destination, identityContext, stops:self?.stops ?? itinerary.stops, branches:self?.branches ?? itinerary.branches, ...(self && { funding:self.funding }),
        ...(saved.journeyUseVision && {useVision:true}), ...(changeDesk && {changeDesk}),
        companions:publicVoyageCompanions(saved, letters).join('、') || undefined });
    if (!job) throw new Error('行程或角色资料超出云端支持范围。');
    if (!saved.journey && voyageReturnAt(job) <= Date.now()) throw new Error('这趟行程已过返程时间，请重新确认日期。');
    return {job,credRow,self};
}

export function registerJourney(letter: TravelInvitation, actor: CharacterProfile, user: UserProfile, config: APIConfig,
    prepared?:Awaited<ReturnType<typeof prepareJourney>>) {
    const run = async () => {
        const letters = await listInvitations();
        const saved = letters.find(row => row.id === letter.id && row.charId === actor.id);
        const draft = saved?.approvedPlan;
        const itinerary = draft?.content.itinerary;
        if (!saved || actor.id !== letter.charId || saved.reply?.decision !== 'accept' || !draft?.travelDates || !itinerary
            || (letter.journeyConsent && !saved.journeyConsent) || saved.journey?.cancellationRequested
            || draft.digest !== letter.approvedPlan?.digest || !(await matchesTripDigest(draft)))
            throw new Error('请先取得双方确认的完整行程与出发日期。');
        const jobId = await plannerHash(JSON.stringify([SESSION_SPACE_ID, actor.id, saved.id, draft.digest]));
        assertAmendmentReady(saved,letters);
        if (saved.journey) {
            if (saved.journey.detached || saved.journey.jobId !== jobId || saved.journey.status === 'cancelled') throw new Error('这趟旅行已停止或属于另一个空间。');
            if (!saved.journey.registrationPending) return saved;
        }
        const {job,credRow,self} = prepared ?? await prepareJourney(saved,actor,user,config,letters);
        if (job.jobId!==jobId || !!job.useVision!==!!saved.journeyUseVision || !!job.changeDesk!==!!saved.sendTravelWishes)
            throw new Error('出发安排已更新，请重新同步。');
        if (self) await beginSelfFundedJourney(saved,jobId);
        else await writeLetter(saved.id, actor.id, current => {
            if (!current || current.approvedPlan?.digest !== draft.digest || current.journey?.status === 'cancelled' || current.journey?.cancellationRequested
                || (saved.journeyConsent && !current.journeyConsent) || current.journeyUseVision !== saved.journeyUseVision || current.sendTravelWishes!==saved.sendTravelWishes)
                throw new Error('这封邀请已更新，请重新查看。');
            if (current.journey) return undefined;
            return {letter:{ ...current, journeyConsent:true, journey:{ jobId, status:'scheduled', registrationPending:true, registeredAt:Date.now(), experiences:[] } }};
        });
        const uuid = voyageTaskUuid(jobId, 0);
        const response = await ActiveMsgClient.scheduleBackgroundJob({ kind:VOYAGE_STOP_KIND, charId:actor.id, charName:actor.name,
            jobKey:'plan', jobId, jobInput:job, credRow, voyage:{namespace:voyageRunNamespace(actor.id, jobId),
                stops:voyageRegistrationStops(job)} });
        if (response.uuid !== uuid) throw new Error('还没收到这趟行程的出发回执。请更新主动消息服务后重试。');
        const confirmed = await writeLetter(saved.id, actor.id, current => {
            if (!current?.journey || current.journey.jobId !== jobId || current.journey.status === 'cancelled') return undefined;
            const prior=current.amendmentTransfer;
            const recordTransfer=current.amendmentOrigin && current.planningServiceHash && !current.journeyReviewsAmendment
                && !(prior?.kind==='applied' && prior.digest===draft.digest && prior.version===draft.version);
            return {letter:{...current, journey:{...current.journey, registrationPending:false},
                ...(recordTransfer && {amendmentTransfer:{version:draft.version,digest:draft.digest,kind:'applied' as const}})}};
        });
        if (!confirmed.journey?.registrationPending && confirmed.journey?.status !== 'cancelled') trackVoyageResult('depart', true);
        return confirmed;
    };
    return navigator.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-register/' + actor.id, run) : run();
}

export async function cancelJourney(letter: TravelInvitation) {
    const current = (await listInvitations()).find(row => row.id === letter.id && row.charId === letter.charId);
    const journey = current?.journey;
    if (!journey || !current.approvedPlan || journey.detached || journey.status === 'completed') throw new Error('这趟行程已经收起。');
    if (journey.status === 'cancelled') return current;
    await writeLetter(current.id,current.charId,saved => {
        if (!saved?.journey || saved.journey.jobId !== journey.jobId || saved.journey.cancellationRequested) return undefined;
        return { letter:{...saved,journeyConsent:false,journey:{...saved.journey,cancellationRequested:true}} };
    });
    const namespace = voyageRunNamespace(current.charId, journey.jobId);
    await ActiveMsgClient.writeClientStateValue(namespace, 'cancelled', current.approvedPlan.digest);
    // The server freezes the set of immutable receipts at cancellation. Reconcile it before
    // refunding, including receipts still in flight as notifications.
    const entries = await ActiveMsgClient.readClientStateEntries(namespace);
    if (!entries.some(entry => entry.key === 'cancelled' && entry.value === current.approvedPlan!.digest))
        throw new Error('停止旅行的回执尚未到达，请重试。');
    for (const entry of entries.filter(row => /^experience:\d+$/.test(row.key))) {
        if (!await applyVoyageResult(JSON.parse(entry.value))) throw new Error('尚有到站记录未能核对，请重试。');
    }
    const updated = await finishCancelledJourney(current);
    if (updated.journey?.status === 'cancelled') {
        trackVoyageResult('cancel', true);
        await syncVoyageParty(updated);
    }
    return updated;
}
