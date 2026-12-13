import {scheduledVoyageStops} from '../utils/voyage/life';
import {voyageStationByIndex} from '../utils/voyage/route';
import {checkRevision,remainingStops} from '../utils/voyage/revisionStops';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import VoyageWishes from '../components/voyage/VoyageWishes';
import { CaretLeft, CaretRight, PaperPlaneTilt, PencilSimpleLine, SlidersHorizontal } from '@phosphor-icons/react';
import { AppID } from '../types';
import { useOS } from '../context/OSContext';
import { useLocalBackHandler } from '../hooks/useLocalBackHandler';
import { createLocalId } from '../utils/localId';
import { trackVoyageResult } from '../utils/voyage/analytics';
import { listInvitations, sendInvitation } from '../utils/voyage/invitations';
import { companionOptions, INVITATIONS_CHANGED, invitationBodyFor, invitationStatus, invitationTitle, readVoyageMood, type InvitationCompanion, type InvitationOccasion, type TravelInvitation } from '../utils/voyage/letter';
import { requestInvitationReply } from '../utils/voyage/reply';
import TokenImg from '../components/os/TokenImg';
import { VoyageInvitationPaper } from '../components/voyage/VoyageInvitation';
import VoyageSpot from '../components/voyage/VoyageSpot';
import { JourneyPhoto } from '../components/voyage/JourneyPhoto';
import { keptPhotos } from '../utils/voyage/journalPhotos';
import { journeyLabels, VoyageJournal } from '../components/voyage/VoyageJournal';
import JourneyConsent from '../components/voyage/JourneyConsent';
import VoyageParty from '../components/voyage/VoyageParty';
import VoyageReceipt, { VoyagePreviewButton } from '../components/voyage/VoyageReceipt';
import VoyagePlanning from './VoyagePlanning';
import { VoyageCharacterSettings, VoyageRecipientTicket } from './VoyageContextFields';
import { appShortcutLaunch, useAppShortcut, type ChatMessageAnchor } from '../utils/appShortcutLaunch';
import './voyage.css';

type Page = 'list' | 'compose' | 'letter' | 'planning' | 'context';
const sentDate = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

function ReplySticker({ value }: { value: unknown }) {
    const mood = readVoyageMood(value);
    if (!mood) return null;
    const subject = { '期待':'balloon', '好奇':'compass', '慢悠悠':'sailboat', '想静静':'notebook', '有点累':'suitcase', '忐忑':'plane' } as const;
    return <span className="voyage-mood" data-mood={mood} role="img" aria-label={'回信心情贴纸 ' + mood}>
        <VoyageSpot subject={subject[mood]}/><span>{mood}</span>
    </span>;
}

