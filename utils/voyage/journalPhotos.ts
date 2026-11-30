import type { VoyageExperience } from './journalTypes';

export function keptPhotos(entry: VoyageExperience) {
    if (entry.photos?.length) return entry.photos;
    return entry.photo ? [{ photo: entry.photo, photoRef: entry.photoRef }] : [];
}
