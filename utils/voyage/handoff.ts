import type {TripDraft} from './letter';
import {parseDraft,plannerHash,type CharacterReviewBody} from './reviewProtocol';
import {matchesTripDigest} from './letter';

export interface VoyageHandoff {
    requestId:string;
    stopIndex:number;
    letterId:string;
    jobId:string;
    at:number;
    draft:TripDraft;
    roleText:string;
    feedback:string;
    funding?:{budget:number;currency:string};
}

export async function continuationIds(charId:string, parentId:string, parentJob:string, parentDigest:string, index:number, digest:string) {
    const origin = {id:parentId,stopIndex:index,digest:parentDigest};
    return {letterId:await plannerHash(JSON.stringify(['voyage-wish',charId,origin])),
        jobId:await plannerHash(JSON.stringify(['continuation',parentJob,index,digest]))};
}

export function amendmentReading(draft:TripDraft,wish:string,previous:string) {
    const itinerary = draft.content.itinerary!;
    return [wish, '新安排：'+draft.content.destination, draft.content.revisionBrief,previous && '上一封修改意见：'+previous,
        ...itinerary.stops.map(stop=>'第 '+stop.day+' 天　'+(stop.reviewLabel ?? stop.place)+'　'+stop.startLocal+'，约 '+stop.durationMinutes+' 分钟'
            +(stop.availableOn?.length?'　限 '+stop.availableOn.join('、'):''))].filter(Boolean).join('\n');
}

export async function readHandoff(raw:string, parent:{charId:string;id:string;jobId:string;digest:string}):Promise<VoyageHandoff> {
    const parsed = JSON.parse(raw);
    const draft = parseDraft(parsed.draft);
    if (!draft?.travelDates || !await matchesTripDigest(draft) || !Number.isSafeInteger(parsed.stopIndex) || parsed.stopIndex < -1 ||
        !Number.isSafeInteger(parsed.at) || parsed.at<=0 || !/^[a-f0-9]{64}$/.test(parsed.requestId) ||
        typeof parsed.roleText !== 'string' || typeof parsed.feedback !== 'string' || !parsed.feedback.trim())
        throw new Error('后续行程的回执不完整。');
    const ids = await continuationIds(parent.charId,parent.id,parent.jobId,parent.digest,parsed.stopIndex,draft.digest);
    if (ids.jobId!==parsed.jobId || ids.letterId!==parsed.letterId) throw new Error('后续行程与原手帐不匹配。');
    const funding = parsed.funding;
    if (funding && (!/^[A-Z]{3}$/.test(funding.currency) || !Number.isFinite(funding.budget) || funding.budget<0))
        throw new Error('后续旅费格式无效。');
    return {...ids,stopIndex:parsed.stopIndex,at:parsed.at,requestId:parsed.requestId,draft,roleText:parsed.roleText,feedback:parsed.feedback,
        ...(funding && {funding})};
}

export interface RevisionReply {decision:CharacterReviewBody;roleText:string}