function nextVisit(item:TravelInvitation) {
    const route=item.approvedPlan?.content.itinerary;
    const journal=item.journey;
    if (!route || !journal || journal.detached || !['scheduled','traveling'].includes(journal.status)) return;
    const done=new Set(journal.experiences.map(e=>e.stopIndex));
    const rows=scheduledVoyageStops(item).filter(row=>!row.skip && !done.has(row.stopIndex));
    if (!rows.length) return '等待返程手记';
    const first=rows[0];
    const station=voyageStationByIndex(route,first.stopIndex)!;
    const date=new Intl.DateTimeFormat('zh-CN',{timeZone:route.timeZone,month:'numeric',day:'numeric'});
    const time=new Intl.DateTimeFormat('zh-CN',{timeZone:route.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const days=new Set(rows.map(row=>date.format(row.scheduledAt))).size;
    return date.format(first.scheduledAt)+' '+time.format(first.scheduledAt)+'　'+(station.reviewLabel || station.place)+'　余 '+days+' 天';
}

function RevisionHistory({item,original,open}:{item:TravelInvitation;original:TravelInvitation;open:()=>void}) {
    const route=original.approvedPlan!.content.itinerary;
    const plan=item.approvedPlan;
    let changes='', issue='';
    if (route && plan?.content.itinerary) {
        try {
            changes=checkRevision(remainingStops(route,item.amendmentOrigin!.stopIndex,original.journey?.experiences ?? []),
                plan.content.itinerary.stops,plan.content.revisionStops);
        } catch (e) { issue=(e as Error).message; }
    }
    return <details className="voyage-upcoming"><summary>变更记录 <CaretRight size={15}/></summary>
        {plan?.content.revisionBrief && <p>{plan.content.revisionBrief}</p>}
        {changes && <p className="voyage-letter-text">{changes}</p>}
        {issue && <p className="voyage-error">{issue}</p>}
        <button className="voyage-link" onClick={open}>查看原手帐</button>
    </details>;
}

export default function VoyageApp() {
    const { characters, theme, userProfile, apiConfig, activeCharacterId, setActiveCharacterId, openApp, closeApp } = useOS();
    const [page, setPage] = useState<Page>('list');
    const [syncIssues,setSyncIssues]=useState(new Map<string,string>());
    useEffect(()=>{
        const report=(event:Event)=>setSyncIssues((event as CustomEvent<Map<string,string>>).detail);
        window.addEventListener('voyage-sync-result',report);
        return ()=>window.removeEventListener('voyage-sync-result',report);
    },[]);
    const [letters, setLetters] = useState<TravelInvitation[]>([]);
    const [selected, select] = useState('');
    const [chatOrigin,setChatOrigin] = useState<ChatMessageAnchor>();
    const [experienceId, setExperienceId] = useState<string>();
    const [recipient, setRecipient] = useState('');
    const [occasion, setOccasion] = useState<InvitationOccasion>('gift');
    const [companion, setCompanion] = useState<InvitationCompanion>('recipient');
    const [note, setNote] = useState('');
    const [consent, setConsent] = useState(false);
    const [wishes,setWishes]=useState(true);
    const [vision, setVision] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [reload, refresh] = useState(0);
    const pageBody = useRef<HTMLElement>(null);
    const turnDirection = useRef(0);
    const draftId = useRef('');
    const working = useRef(false);
    const alive = useRef(false);
    const controller = useRef<AbortController>();
    const letter = letters.find(item => item.id === selected);
    const original=letter?.amendmentOrigin && letters.find(row=>row.id===letter.amendmentOrigin!.id && row.charId===letter.charId && row.approvedPlan?.digest===letter.amendmentOrigin!.digest);
    const continued=new Set(letters.filter(item=>item.amendmentOrigin && item.approvedPlan && letters.some(parent=>parent.id===item.amendmentOrigin!.id &&
        parent.charId===item.charId && parent.continuedBy?.letterId===item.id && parent.continuedBy.digest===item.approvedPlan!.digest)).map(item=>item.amendmentOrigin!.id));
    const reviewed = letter?.approvedPlan && letter.reviewHistory?.filter(r => r.digest === letter.approvedPlan?.digest && r.version === letter.approvedPlan?.version).at(-1);
    const LetterPages = letter?.journey ? 'details' : 'section';
    const actor = characters.find(c => c.id === (letter?.charId || recipient)) ?? (page === 'context' ? characters[0] : undefined);

    function turnPage(next: Page, direction = 1) {
        if (next === page) return;
        turnDirection.current = direction;
        setPage(next);
    }
    useLayoutEffect(() => {
        const direction = turnDirection.current;
        turnDirection.current = 0;
        if (!direction || !window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
        const turn = pageBody.current?.animate?.([
            { transform: `translateX(${direction * 6}px)` }, { transform: 'translateX(0)' },
        ], { duration: 220, easing: 'ease-out' });
        return () => turn?.cancel();
    }, [page]);

    useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; controller.current?.abort(); };
    }, []);
    useEffect(() => {
        let current = true;
        const changed = () => refresh(n => n + 1);
        window.addEventListener(INVITATIONS_CHANGED, changed);
        listInvitations().catch(()=>listInvitations()).then(items => { if (current) { setLetters(items); setLoaded(true); } })
            .catch(() => { if (current) { setError('邀请暂时读不到，请重试。'); setLoaded(false); } });
        return () => { current = false; window.removeEventListener(INVITATIONS_CHANGED, changed); };
    }, [reload]);

    function returnToMessage(origin:ChatMessageAnchor) {
        appShortcutLaunch.request({appId:AppID.Chat,characterId:origin.characterId,returnToChat:origin});
        setActiveCharacterId(origin.characterId);
        openApp(AppID.Chat);
    }
    function back() {
        if (working.current && !controller.current) return true;
        if (working.current && controller.current) controller.current.abort();
        if (page === 'planning') { turnPage('letter', -1); setError(''); return true; }
        if (page === 'letter' && chatOrigin) { returnToMessage(chatOrigin); return true; }
        if (page === 'list') return false;
        turnPage('list', -1); setError(''); return true;
    }
    useLocalBackHandler(back, 30);
    useAppShortcut(AppID.Voyage, async (intent, isCurrent) => {
        if (!intent.resourceId) return;
        try {
            const items = await listInvitations();
            if (!isCurrent()) return;
            const target = items.find(item => item.id === intent.resourceId && item.charId === intent.characterId);
            if (target && characters.some(c => c.id === target.charId)) {
                setChatOrigin(intent.returnToChat?.characterId === target.charId ? intent.returnToChat : undefined);
                show(target, intent.entryId, 0);
            }
            else setError('这封邀请已不在当前用户空间。');
        } catch { if (isCurrent()) setError('邀请暂时读不到，请重试。'); }
    });
    function compose() {
        draftId.current = createLocalId(); select('');
        setRecipient(characters.find(c => c.id === activeCharacterId)?.id || characters[0]?.id || '');
        setNote(''); setConsent(false); setVision(false); setWishes(true); setOccasion('gift'); setCompanion('recipient'); setError(''); turnPage('compose');
    }
    function show(item: TravelInvitation, entryId?: string, direction = 1) {
        setLetters(items => [item, ...items.filter(r => r.id !== item.id)].sort((a, b) => b.sentAt - a.sentAt));
        setExperienceId(entryId); select(item.id); setError(''); turnPage('letter', direction);
    }
    async function run(action: 'send' | 'reply') {
        if (working.current || !actor) return;
        working.current = true; setBusy(true); setError('');
        try {
            let target=letter;
            if (action === 'send') {
                const sent = await sendInvitation(draftId.current, actor.id, occasion, note, companion, consent, vision,wishes);
                trackVoyageResult(action, true);
                if (!alive.current) return;
                show(sent);
                if (sent.reply) return;
                target=sent; action='reply';
            }
            if (target) {
                controller.current = new AbortController();
                const answered = await requestInvitationReply(target, actor, userProfile, apiConfig, controller.current.signal);
                trackVoyageResult(action, true);
                if (alive.current && !controller.current.signal.aborted) show(answered);
            }
        } catch (cause) {
            if (alive.current && !controller.current?.signal.aborted) {
                setError(cause instanceof Error ? cause.message : '暂时未能完成，请重试。');
                trackVoyageResult(action, false);
            }
        } finally { controller.current = undefined; working.current = false; if (alive.current) setBusy(false); }
    }

    return <div className={`voyage-app ${theme.darkMode ? 'voyage-dark' : ''}`}>
        <header className="voyage-bar" data-statusbar-tone={theme.darkMode ? 'light' : undefined}><button aria-label="返回" onClick={() => { if (!back()) closeApp(); }}><CaretLeft size={22}/></button>
            <h1>{{ list: '旅迹', compose: '写邀请', letter: letter?.approvedPlan ? '旅途手帐' : letter?.amendmentOrigin ? '旅途心愿' : '邀请详情',
                planning: letter?.approvedPlan ? '行程册' : '旅行策划', context: '策划资料' }[page]}</h1>
            {page === 'list' && characters.length > 0 && <button aria-label="写旅行邀请" onClick={compose}><PencilSimpleLine size={22}/></button>}
        </header>
        <main className="voyage-body" ref={pageBody}>
            {page === 'list' && <>
                <section className="voyage-gift voyage-stationery"><VoyageSpot subject="suitcase" className="voyage-postage"/>
                    <h2>旅行邀请</h2><button className="voyage-primary" disabled={!characters.length} onClick={compose}>写一封邀请 <PaperPlaneTilt size={16}/></button>
                </section>
                {characters.length > 0 && <button className="voyage-row" onClick={() => {
                    select(''); setRecipient(characters.find(c => c.id === activeCharacterId)?.id || characters[0].id);
                    setError(''); turnPage('context');
                }}><SlidersHorizontal size={22}/><span>策划资料</span><CaretRight size={16}/></button>}
                {!characters.length && <button className="voyage-link" onClick={() => openApp(AppID.Character)}>去神经链接添加角色</button>}
                <h3>旅行往来</h3>
                {letters.filter(item => !continued.has(item.id) && characters.some(c => c.id === item.charId)).map(item => {
                    const c = characters.find(c => c.id === item.charId)!;
                    const destination = item.approvedPlan?.content.destination;
                    const upcoming=nextVisit(item);
                    const cover = item.journey?.status === 'traveling' ? item.journey.experiences.at(-1) : undefined;
                    const photo = cover && keptPhotos(cover)[0];
                    return <button className="voyage-row" key={item.id} onClick={() => show(item)}>
                        {photo && <span className="voyage-row-photo"><JourneyPhoto photo={photo.photo} photoRef={photo.photoRef}/></span>}
                        {!photo && <TokenImg value={c.avatar} alt="" className="voyage-avatar"/>}<span className="voyage-row-label"><strong>{c.name}</strong>{destination && <span>{destination}</span>}{upcoming && <small className="voyage-meta">{upcoming}</small>}<small className="voyage-meta"><span>{item.amendmentOrigin ? '旅途心愿' : item.partyOrigin ? '同行邀请' : item.proposal ? '旅行申请' : invitationTitle(item.occasion)}</span><span>{sentDate(item.sentAt)}</span></small></span>
                        <em>{item.journey?.detached ? '珍藏的手帐' : item.journey?.registrationPending ? '等待启程回执' : item.journey ? journeyLabels[item.journey.status] : invitationStatus(item)}</em><CaretRight size={15}/></button>;
                })}
                {loaded && !letters.some(item => characters.some(c => c.id === item.charId)) && <p className="voyage-muted">还没有送出的邀请</p>}
                {!loaded && !error && <p className="voyage-muted" role="status">正在读信…</p>}
            </>}
            {page === 'context' && (actor ? <>
                <VoyageRecipientTicket characters={characters} actor={actor} onSelect={setRecipient}/>
                <VoyageCharacterSettings key={actor.id} actor={actor}/>
            </> : <button className="voyage-link" onClick={() => openApp(AppID.Character)}>去神经链接添加角色</button>)}
            {page === 'compose' && <>
                <label className="voyage-field voyage-recipient">收件人<span>{actor && <TokenImg value={actor.avatar} alt="" className="voyage-avatar"/>}
                    <select disabled={busy} value={recipient} onChange={e => {
                        setRecipient(e.target.value);
                        draftId.current = createLocalId();
                        setConsent(false);
                        setVision(false);
                        setWishes(false);
                        setError('');
                    }}>{characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></span></label>
                <div className="voyage-switch" aria-label="邀请类型">{(['gift', 'birthday'] as const).map(kind => <button key={kind} aria-pressed={occasion === kind} onClick={() => setOccasion(kind)}>{kind === 'gift' ? '旅行赠礼' : '生日赠礼'}</button>)}</div>
                <fieldset className="voyage-companions"><legend>我是否同行</legend>
                    <div className="voyage-switch">{companionOptions.map(({ value, label }) => <button key={value} type="button" aria-pressed={companion === value} onClick={() => setCompanion(value)}>{label}</button>)}</div>
                </fieldset>
                <VoyageInvitationPaper occasion={occasion} recipient={actor?.name || '收件人'}
                    footer={<label className="voyage-field">你的留言<textarea value={note} maxLength={600} rows={4} placeholder="想写给对方的话" onChange={e => setNote(e.target.value)}/></label>}>
                    <p>{invitationBodyFor(companion)}</p>
                </VoyageInvitationPaper>
                <JourneyConsent name={actor?.name} checked={consent} onChange={setConsent} vision={vision} onVision={setVision} disabled={busy}/>
                <label className="voyage-journey-consent"><input type="checkbox" checked={wishes} onChange={event=>setWishes(event.target.checked)} disabled={busy}/>
                    <span><strong>途中请 Dot 协助改稿</strong><small>连接后寄出心愿和已走路线</small></span></label>
                <button className="voyage-primary" disabled={busy || !actor} onClick={() => void run('send')}>{busy ? '正在送出…' : '送出邀请'} <PaperPlaneTilt size={17}/></button>
            </>}
            {page === 'letter' && letter && <>
                {syncIssues.has(letter.id) && <div className="voyage-error" role="alert">{syncIssues.get(letter.id)}
                    <button className="voyage-link" disabled={busy} onClick={async()=>{
                        setBusy(true);
                        try {const {catchUpJourneys}=await import('../utils/voyage/catchUp'); await catchUpJourneys(characters,userProfile,apiConfig);}
                        catch (e) {setError((e as Error).message);}
                        finally {setBusy(false);}
                    }}>重试同步</button></div>}
                {original && <RevisionHistory item={letter} original={original} open={()=>show(original)}/>}
                {letter.approvedPlan && actor && <VoyageJournal key={letter.id} letter={letter} actor={actor} experienceId={experienceId} onAlbum={() => {
                    appShortcutLaunch.request({ appId: AppID.Gallery, characterId: actor.id, entryId: 'voyage', resourceId: letter.id });
                    openApp(AppID.Gallery);
                }}/>}
                {actor && <VoyageParty key={'party/' + letter.id} letter={letter} actor={actor} letters={letters}/>}
                {!!letter.reviewHistory?.length && <section className="voyage-review-trail" aria-label="行程往来">
                    {letter.reviewHistory.map((receipt,i) => <VoyageReceipt key={receipt.digest + '/' + i} kind={receipt.kind}
                        name={actor?.name} text={receipt.text} target={{letterId:letter.id,charId:letter.charId,version:receipt.version,digest:receipt.digest,reading:receipt.reading}}/>)}
                </section>}
                <VoyageWishes letters={letters} key={'wishes/'+letter.id} letter={letter} onOpen={show}/>
                {letter.continuedBy && <button className="voyage-link" onClick={() => {
                    const target = letters.find(item => item.charId === letter.charId && item.id === letter.continuedBy?.letterId && item.amendmentOrigin?.id === letter.id);
                    if (target) show(target); else setError('后续手帐暂时读不到。');
                }}>翻到接下来的行程 <CaretRight size={16}/></button>}
                {letter.partyOrigin || letter.proposal || letter.amendmentOrigin ? <section className="voyage-paper"><h2>{letter.amendmentOrigin ? '旅途心愿' : letter.partyOrigin ? '同行邀请' : '旅行申请'}</h2>
                    {letter.partyOrigin && <p>{letter.partyOrigin.hostName}邀请{actor?.name}一起旅行</p>}
                    <p className="voyage-letter-text">{letter.note}</p>
                    {letter.amendmentOrigin && <button className="voyage-link" onClick={() => {
                        const origin = letter.amendmentOrigin!;
                        const original = letters.find(item => item.id === origin.id && item.charId === letter.charId && item.approvedPlan?.digest === origin.digest);
                        if (original) show(original,original.journey?.experiences.find(e => e.stopIndex === origin.stopIndex)?.id); else setError('原来的旅途手帐暂时读不到。');
                    }}>回到心愿的那一页 <CaretRight size={16}/></button>}
                    {letter.proposal && <p>旅行预算　{letter.proposal.currency} {letter.proposal.budget}</p>}
                    {letter.partyOrigin && <>{letter.reply && <p className="voyage-letter-text">{letter.reply.text}</p>}
                        <button className="voyage-link" onClick={() => {
                            const original = letters.find(item => item.id === letter.partyOrigin?.id && item.charId === letter.partyOrigin.charId);
                            if (original) show(original); else setError('这份同行邀请的原信暂时读不到。');
                        }}>查看同行安排 <CaretRight size={16}/></button></>}
                </section> : <LetterPages className="voyage-original-letter">
                    {letter.journey && <summary>原来的邀请与回信</summary>}
                    <VoyageInvitationPaper occasion={letter.occasion} recipient={actor?.name || '收件人'}
                    footer={<p className="voyage-muted voyage-meta"><span>旅费全免</span>{letter.approvedPlan?.travelDates
                        ? <span>{letter.approvedPlan.travelDates.startDate} 至 {letter.approvedPlan.travelDates.endDate}</span>
                        : !letter.approvedPlan && <span>出发日待定</span>}</p>}>
                    <small className="voyage-meta"><span>{sentDate(letter.sentAt)}</span><span>{invitationStatus(letter)}</span></small>
                    <p>{invitationBodyFor(letter.companion)}</p>
                    {letter.note && <p className="voyage-invite-note">{letter.note}</p>}
                </VoyageInvitationPaper>
                {letter.reply ? <section className="voyage-invitation-reply"><VoyageReceipt kind={letter.reply.decision} name={actor?.name} text={letter.reply.text}/>
                    <ReplySticker value={letter.reply.moodSticker}/></section>
                    : <button className="voyage-primary" disabled={busy || !actor} onClick={() => void run('reply')}>{busy ? '正在等回信…' : '请对方回信'}</button>}
                {letter.reply?.decision === 'later' && <button className="voyage-link" disabled={busy || !actor} onClick={() => void run('reply')}>{busy ? '正在等回信…' : '再问问对方'}</button>}
                </LetterPages>}
                {reviewed && <VoyagePreviewButton target={{letterId:letter.id,charId:letter.charId,version:reviewed.version,digest:reviewed.digest,reading:reviewed.reading}}/>}
                {letter.reply?.decision === 'accept' && (!letter.partyOrigin || letter.approvedPlan) && <button className={reviewed ? 'voyage-link' : 'voyage-primary'} onClick={() => turnPage('planning')}>{reviewed ? '策划往来' : letter.approvedPlan ? '查看行程' : '旅行策划'} <CaretRight size={16}/></button>}
                {actor && <button className="voyage-link" disabled={busy} onClick={() => {
                    if (chatOrigin && chatOrigin.characterId === actor.id) returnToMessage(chatOrigin);
                    else { setActiveCharacterId(actor.id); openApp(AppID.Chat); }
                }}>{chatOrigin?.characterId === actor.id ? '回到那条消息' : '去聊天'} <CaretRight size={15}/></button>}
            </>}
            {page === 'planning' && letter && actor && <VoyagePlanning key={letter.id} letter={letter} actor={actor} reviewAs={{ actor, user: userProfile, config: apiConfig }}/>}
            {error && <div role="alert" className="voyage-error">{error}{page === 'list' && <button onClick={() => { setError(''); refresh(n => n + 1); }}>重新读取</button>}</div>}
        </main>
    </div>;
}
