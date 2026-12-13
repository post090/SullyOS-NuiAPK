import {readRevisionStops} from './revisionStops';
import type { TripDraft } from './letter';
import { MAX_VOYAGE_SOURCES, readItinerary } from './itinerary';
import { readTravelDates } from './reviewDates';

export interface CharacterReviewBody {
    version: number;
    digest: string;
    decision: 'approve' | 'return' | 'later' | 'decline';
    feedback: string;
    startDate?: string;
    endDate?: string;
    previousFeedback?: string;
}
export async function plannerHash(text: string) {
    const data = new TextEncoder().encode(text);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
export function travelerLetterText(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('请策划补写给旅行者的行程正文，再提交这一版。');
    if (value.length > 7000) throw new Error('给旅行者的行程正文最多 7000 字。');
    return value;
}

export function parseDraft(value: unknown): TripDraft | null {
    if (value === null) return null;
    const error = () => new Error('服务返回的草稿格式无效。');
    if (!isRecord(value) || !isRecord(value.content) || typeof value.digest !== 'string' || !/^[\da-f]{64}$/.test(value.digest)
        || typeof value.version !== 'number' || !Number.isSafeInteger(value.version) || value.version < 1) throw error();
    const { destination, outline, weather, alternatives, sources } = value.content;
    const letter = travelerLetterText(outline);
    if (typeof destination !== 'string' || typeof weather !== 'string' || typeof alternatives !== 'string'
        || !Array.isArray(sources) || !sources.length || sources.length > MAX_VOYAGE_SOURCES) throw error();
    const revisionBrief = value.content.revisionBrief;
    if (revisionBrief !== undefined && (typeof revisionBrief !== 'string' || revisionBrief.length > 1000 || !revisionBrief.trim())) throw error();
    const arrivalOnly = value.content.arrivalOnly;
    if (arrivalOnly !== undefined && (!Array.isArray(arrivalOnly) || arrivalOnly.length > 48 ||
        !arrivalOnly.every((term:unknown)=>typeof term === 'string' && term.trim() && term.length <= 100))) throw error();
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
    return { version: value.version, digest: value.digest, ...(travelDates && {travelDates}), content: { destination, outline:letter, weather, alternatives, ...(revisionBrief && { revisionBrief }), ...(value.content.revisionStops !== undefined && {revisionStops:readRevisionStops(value.content.revisionStops)}), ...(arrivalOnly && {arrivalOnly}), sources: links, ...(itinerary && { itinerary }) } };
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
