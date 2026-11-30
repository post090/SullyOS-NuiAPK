import {voyageStationByIndex} from '../../utils/voyage/route';
import React, { useRef, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import type { TravelInvitation } from '../../utils/voyage/letter';
import { reviseVoyageStop, scheduledVoyageStops } from '../../utils/voyage/life';

export default function VoyageUpcoming({ letter }: { letter: TravelInvitation }) {
    const itinerary = letter.approvedPlan?.content.itinerary;
    const [editing, setEditing] = useState<number>();
    const [minutes, setMinutes] = useState('15');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const working = useRef(false);
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    if (!itinerary || !letter.approvedPlan?.travelDates || !letter.journey) return null;
    const recorded = new Set(letter.journey.experiences.map(e => e.stopIndex));
    const rows = scheduledVoyageStops(letter).filter(row => !recorded.has(row.stopIndex));
    if (!rows.length) return null;
    const time = new Intl.DateTimeFormat(undefined, { timeZone: itinerary.timeZone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    async function submit(index: number, at: number, skip: boolean) {
        if (working.current) return;
        working.current = true; setError('');
        try {
            let update: { skip: true } | { scheduledAt: number };
            if (skip) {
                if (!await requestConfirm({ title: '跳过这一站？', message: '跳过「' + voyageStationByIndex(itinerary!,index)?.place + '」后，将不再向角色发送本站现场。', confirmText: '跳过' })) return;
                update = { skip: true };
            } else {
                const delta = Number(minutes);
                if (!Number.isSafeInteger(delta) || delta <= 0) throw new Error('请填写顺延的分钟数。');
                update = { scheduledAt: at + delta * 60000 };
            }
            setBusy(true);
            await reviseVoyageStop(letter, index, update);
            setEditing(undefined);
        } catch (cause) { setError(cause instanceof Error ? cause.message : '调整未保存，请重试。'); }
        finally { working.current = false; setBusy(false); }
    }
    return <details className="voyage-upcoming"><summary>接下来的安排 <CaretDown size={16}/></summary>
        <ul>{rows.map(row => <li key={row.stopIndex}>
            <div><span>{voyageStationByIndex(itinerary,row.stopIndex)?.place}</span><small>{row.skip ? '已跳过' : time.format(row.scheduledAt)}</small></div>
            {!row.skip && row.scheduledAt > Date.now() && (editing === row.stopIndex ? <>
                <form onSubmit={e => { e.preventDefault(); void submit(row.stopIndex, row.scheduledAt, false); }}>
                    <label>顺延 <input type="number" min="1" step="1" value={minutes} onChange={e => setMinutes(e.target.value)} required/> 分钟</label>
                    <button type="submit" disabled={busy}>顺延</button>
                    <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>取消</button>
                </form>
                <small>超出预留时间的安排，可在单聊和旅行者商量后请 Dot 改稿。</small>
                <button className="voyage-link" disabled={busy} onClick={() => void submit(row.stopIndex, row.scheduledAt, true)}>跳过这一站</button>
            </> : <button className="voyage-link" disabled={busy} onClick={() => { setMinutes('15'); setError(''); setEditing(row.stopIndex); }}>调整</button>)}
        </li>)}</ul>
        {error && <p className="voyage-error" role="alert">{error}</p>}
        {confirmDialog}
    </details>;
}
