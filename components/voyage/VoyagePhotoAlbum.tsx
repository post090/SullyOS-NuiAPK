import React, { useEffect, useState } from 'react';
import { ArrowRight, BookOpen } from '@phosphor-icons/react';
import { listInvitations } from '../../utils/voyage/invitations';
import { keptPhotos } from '../../utils/voyage/journalPhotos';
import { INVITATIONS_CHANGED, type TravelInvitation } from '../../utils/voyage/letter';
import { JourneyPhoto, PhotoCredit } from './JourneyPhoto';
import VoyageSpot from './VoyageSpot';
import './paperPalette.css';
import './VoyagePhotoAlbum.css';

function albumPages(letter: TravelInvitation) {
    return (letter.journey?.experiences || []).flatMap(entry => keptPhotos(entry).map(image => ({
        ...image, entry, key: JSON.stringify([entry.id, image.photo.imageUrl]),
    })));
}

interface AlbumProps {
    darkMode?: boolean;
    characterId: string;
    tripId?: string;
    photoKey?: string;
    onTrip: (id: string) => void;
    onPhoto: (id: string) => void;
    onJournal: (letterId: string, experienceId: string) => void;
}

export default function VoyagePhotoAlbum({ characterId, tripId, photoKey, onTrip, onPhoto, onJournal, darkMode }: AlbumProps) {
    const [data, setData] = useState<{ charId: string; letters: TravelInvitation[] }>();
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let revision = 0;
        function read() {
            const current = ++revision;
            setError(false);
            void listInvitations().then(rows => {
                if (revision === current) setData({ charId: characterId, letters: rows.filter(r => r.charId === characterId) });
            }).catch(() => { if (revision === current) setError(true); });
        }
        read(); window.addEventListener(INVITATIONS_CHANGED, read);
        return () => { revision++; window.removeEventListener(INVITATIONS_CHANGED, read); };
    }, [characterId, retry]);
    const trips = data?.charId === characterId ? data.letters.map(letter => ({ letter, pages: albumPages(letter) })).filter(trip => trip.pages.length) : undefined;
    const trip = trips?.find(t => t.letter.id === tripId);
    const page = trip?.pages.find(p => p.key === photoKey);
    const days = [...new Set(trip?.pages.map(item => item.entry.localDate))].sort();
    return <section className={'voyage-photo-album' + (darkMode ? ' voyage-dark' : '')}>
        {error ? <p role="alert">旅行照片暂时读不到。<button onClick={() => setRetry(n => n + 1)}>重试</button></p>
            : !trips ? <p role="status">正在翻开相册…</p>
            : !tripId ? (trips.length ? <div className="voyage-album-trips">{trips.map(({ letter, pages }) =>
                <button key={letter.id} onClick={() => onTrip(letter.id)}>
                    <JourneyPhoto photo={pages[0].photo} photoRef={pages[0].photoRef}/><span><strong>{letter.approvedPlan?.content.destination || pages[0].entry.place}</strong>
                    <small>{pages[0].entry.localDate}　{pages.length} 张</small></span><ArrowRight size={16}/>
                </button>)}</div> : <p className="voyage-album-empty"><VoyageSpot subject="camera"/>还没有收藏或寄出的旅行照片。</p>)
            : !trip ? <p>这趟旅行还没有可以翻看的照片。</p>
            : photoKey ? (page ? <figure className="voyage-album-print">
                <JourneyPhoto photo={page.photo} photoRef={page.photoRef}/>
                <figcaption><strong>{page.entry.place}</strong><time>{page.entry.localDate}</time>
                    <p>{page.photo.caption}</p><PhotoCredit photo={page.photo}/>
                    <button onClick={() => onJournal(trip.letter.id, page.entry.id)}><BookOpen size={17}/>翻到这页手帐</button>
                </figcaption></figure> : <p>这张旅行照片暂时读不到。</p>)
            : <><h2>{trip.letter.approvedPlan?.content.destination}</h2>{days.map(day => <section key={day} className="voyage-album-day"><h3>{day}</h3>
                <div>{trip.pages.filter(p => p.entry.localDate === day).map(p =>
                    <button key={p.key} onClick={() => onPhoto(p.key)} aria-label={'查看照片 ' + p.photo.caption}>
                        <JourneyPhoto photo={p.photo} photoRef={p.photoRef}/><span>{p.entry.place}</span>
                    </button>)}</div></section>)}</>}
    </section>;
}
