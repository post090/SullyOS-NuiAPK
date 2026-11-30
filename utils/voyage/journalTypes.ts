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
    adjustments?: Record<number, { scheduledAt?: number; skip?: true }>;
    completedAt?: number;
    returnReply?: string;
    detached?: boolean;
}
