import type { VoyageExperience } from './journalTypes';

export const VOYAGE_PHOTO_RETRY_KEY='voyage_photo_cache_retry_v1';

export function keptPhotos(entry: VoyageExperience) {
    if (entry.photos?.length) return entry.photos;
    return entry.photo ? [{ photo: entry.photo, photoRef: entry.photoRef }] : [];
}
