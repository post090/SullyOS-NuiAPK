import type { VoyageItinerary } from './itinerary';
import type { CharacterReviewBody } from './planner';
import type { VoyageJournal } from './journalTypes';

export const VOYAGE_INVITE_PREFIX = 'voyage_invitation_v1/';
export const VOYAGE_EDITION_PREFIX = 'voyage_review_edition_v1/';
export interface VoyageReviewEvent {
    kind: 'received' | 'approve' | 'return' | 'later' | 'decline';
    version: number;
    digest: string;
    at: number;
    text: string;
    reading?: string;
    textHash?: string;
    startDate?: string;
    endDate?: string;
}
export const VOYAGE_CONTEXT_PREFIX = 'voyage_context_v1/';
export const VOYAGE_PAIRING_KEY = 'voyage_planner_pairing_v1';
export const INVITATIONS_CHANGED = 'sully-voyage-invitations-changed';
export const PLANNER_INBOX_CHANGED = 'sully-voyage-planner-inbox';
export type TripDraft = {
    version: number;
    digest: string;
    travelDates?: { startDate: string; endDate: string; timeZone: string };
    characterFeedback?: string;
    content: { destination: string; outline: string; revisionBrief?:string; revisionStops?: import('./revisionStops').RevisionStop[]; arrivalOnly?:string[]; weather: string; alternatives: string; sources: string[]; itinerary?: VoyageItinerary };
};
/** The worker hashes its normalized content before versioning. Older clients may have projected away newer fields. */
export async function matchesTripDigest(draft: TripDraft): Promise<boolean | undefined> {
    if (!globalThis.crypto?.subtle) return undefined;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(draft.content)));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('') === draft.digest;
}
export type InvitationOccasion = 'gift' | 'birthday';
export const companionOptions = [
    { value: 'recipient', label: '让你决定' },
    { value: 'offer', label: '想和你一起去' },
    { value: 'unavailable', label: '这次不同行' },
] as const;
export type InvitationCompanion = typeof companionOptions[number]['value'];
export type PendingCharacterReview = CharacterReviewBody & { requestId: string; serviceHash: string };
export type InvitationDecision = 'accept' | 'later' | 'decline';
export const voyageMoods = ['期待', '好奇', '慢悠悠', '想静静', '有点累', '忐忑'] as const;
export type VoyageMood = typeof voyageMoods[number];
export const readVoyageMood = (value: unknown) => voyageMoods.find(mood => mood === value);
export type InvitationReply = { decision: InvitationDecision; text: string; moodSticker?: VoyageMood };
export type VoyageTransferReceipt = {
    version:number; digest:string; kind:'applied'|'missed_connection'|'insufficient_budget';
    funding?:{budget:number;currency:string}; delivered?:boolean;
};
export interface TravelInvitation {
    proposal?: { budget: number; currency: string };
    id: string;
    charId: string;
    partyOrigin?: { id: string; charId: string; hostName: string; guestName: string; digest: string };
    partyOffers?: Record<string, { decision: InvitationDecision; digest: string; guestName: string; at: number }>;
    occasion: InvitationOccasion;
    companion?: InvitationCompanion;
    note: string;
    sentAt: number;
    reply?: InvitationReply & { at: number };
    approvedPlan?: TripDraft;
    journey?: VoyageJournal;
    journeyConsent?: boolean;
    journeyUseVision?: boolean;
    sendTravelWishes?: boolean;
    amendmentOrigin?: { id:string; digest:string; stopIndex:number; parentRequestId?:string };
    continuedBy?: { letterId:string; digest:string; approvedAt:number };
    pendingCharacterReview?: PendingCharacterReview;
    reviewHistory?: VoyageReviewEvent[];
    planningServiceHash?: string;
    planningPaused?: boolean;
    journeyReviewsAmendment?: boolean;
    amendmentTransfer?: VoyageTransferReceipt;
    planningReviewAttempt?: { version: number; digest: string };
}

export const invitationTitle = (occasion: InvitationOccasion) => occasion === 'birthday' ? '生日旅行邀请' : '旅行邀请';
export const invitationBody = '送你一次旅费全免的旅行。去哪里、什么时候出发、想邀请谁同行，都由你决定。你也可以晚些再想，或者婉拒。';

export function invitationBodyFor(companion: InvitationCompanion = 'recipient'): string {
    if (companion === 'recipient') return invitationBody;
    const company = companion === 'offer'
        ? '我想和你一起去。你愿意的话，我们就结个伴。想自己去或约别人也很好。'
        : '这次我不同行。你可以自己去，也可以邀请其他人。';
    return '送你一次旅费全免的旅行。目的地和出发日都由你决定。' + company + '你也可以晚些再想，或者婉拒。';
}

export function companionBrief(companion: InvitationCompanion = 'recipient'): string {
    return {
        recipient: '同行意愿：寄信人把是否同行交给收件人决定。',
        offer: '同行意愿：寄信人想与收件人同行，由收件人决定是否结伴。',
        unavailable: '同行意愿：寄信人这次不同行。收件人可独自旅行，也可邀请其他人。',
    }[companion];
}

export function invitationStatus(letter: TravelInvitation): string {
    if (letter.approvedPlan) return '行程已批准';
    const lastReview = letter.reviewHistory?.at(-1);
    if (lastReview) return {
        received:'已收到行程', approve:'已确认行程', return:'有一封修改笺',
        later:'想晚些定行程', decline:'已婉拒行程',
    }[lastReview.kind];
    if (!letter.reply) return '等回信';
    return { accept: '已接受', later: '晚些决定', decline: '已婉拒' }[letter.reply.decision];
}

export function invitationText(occasion: InvitationOccasion, note: string, companion?: InvitationCompanion): string {
    const title = invitationTitle(occasion);
    return `[旅迹 ${title}] ${invitationBodyFor(companion)}${note ? '\n\n' + note : ''}`;
}

export function parseInvitationReply(value: unknown): InvitationReply {
    if (value && typeof value === 'object' && 'decision' in value && 'text' in value) {
        const { decision, text } = value;
        if ((decision === 'accept' || decision === 'later' || decision === 'decline')
            && typeof text === 'string' && text.trim() && text.trim().length <= 2000) {
            const moodSticker = readVoyageMood('moodSticker' in value ? value.moodSticker : undefined);
            return { decision, text: text.trim(), ...(moodSticker && { moodSticker }) };
        }
    }
    throw new Error('没有收到完整回信，邀请已保留，可以重试。');
}
