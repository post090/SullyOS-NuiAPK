import {voyageStationByIndex} from '../../utils/voyage/route';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, BookOpen, CaretDown, ImageSquare, MapPin, Suitcase } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import type { CharacterProfile } from '../../types';
import type { TravelInvitation } from '../../utils/voyage/letter';
import type { VoyageExperience } from '../../utils/voyage/journalTypes';
import { keptPhotos } from '../../utils/voyage/journalPhotos';
import { JourneyPhoto, PhotoCredit } from './JourneyPhoto';
import VoyageSpot from './VoyageSpot';
import './VoyageJournal.css';
import VoyageUpcoming from './VoyageUpcoming';

export const journeyLabels = {
    scheduled: '等候启程', traveling: '正在路上', completed: '已归来', cancelled: '行程已收起',
} as const;
const actionLabels = { visit: '到访', stay: '多待一会儿', rest: '休息', skip: '跳过' } as const;

function JournalEntry({ entry, letter, selected }: { entry: VoyageExperience; letter: TravelInvitation; selected: boolean }) {
    const ref = useRef<HTMLElement>(null);
    const itinerary = letter.approvedPlan?.content.itinerary;
    const stop = itinerary && voyageStationByIndex(itinerary,entry.stopIndex);
    const photos = keptPhotos(entry);
    const purchase = entry.purchase;
    const { addToast } = useOS();
    useEffect(() => {
        if (!selected || !ref.current) return;
        ref.current.focus({ preventScroll: true });
        ref.current.scrollIntoView?.({ block: 'center' });
    }, [selected]);
    return <article className="voyage-journal-entry" ref={ref} tabIndex={-1} data-current={selected || undefined}>
        <header><small><time dateTime={new Date(entry.scheduledAt).toISOString()}>{entry.localDate}　{new Intl.DateTimeFormat('zh-CN', {timeZone: letter.approvedPlan?.travelDates?.timeZone, hour:'2-digit',minute:'2-digit',hour12:false}).format(entry.scheduledAt)}</time>
            <span>{actionLabels[entry.action]}{entry.delayMinutes ? ' ' + entry.delayMinutes + ' 分钟' : ''}</span></small><h3><MapPin size={17} weight="light" aria-hidden="true"/>{entry.place}</h3></header>
        {entry.reply && <blockquote>{entry.reply}</blockquote>}
        {entry.action !== 'skip' && stop?.scene && <details><summary>当时的现场 <CaretDown size={15}/></summary><p>{stop.scene}</p></details>}
        {entry.changeRequest && <p className="voyage-entry-change">想调整的安排　{entry.changeRequest}</p>}
        {photos.map(({ photo, photoRef }) => <figure key={photo.imageUrl}><JourneyPhoto photo={photo} photoRef={photoRef}/>
            <figcaption>{photo.caption} <PhotoCredit photo={photo}/></figcaption></figure>)}
        {entry.share && <div className="voyage-mail-copy"><small>{entry.share.kind === 'photo' ? '寄出的照片' : '寄出的明信片'}</small><p>{entry.share.caption}</p></div>}
        {purchase && <dl className="voyage-receipt"><dt>{purchase.souvenir ? '带回的纪念品' : '旅途消费'}</dt><dd>{purchase.name}</dd>
            <dt>当地价格</dt><dd>{purchase.currency} {purchase.amount}</dd>
            {purchase.converted !== undefined && <><dt>钱包折算</dt><dd>{purchase.walletCurrency} {purchase.converted}</dd></>}
            {purchase.rateDate && <><dt>当时汇率</dt><dd>{purchase.exchangeRate}（{purchase.rateDate}）</dd></>}
            <dt>实际扣款</dt><dd>{purchase.charged === 0 && !letter.proposal ? '0（赠礼减免）' : [purchase.walletCurrency,purchase.charged].filter(v => v !== undefined).join(' ')}</dd></dl>}
        {purchase?.souvenir && (purchase.storage === 'home' ? <small>已放入栖居</small>
            : <button type="button" className="voyage-link" onClick={async () => {
                try {
                    const {receiveVoyageSouvenirs} = await import('../../utils/voyage/souvenirs');
                    await receiveVoyageSouvenirs(letter.charId,{letterId:letter.id,experienceId:entry.id});
                } catch (cause) { addToast(cause instanceof Error ? cause.message : '纪念品暂时未能放入栖居。','info'); }
            }}><Suitcase size={15}/>收进栖居</button>)}
    </article>;
}

