import React, {useState} from 'react';
import {EnvelopeSimple, PaperPlaneTilt} from '@phosphor-icons/react';
import type {TravelInvitation} from '../../utils/voyage/letter';
import {openTravelWish,setTravelWishes} from '../../utils/voyage/wishes';
import {BEFORE_DEPARTURE,stationWish,type VoyageExperience} from '../../utils/voyage/journalTypes';

export default function VoyageWishes({letter,letters=[],onOpen}:{letters?:TravelInvitation[];letter:TravelInvitation;onOpen:(item:TravelInvitation)=>void}) {
    const [busy,setBusy] = useState(false), [error,setError] = useState('');
    if (!letter.approvedPlan || letter.journey?.detached || letter.partyOrigin) return null;
    const writable = !letter.journey || ['scheduled','traveling'].includes(letter.journey.status);
    const journal=letter.journey;
    const wishes:Array<{key:string; source:VoyageExperience | typeof BEFORE_DEPARTURE; text:string}>=
        journal?.experiences.flatMap(entry=>{
            const text=stationWish(journal,entry.stopIndex);
            return text ? [{key:entry.id,source:entry,text}] : [];
        }) ?? [];
    const departure=journal && stationWish(journal,BEFORE_DEPARTURE);
    if (departure) wishes.unshift({key:'departure',source:BEFORE_DEPARTURE,text:departure});
    if (!writable && !wishes.length) return null;
    const run = async (op:()=>Promise<unknown>) => {
        if (busy) return;
        setBusy(true); setError('');
        try { await op(); } catch (err) { setError(err instanceof Error ? err.message : '这封信暂时没有寄出。'); }
        finally { setBusy(false); }
    };
    return <section className="voyage-wishes">
        <h3><EnvelopeSimple size={19} aria-hidden="true"/>旅途心愿</h3>
        {writable && <label className="voyage-journey-consent"><input type="checkbox" disabled={busy} checked={!!letter.sendTravelWishes}
            onChange={e=>void run(()=>setTravelWishes(letter,e.target.checked))}/>
            <span><strong>把途中想查的事交给 Dot</strong><small>{letter.proposal ? '寄出心愿、已经走过的路线和剩余旅费上限。' : '寄出心愿和已经走过的路线。'}改稿寄回旅行者，确认后改走新路线。</small></span></label>}
        {wishes.map(e=>{
            const index=e.source===BEFORE_DEPARTURE ? BEFORE_DEPARTURE : e.source.stopIndex;
            const child=letters.find(row=>row.charId===letter.charId && row.amendmentOrigin?.id===letter.id &&
                row.amendmentOrigin.digest===letter.approvedPlan!.digest && row.amendmentOrigin.stopIndex===index);
            return <div key={e.key}><p>{e.text}</p>
                {child ? <button className="voyage-link" disabled={busy} onClick={()=>onOpen(child)}>
                    {child.journey && !child.journey.registrationPending ? '已接续' : child.approvedPlan ? '等待接续' :
                    child.reviewHistory?.length ? '查看回信' : '已寄出，查看进度'}</button>
                : <button disabled={busy} className="voyage-link" onClick={()=>void run(async()=>onOpen(await openTravelWish(letter,e.source)))}>
                    寄给 Dot <PaperPlaneTilt size={15}/></button>}
            </div>;
        })}
        {error && <p role="alert" className="voyage-error">{error}</p>}
    </section>;
}
