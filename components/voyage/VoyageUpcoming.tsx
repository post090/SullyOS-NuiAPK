import {voyageStationByIndex} from '../../utils/voyage/route';
import React, { useRef, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import type { TravelInvitation } from '../../utils/voyage/letter';
import { VoyageNeedsPlanning, reviseVoyageStop, scheduledVoyageStops } from '../../utils/voyage/life';

export default function VoyageUpcoming({ letter }: { letter: TravelInvitation }) {
    const itinerary = letter.approvedPlan?.content.itinerary;
    const [editing, setEditing] = useState<number>();
    const [proposal,setProposal]=useState('');
    const [notice,setNotice]=useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const working = useRef(false);
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    if (!itinerary || !letter.approvedPlan?.travelDates || !letter.journey) return null;
    const recorded = new Set(letter.journey.experiences.map(e => e.stopIndex));
    const rows = scheduledVoyageStops(letter).filter(row => !recorded.has(row.stopIndex));
    if (!rows.length) return null;
    const time = new Intl.DateTimeFormat(undefined, { timeZone: itinerary.timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    async function submit(index: number, at: number, delta: number) {
        if (working.current) return;
        working.current = true; setError(''); setNotice(''); setProposal('');
        try {
            let update: { skip: true } | { scheduledAt: number };
            if (!delta) {
                if (!await requestConfirm({ title: '跳过这一站？', message: '跳过「' + voyageStationByIndex(itinerary!,index)?.place + '」后，将不再向角色发送本站现场。', confirmText: '跳过' })) return;
                update = { skip: true };
            } else {
                update = { scheduledAt: at + delta * 60000 };
            }
            setBusy(true);
            await reviseVoyageStop(letter, index, update);
            setEditing(undefined);
            setNotice(delta ? '已顺延 '+delta+' 分钟' : '已跳过这一站');
        } catch (cause) {
            if (cause instanceof VoyageNeedsPlanning) setProposal('想把'+time.format(at)+'的'+voyageStationByIndex(itinerary!,index)?.place+'顺延'+delta+'分钟，请核对接驳并保留其他站点。');
            setError(cause instanceof Error ? cause.message : '调整未保存，请重试。'); }
        finally { working.current = false; setBusy(false); }
    }
    return <details className="voyage-upcoming"><summary>接下来的安排 <CaretDown size={16}/></summary>
        <ul>{rows.map(row => <li key={row.stopIndex}>
            <div><span>{voyageStationByIndex(itinerary,row.stopIndex)?.place}</span><small>{row.skip ? '已跳过' : time.format(row.scheduledAt)}</small></div>
            {!row.skip && row.scheduledAt > Date.now() && (editing === row.stopIndex ? <>
                <div className="voyage-tools" role="group" aria-label="顺延分钟">
                    {[15,30,60].map(delta=><button type="button" key={delta} disabled={busy} onClick={()=>void submit(row.stopIndex,row.scheduledAt,delta)}>+{delta} 分钟</button>)}
                    <button type="button" disabled={busy} onClick={()=>{setEditing(undefined);setError('');setProposal('');}}>取消</button>
                </div>
                <button className="voyage-link" disabled={busy} onClick={() => void submit(row.stopIndex, row.scheduledAt, 0)}>跳过这一站</button>
            </> : <button className="voyage-link" disabled={busy} onClick={() => { setProposal(''); setNotice(''); setError(''); setEditing(row.stopIndex); }}>调整</button>)}
        </li>)}</ul>
        {error && <p className="voyage-error" role="alert">{error}</p>}
        {proposal && <button className="voyage-secondary" disabled={busy} onClick={async()=>{
            if (working.current) return;
            working.current=true; setBusy(true); setError('');
            try {
                const {requestVoyageScheduleWish}=await import('../../utils/voyage/wishes');
                setNotice(await requestVoyageScheduleWish(letter,proposal,Date.now()));
                setProposal(''); setEditing(undefined);
            } catch (e) { setError((e as Error).message); }
            finally { working.current=false; setBusy(false); }
        }}>{letter.sendTravelWishes?'请 Dot 重排接驳':'写入旅途心愿'}</button>}
        {notice && <p role="status" className="voyage-muted">{notice}</p>}
        {confirmDialog}
    </details>;
}
