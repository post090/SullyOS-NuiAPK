import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { resolveDialogueApi } from '../characterApi';
import { ContextBuilder } from '../context';
import { normalizeLlmBaseUrl } from '../llmEndpoint';
import { injectMemoryPalace } from '../memoryPalace/pipeline';
import { extractContent, extractJson, safeFetchJson } from '../safeApi';
import { resolveCharacterUser } from '../userPersona';
import { SESSION_SPACE_ID } from '../userSpaces';
import { voyageRunNamespace, voyageStopAt } from './execution';
import { listInvitations, writeLetter } from './invitations';
import { parseInvitationReply, type TravelInvitation } from './letter';
import { plannerHash } from './planner';

function acceptedGroup(letter: TravelInvitation, letters: TravelInvitation[]) {
    const origin = letter.partyOrigin;
    const host = origin ? letters.find(row => row.id === origin.id && row.charId === origin.charId) : letter;
    if (!host?.approvedPlan || host.reply?.decision !== 'accept' || host.journey?.status === 'cancelled') return [];
    return letters.filter(row => row.partyOrigin?.id === host.id && row.partyOrigin.charId === host.charId
        && row.partyOrigin.digest === host.approvedPlan?.digest && row.approvedPlan?.digest === host.approvedPlan.digest
        && row.reply?.decision === 'accept' && row.journey?.status !== 'cancelled' && !row.journey?.detached
        && host.partyOffers?.[row.charId]?.decision === 'accept');
}

/** Only confirmed names may cross character boundaries. Each person's reply belongs to their own letter. */
export function publicVoyageCompanions(letter: TravelInvitation, letters: TravelInvitation[]) {
    const guests = acceptedGroup(letter, letters);
    if (!guests.length || (letter.partyOrigin && !guests.some(row => row.id === letter.id))) return [];
    return [...new Set([...(letter.partyOrigin ? [letter.partyOrigin.hostName] : []),
        ...guests.filter(g => g.charId !== letter.charId).map(g => g.partyOrigin!.guestName)])];
}

export async function syncVoyageParty(letter: TravelInvitation) {
    const letters = await listInvitations();
    const source = letters.find(row => row.id === (letter.partyOrigin?.id ?? letter.id) && row.charId === (letter.partyOrigin?.charId ?? letter.charId));
    if (!source?.approvedPlan) return;
    const peers = [source, ...acceptedGroup(source, letters)].filter(p => p.journey && !p.journey.detached && ['scheduled','traveling'].includes(p.journey.status));
    if (!peers.length) return;
    const { ActiveMsgClient } = await import('../activeMsgClient');
    await Promise.all(peers.map(peer => ActiveMsgClient.writeClientStateValue(voyageRunNamespace(peer.charId,peer.journey!.jobId),
        'companions', JSON.stringify({planDigest:source.approvedPlan!.digest, names:publicVoyageCompanions(peer,letters)}))));
}

function checkOpenParty(source: TravelInvitation) {
    const plan = source.approvedPlan;
    const dates = plan?.travelDates, stops = plan?.content.itinerary?.stops;
    if (!plan || !dates || !stops?.length || source.partyOrigin || source.proposal || source.reply?.decision !== 'accept'
        || source.journey?.detached || (source.journey && source.journey.status !== 'scheduled')
        || voyageStopAt({ ...dates, stops }, 0) <= Date.now()) throw new Error('只能在赠礼行程出发前邀请旅伴。');
    return { plan, dates, stops };
}

