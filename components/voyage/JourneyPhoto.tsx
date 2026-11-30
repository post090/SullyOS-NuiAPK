import React, { useEffect, useState } from 'react';
import { ImageSquare } from '@phosphor-icons/react';
import { getBlobForRef, isBlobRef } from '../../utils/blobRef';
import type { VoyagePhoto } from '../../utils/voyage/photos';
import './JourneyPhoto.css';

/** A text-only restore can retain the photo reference while its bytes are still missing. */
export function JourneyPhoto({ photo, photoRef, className = '' }: { photo: VoyagePhoto; photoRef?: string; className?: string }) {
    const local = isBlobRef(photoRef) ? photoRef : undefined;
    const [resolved, setResolved] = useState<{ ref: string; src?: string }>();
    const [failed, setFailed] = useState<string[]>([]);
    useEffect(() => {
        let current = true;
        let objectUrl: string | undefined;
        if (local) {
            void getBlobForRef(local).then(blob => {
                if (!current) return;
                if (blob) objectUrl = URL.createObjectURL(blob);
                setResolved({ ref: local, src: objectUrl });
            }).catch(() => { if (current) setResolved({ ref: local }); });
        }
        return () => { current = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [local]);
    const waiting = local && resolved?.ref !== local;
    const cached = local && resolved?.ref === local ? resolved.src : undefined;
    const src = cached && !failed.includes(cached) ? cached : photo.imageUrl;
    if (waiting || failed.includes(src)) return <span className={'voyage-photo-missing ' + className}>
        <ImageSquare size={22} aria-hidden="true"/><span>{waiting ? '正在读取照片' : photo.caption + '（图片暂不可用）'}</span>
    </span>;
    return <img src={src} alt={photo.caption} className={className} loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => setFailed(previous => previous.includes(src) ? previous : [...previous, src])}/>;
}

export function PhotoCredit({ photo }: { photo: VoyagePhoto }) {
    return <span className="voyage-photo-credit">
        <a href={photo.sourceUrl} target="_blank" rel="noopener noreferrer">{photo.credit}</a>
        <a href={photo.licenseUrl} target="_blank" rel="noopener noreferrer">{photo.license}</a>
    </span>;
}
