import React, { useEffect, useRef, useState } from 'react';
import { UsersThree } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import type { CharacterProfile } from '../../types';
import type { TravelInvitation } from '../../utils/voyage/letter';
import { scheduledVoyageStops } from '../../utils/voyage/life';

export default function VoyageParty({ letter, actor, letters }: { letter:TravelInvitation; actor:CharacterProfile; letters:TravelInvitation[] }) {
    const { characters, apiConfig, userProfile } = useOS();
    const available = characters.filter(c => c.id !== letter.charId);
    const [guestId,setGuestId] = useState('');
    const [notice,setNotice] = useState('');
    const [busy,setBusy] = useState(false);
    const controller = useRef<AbortController>();
    useEffect(() => () => {controller.current?.abort();}, []);
    const guest = available.find(c => c.id === guestId);
    const child = guest && letters.find(row => row.charId === guest.id && row.partyOrigin?.id === letter.id && row.partyOrigin.digest === letter.approvedPlan?.digest);
    const offer = letter.partyOffers?.[guestId];
    const hostChoice = offer?.digest === letter.approvedPlan?.digest ? offer?.decision : undefined;
    const choice = child?.reply?.decision ?? (hostChoice === 'accept' ? undefined : hostChoice);
    const first = letter.approvedPlan?.travelDates && scheduledVoyageStops(letter)[0];
    const accepted = letters.filter(row => row.partyOrigin?.id === letter.id && row.partyOrigin?.digest === letter.approvedPlan?.digest
        && row.reply?.decision === 'accept' && row.journey?.status !== 'cancelled' && !row.journey?.detached);
    const open = first && first.scheduledAt > Date.now() && !letter.journey?.detached && (!letter.journey || letter.journey.status === 'scheduled');
    if (!letter.approvedPlan?.travelDates || letter.proposal || !available.length || letter.partyOrigin || (!open && !accepted.length)) return null;
    async function invite(guest:CharacterProfile) {
        if (!guest || controller.current) return;
        const request = new AbortController(); controller.current = request; setBusy(true); setNotice('');
        try {
            const { inviteVoyageCompanion } = await import('../../utils/voyage/party');
            const decision = await inviteVoyageCompanion(letter,actor,guest,userProfile,apiConfig,request.signal,{depart:!!letter.journeyConsent,vision:!!letter.journeyUseVision});
            if (!request.signal.aborted) setNotice(decision === 'accept' ? '双方已约好同行。' : decision === 'later' ? '对方想晚些再决定。' : '对方婉拒了这次同行。');
        } catch (cause) { if (!request.signal.aborted) setNotice(cause instanceof Error ? cause.message : '这封同行邀请尚未完成，可重试。'); }
        finally { if (!request.signal.aborted) setBusy(false); controller.current = undefined; }
    }
    return <details className="voyage-party"><summary><UsersThree size={18}/>旅伴{accepted.length ? '（' + accepted.length + '）' : ''}</summary>
        {accepted.length > 0 && <p>已约好同行　{accepted.map(row => characters.find(c => c.id === row.charId)?.name ?? row.partyOrigin!.guestName).join('、')}</p>}
        {open && <><label className="voyage-field">邀请旅伴<select value={guestId} disabled={busy} onChange={e => {const id=e.target.value; setGuestId(id); setNotice('');
                const selected=available.find(c=>c.id===id);
                const prior = letters.find(row => row.charId === id && row.partyOrigin?.id === letter.id && row.partyOrigin.digest === letter.approvedPlan?.digest);
                const host = letter.partyOffers?.[id];
                if (selected && !prior && (!host || host.digest !== letter.approvedPlan?.digest || host.decision === 'accept')) void invite(selected);
            }}>
            <option value="">选择角色</option>{available.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            {busy && <p role="status">正在等回信…</p>}
            {guest && !busy && child?.reply?.decision==='accept' && !!letter.journeyConsent && (!child.journey || child.journey.registrationPending) &&
                <button type="button" className="voyage-secondary" onClick={()=>void invite(guest)}>确认同行安排</button>}
            {guest && !busy && !choice && (notice || child) && <button className="voyage-link" onClick={()=>void invite(guest)}>重试</button>}
        </>}
        {guest && open && !busy && choice === 'later' && <button type="button" className="voyage-link" onClick={() => void invite(guest)}>再问一次</button>}
        {notice && <p role="status">{notice}</p>}
        {!busy && !notice && choice === 'decline' && <p role="status">对方婉拒了这次同行。</p>}
        {!busy && !notice && choice === 'later' && <p role="status">对方想晚些再决定。</p>}
    </details>;
}
