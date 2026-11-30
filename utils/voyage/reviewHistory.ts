import { openDB } from '../db';
import { writeLetter } from './invitations';
import { VOYAGE_EDITION_PREFIX, type TravelInvitation, type TripDraft, type VoyageReviewEvent } from './letter';

function editionKey(letterId:string, charId:string, version:number, digest:string) {
    return [VOYAGE_EDITION_PREFIX + encodeURIComponent(charId), encodeURIComponent(letterId), version, digest].join('/');
}

interface Edition { charId: string; roleText: string; draft: TripDraft }

export async function readVoyageReviewSnapshot(letterId:string, charId:string, version:number, digest:string): Promise<Edition | undefined> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const request = db.transaction('assets').objectStore('assets').get(editionKey(letterId,charId,version,digest));
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            try {
                if (!request.result) return resolve(undefined);
                const edition: Edition = JSON.parse(request.result.data);
                resolve(edition.charId === charId && edition.draft?.version === version && edition.draft.digest === digest ? edition : undefined);
            } catch (error) { reject(error); }
        };
    });
}

export function saveVoyageReviewEvent(letter:TravelInvitation, draft:TripDraft, kind:VoyageReviewEvent['kind'], text:string,
    options:{roleText?:string; startDate?:string; endDate?:string} = {}) {
    const {version,digest} = draft;
    return writeLetter(letter.id,letter.charId,current => {
        if (current?.reply?.decision !== 'accept') throw new Error('找不到已收下的旅行邀请。');
        const history = current.reviewHistory ?? [];
        const edition = history.filter(event => event.version === version && event.digest === digest);
        if (edition.some(event => event.kind === kind && (kind === 'received' ||
            event.text === text && event.startDate === options.startDate && event.endDate === options.endDate))) return;
        if (kind === 'received' && !options.roleText) throw new Error('缺少实际寄出的行程。');
        const at = Math.max(Date.now(), (history.at(-1)?.at ?? 0) + 1);
        const event: VoyageReviewEvent = {kind,version,digest,at,text,...(options.startDate && {startDate:options.startDate}),...(options.endDate && {endDate:options.endDate})};
        const snapshot = kind === 'received' ? { id:editionKey(letter.id,letter.charId,version,digest),
            data:JSON.stringify({charId:letter.charId,roleText:options.roleText,draft}) } : undefined;
        return {letter:{...current,reviewHistory:[...history,event]},snapshot,
            message:{role:'assistant',content:text,timestamp:at,metadata:{voyageReviewCard:{letterId:letter.id,version,digest,kind},
                deliveryId:`voyage/review/${letter.id}/${at}`}}};
    });
}