export function VoyageJournal({ letter, actor, experienceId, onAlbum }: {
    letter: TravelInvitation; actor: CharacterProfile; experienceId?: string; onAlbum: () => void;
}) {
    const { userProfile, apiConfig } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const pending = useRef(false);
    const journey = letter.journey;
    const [syncNotice,setSyncNotice]=useState('');
    const luggage=journey?.experiences.filter(e=>e.purchase?.souvenir && e.purchase.storage!=='home').map(e=>e.id).join(',');
    useEffect(()=>{
        if (!luggage || journey?.detached) return;
        let live=true;
        void (async()=>{
            const {receiveVoyageSouvenirs}=await import('../../utils/voyage/souvenirs');
            for (const experienceId of luggage.split(',')) {
                if (!live) return;
                await receiveVoyageSouvenirs(letter.charId,{letterId:letter.id,experienceId});
            }
        })().catch(e=>{ if (live) setError(e.message); });
        return ()=>{live=false;};
    },[luggage,letter.charId,letter.id,journey?.detached]);
    const plan = letter.approvedPlan;
    const entries = journey?.experiences ?? [];
    if (!plan) return null;
    const awaitingReceipt = !journey?.detached && !!journey?.registrationPending;
    const active = !journey?.detached && !awaitingReceipt && (journey?.status === 'scheduled' || journey?.status === 'traveling');
    const stopCount = plan.content.itinerary?.stops.length ?? 0;
    const primary = letter.continuedBy ? '已接续，原手帐已保留' : journey?.detached ? '珍藏的手帐' : awaitingReceipt ? '等待启程回执' : journey ? journeyLabels[journey.status] : '出发前';
    const hasPhotos = entries.some(e => keptPhotos(e).length > 0);
    async function change(start: boolean) {
        if (pending.current) return;
        pending.current = true;
        try {
            const reroute = !!letter.amendmentOrigin;
            const disclosure = '把行程、角色资料和对话 API 配置交给你的主动消息服务。锁屏后，到站时仍会使用你的 API 额度。';
            if (!start || (!reroute && !letter.journeyConsent)) {
                const ok = await requestConfirm(start
                    ? { title: '安排这次出发？', confirmText: '安排出发', variant: 'info', message: disclosure }
                    : { title: '收起这趟行程？', confirmText: '收起行程', variant: 'warning',
                        message: '之后的站点将停止执行，已经留下的回信、照片和足迹仍可翻阅。' });
                if (!ok) return;
            }
            setError(''); setBusy(true);
            const { registerJourney, cancelJourney } = await import('../../utils/voyage/cloudJourney');
            if (start && reroute) {
                const {arrangeAmendment} = await import('../../utils/voyage/changeover');
                await arrangeAmendment(letter,actor,userProfile,apiConfig,true);
            }
            else if (start) await registerJourney(letter, actor, userProfile, apiConfig);
            else await cancelJourney(letter);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '旅行服务暂时连不上，请重试。');
        } finally { pending.current = false; setBusy(false); }
    }
    return <div className="voyage-journal">
        <header className="voyage-book-title voyage-journal-title"><VoyageSpot subject={journey?.status === 'traveling' ? 'pin' : 'notebook'} className="voyage-journal-sticker"/>
            <div><small>{primary}</small><h2>{plan.content.destination}</h2>
                {plan.travelDates && <p><time>{plan.travelDates.startDate}</time> 至 <time>{plan.travelDates.endDate}</time></p>}</div>
        </header>
        {!letter.journeyReviewsAmendment && !journey && (plan.travelDates && stopCount ? <button className="voyage-primary" disabled={busy} onClick={() => void change(true)}>{letter.amendmentOrigin ? '同步已确认的新行程' : awaitingReceipt ? '再确认一次出发安排' : '安排出发'} <ArrowRight size={16}/></button>
            : <p className="voyage-muted">这份历史行程缺少已确认的旅行日期或分站资料，仅供翻阅。</p>)}
        {(active || awaitingReceipt) && <div className="voyage-tools">
            <button type="button" disabled={busy} onClick={async()=>{
                setBusy(true); setError(''); setSyncNotice('');
                try {
                    const {recoverJourney}=await import('../../utils/voyage/catchUp');
                    await recoverJourney(letter);
                    if (awaitingReceipt) {
                        const {registerJourney}=await import('../../utils/voyage/cloudJourney');
                        await registerJourney(letter,actor,userProfile,apiConfig);
                    }
                    setSyncNotice('手帐已同步');
                } catch (e) {setError((e as Error).message);}
                finally {setBusy(false);}
            }}>继续同步</button>
            {syncNotice && <small role="status">{syncNotice}</small>}
        </div>}
        {journey && !awaitingReceipt && <>
            <div className="voyage-journal-progress"><MapPin size={17}/><span>{entries.length ? '已记录 ' + entries.length + ' 个站点' : '尚未收到到站回信'}</span>
                {hasPhotos && <button className="voyage-link" onClick={onAlbum}><ImageSquare size={17}/>旅行相册</button>}</div>
            {experienceId && !entries.some(e => e.id === experienceId) && <p role="status" className="voyage-muted">这页旅行记录暂未同步到本机。</p>}
            {entries.map(e => <JournalEntry key={e.id} entry={e} letter={letter} selected={e.id === experienceId}/>)}
            {active && <VoyageUpcoming letter={letter}/>}
            {journey.status === 'completed' && journey.returnReply && <section className="voyage-return-note"><h3><BookOpen size={18}/>返程手记</h3><p>{journey.returnReply}</p></section>}
        </>}
        {(active || awaitingReceipt) && <button type="button" className="voyage-link voyage-stop-journey" disabled={busy} onClick={() => void change(false)}>收起这趟行程</button>}
        {error && <p className="voyage-error" role="alert">{error}</p>}
        {busy && <p className="voyage-muted" role="status">正在同步…</p>}
        {confirmDialog}
    </div>;
}