export async function inviteVoyageCompanion(source: TravelInvitation, host: CharacterProfile, guest: CharacterProfile,
    user: UserProfile, config: APIConfig, signal: AbortSignal, settings:{depart:boolean;vision:boolean}) {
    if (host.id !== source.charId || guest.id === host.id) throw new Error('请先选择同行的角色。');
    const digest = source.approvedPlan?.digest;
    const childId = 'companion-' + await plannerHash(JSON.stringify([source.id,digest,guest.id]));
    async function reload() {
        const letters = await listInvitations();
        const saved = letters.find(r => r.id === source.id && r.charId === host.id);
        if (!saved || saved.approvedPlan?.digest !== digest) throw new Error('行程已更新，请重新查看。');
        return { letters, saved, ...checkOpenParty(saved) };
    }
    async function run() {
        const { saved, dates, plan, stops, letters } = await reload();
        const roster = [host.name, ...publicVoyageCompanions(saved,letters)];
        const outline = [plan.content.destination, dates.startDate + ' 至 ' + dates.endDate + '（' + dates.timeZone + '）',
            ...stops.map(s => '第 ' + s.day + ' 天，' + (s.reviewLabel ?? s.place) + '，约 ' + s.durationMinutes + ' 分钟'),
            '已同意这套日期的旅行者：' + roster.join('、')].join('\n');
        async function ask(actor: CharacterProfile, question: string) {
            const api = resolveDialogueApi(config,actor);
            if (!api.baseUrl || !api.model) throw new Error('请先配置' + actor.name + '的对话 API。');
            const char = { ...actor };
            const prompt = question + '\n' + outline;
            await injectMemoryPalace(char,undefined,prompt,resolveCharacterUser(user,char).name);
            const messages = await ContextBuilder.buildCharacterRequest({char,user,instructions:
                '双方都可自由决定是否同行。这是尚未出发的一趟虚拟赠礼旅行。只以自己的身份作答。只有愿意和对方结伴，而且同意完整的共同起止日期，才选 accept。暂缓选 later，婉拒选 decline。只返回 JSON，包含 decision 和本人的简短回信 text。接受时必须以 YYYY-MM-DD 在 startDate、endDate 重述并确认共同日期。'},
                [{role:'user',content:prompt}]);
            signal.throwIfAborted();
            const data = await safeFetchJson(normalizeLlmBaseUrl(api.baseUrl,api.apiType) + '/chat/completions',{
                method:'POST', signal, headers:{'Content-Type':'application/json',Authorization:'Bearer ' + (api.apiKey || 'sk-none')},
                body:JSON.stringify({model:api.model,messages,stream:api.stream ?? false,max_tokens:api.maxTokens ?? 1200})
            },0,0,{appId:'voyage',appName:'旅迹',purpose:'旅行同行邀请',charId:actor.id,charName:actor.name});
            signal.throwIfAborted();
            const body: unknown = extractJson(extractContent(data),{silent:true});
            const reply = parseInvitationReply(body);
            if (reply.decision === 'accept' && (!body || typeof body !== 'object' || !('startDate' in body) || !('endDate' in body)
                || body.startDate !== dates.startDate || body.endDate !== dates.endDate)) throw new Error(actor.name + '还没有确认相同的起止日期。可以再问一次。');
            return reply;
        }
        let offer = saved.partyOffers?.[guest.id];
        if (!offer || offer.digest !== digest || offer.decision === 'later') {
            const decision = await ask(host,'是否愿意邀请' + guest.name + '加入这趟行程？接受后只会分享姓名、路线大纲和共同日期。');
            await reload();
            const updated = await writeLetter(saved.id,host.id,current => {
                if (!current || current.approvedPlan?.digest !== digest) throw new Error('行程已更新。');
                const previous = current.partyOffers?.[guest.id];
                if (previous && previous.digest === digest && previous.decision !== 'later') return undefined;
                return {letter:{...current,partyOffers:{...current.partyOffers,[guest.id]:{decision:decision.decision,digest:plan.digest,guestName:guest.name,at:Date.now()}}}};
            });
            offer = updated.partyOffers?.[guest.id];
        }
        if (offer?.decision !== 'accept') return offer?.decision;
        const existing = letters.find(row => row.charId === guest.id && row.partyOrigin?.id === source.id && row.partyOrigin.digest === digest);
        const stableId = existing?.id ?? childId;
        const child = await writeLetter(stableId,guest.id,current => current ? undefined : {letter:{ id:stableId,charId:guest.id,
            occasion:'gift',note:outline,sentAt:Date.now(),...(settings.vision && {journeyUseVision:true}),
            partyOrigin:{id:saved.id,charId:host.id,hostName:host.name,guestName:guest.name,digest:plan.digest} }});
        async function confirm(accepted: TravelInvitation) {
            if (settings.depart && (!accepted.journey || accepted.journey.registrationPending)) {
                const { registerJourney, setJourneyConsent, setJourneyVision } = await import('./cloudJourney');
                if (!accepted.journey) {
                    await setJourneyConsent(accepted,true);
                    if (settings.vision) await setJourneyVision(accepted,true);
                }
                await registerJourney(accepted,guest,user,config);
            }
            await syncVoyageParty(saved);
        }
        if (child.reply && child.reply.decision !== 'later') {
            if (child.reply.decision === 'accept') await confirm(child);
            return child.reply.decision;
        }
        const reply = await ask(guest,host.name + '希望邀请你按以下日期一起旅行。你想同行吗？');
        await reload();
        const answered = await writeLetter(stableId,guest.id,current => {
            if (!current || current.partyOrigin?.digest !== digest) throw new Error('同行邀请已更新。');
            if (current.reply && (current.reply.decision !== 'later' || current.reply.at !== child.reply?.at)) return undefined;
            // Deliberately copy only the approved publishing fields. The host's private feedback never enters a guest's letter.
            const approvedPlan = reply.decision === 'accept' ? {version:plan.version,digest:plan.digest,content:plan.content,travelDates:dates,characterFeedback:reply.text} : undefined;
            return {letter:{...current,reply:{...reply,at:Date.now()},approvedPlan},message:{role:'assistant',content:reply.text}};
        });
        if (answered.reply?.decision === 'accept') await confirm(answered);
        return answered.reply?.decision;
    }
    return navigator.locks ? navigator.locks.request(SESSION_SPACE_ID + '/voyage-party/' + source.id,{signal},run) : run();
}
