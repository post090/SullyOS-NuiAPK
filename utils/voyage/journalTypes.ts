import type { VoyagePhoto } from './photos';

export interface VoyageShareCard {
    letterId: string;
    experienceId: string;
    kind: 'postcard' | 'photo';
    place: string;
    localDate: string;
    photo?: VoyagePhoto;
    photoRef?: string;
}

export interface VoyageExperience {
    id: string;
    stopIndex: number;
    scheduledAt: number;
    timestamp: number;
    place: string;
    localDate: string;
    action: 'visit' | 'stay' | 'skip' | 'rest';
    reply: string;
    branchChoice?: string;
    delayMinutes?: number;
    changeRequest?: string;
    share?: {kind: 'postcard' | 'photo'; caption: string};
    photo?: VoyagePhoto;
    photoRef?: string;
    photos?: Array<{ photo: VoyagePhoto; photoRef?: string }>;
    purchase?: { name: string; amount: number; currency: string; charged: number; souvenir?: boolean; storage?: 'luggage' | 'home';
        walletCurrency?: string; converted?: number; exchangeRate?: number; rateDate?: string; rateSource?: string };
}

export interface VoyageJournal {
    jobId: string;
    status: 'scheduled' | 'traveling' | 'completed' | 'cancelled';
    registeredAt: number;
    registrationPending?: boolean;
    cancelledAt?: number;
    cancellationRequested?: boolean;
    experiences: VoyageExperience[];
    scheduleWishes?: Record<number, {text:string; at:number}>;
    adjustments?: Record<number, { scheduledAt?: number; skip?: true }>;
    completedAt?: number;
    returnReply?: string;
    detached?: boolean;
}

/** A departure letter has no station receipt, place or experience. */
export const BEFORE_DEPARTURE = -1;

export function stationWish(journal: VoyageJournal, index:number): string | undefined {
    if (index===BEFORE_DEPARTURE) return journal.scheduleWishes?.[index]?.text;
    const entry=journal.experiences.find(row=>row.stopIndex===index);
    return entry?.reply && (entry.changeRequest || journal.scheduleWishes?.[index]?.text) || undefined;
}

export function readScheduleWishNote(value:string): {text:string;at:number} | undefined {
    try {
        const note = JSON.parse(value);
        if (note && typeof note.text==='string' && note.text.trim() && note.text.length<=600 &&
            Number.isSafeInteger(note.at) && note.at>0) return {text:note.text,at:note.at};
    } catch { /* Incomplete notes cannot start a new route. */ }
}
