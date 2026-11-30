import React from 'react';
import { ArrowRight, ImageSquare, PaperPlaneTilt, Waves } from '@phosphor-icons/react';
import { isBlobRef } from '../../utils/blobRef';
import type { VoyageShareCard as Share } from '../../utils/voyage/journalTypes';
import { readStopPhotos } from '../../utils/voyage/photos';
import { JourneyPhoto } from './JourneyPhoto';
import './paperPalette.css';
import './VoyageShareCard.css';

/** Imported and older messages can have partial metadata. Keep the letter readable in either case. */
export function readVoyageShare(value: unknown): Share | undefined {
    if (!value || typeof value !== 'object') return;
    const r = value as Record<string, unknown>;
    if ((r.kind !== 'postcard' && r.kind !== 'photo') || typeof r.letterId !== 'string' || !r.letterId
        || typeof r.experienceId !== 'string' || !r.experienceId || typeof r.place !== 'string' || !r.place
        || typeof r.localDate !== 'string') return;
    let photo;
    if (r.photo) {
        try { photo = readStopPhotos({ photos: [r.photo] }).photos[0]; }
        catch { /* The stamp, message and jump to the journal remain available. */ }
    }
    return { kind: r.kind, letterId: r.letterId, experienceId: r.experienceId, place: r.place, localDate: r.localDate,
        ...(photo && { photo }), ...(isBlobRef(r.photoRef) && { photoRef: r.photoRef }) };
}

export function VoyageShareCard({ card, text, disabled, onOpen }: { card: Share; text: string; disabled: boolean; onOpen: () => void }) {
    const picture = card.kind === 'photo';
    const title = picture ? '旅行照片' : '旅途来信';
    const bodyId = React.useId();
    return <button type="button" className="sully-chat-card-face voyage-share" data-kind={card.kind} disabled={disabled}
        aria-label={'查看' + title} aria-describedby={bodyId} onClick={onOpen}>
        <span className="voyage-share-paper">
            <span className="voyage-share-head"><span className="voyage-share-from"><small>{title}</small><strong>{card.place}</strong></span>
                {!picture && <span className="voyage-share-stamp" aria-hidden="true"><Waves size={30}/><PaperPlaneTilt weight="duotone" size={20}/></span>}</span>
            {card.photo && <><span className="voyage-share-print"><JourneyPhoto photo={card.photo} photoRef={card.photoRef} className="voyage-share-image"/></span>
                <small className="voyage-share-credit">{card.photo.credit}　{card.photo.license}</small></>}
            {picture && !card.photo && <span className="voyage-photo-missing"><ImageSquare aria-hidden="true"/>照片暂不可用</span>}
            <span id={bodyId} className="voyage-share-words">{text}</span>
            <span className="voyage-share-foot"><time>{card.localDate}</time><span>翻到这一页 <ArrowRight size={14} aria-hidden="true"/></span></span>
        </span>
    </button>;
}
