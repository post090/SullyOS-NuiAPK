import React, { useEffect, useRef, useState } from 'react';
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
import VoyagePlanning from './VoyagePlanning';
import { VoyageCharacterSettings, VoyageRecipientTicket } from './VoyageContextFields';
import { useAppShortcut } from '../utils/appShortcutLaunch';
import './voyage.css';

type Page = 'list' | 'compose' | 'letter' | 'planning' | 'context';
const sentDate = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

function ReplySticker({ value }: { value: unknown }) {
    const mood = readVoyageMood(value);
    if (!mood) return null;
    return <span className="voyage-mood" data-mood={mood} role="img" aria-label={'回信心情贴纸 ' + mood}>
        <span className="voyage-sticker" aria-hidden="true"/><span>{mood}</span>
    </span>;
}

export default function VoyageApp() {
    const { characters, theme, userProfile, apiConfig, activeCharacterId, setActiveCharacterId, openApp, closeApp } = useOS();
    const [page, setPage] = useState<Page>('list');
    const [letters, setLetters] = useState<TravelInvitation[]>([]);
    const [selected, select] = useState('');
    const [recipient, setRecipient] = useState('');
    const [occasion, setOccasion] = useState<InvitationOccasion>('gift');
    const [companion, setCompanion] = useState<InvitationCompanion>('recipient');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [loaded, setLoaded] = useState(false);
    const [reload, refresh] = useState(0);
    const draftId = useRef('');
    const working = useRef(false);
    const alive = useRef(false);
    const controller = useRef<AbortController>();
    const letter = letters.find(item => item.id === selected);
    const actor = characters.find(c => c.id === (letter?.charId || recipient)) ?? (page === 'context' ? characters[0] : undefined);

    useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; controller.current?.abort(); };
    }, []);
    useEffect(() => {
        let current = true;
        const changed = () => refresh(n => n + 1);
        window.addEventListener(INVITATIONS_CHANGED, changed);
        listInvitations().then(items => { if (current) { setLetters(items); setLoaded(true); } })
            .catch(() => { if (current) { setError('邀请暂时读不到，请重试。'); setLoaded(false); } });
        return () => { current = false; window.removeEventListener(INVITATIONS_CHANGED, changed); };
    }, [reload]);

    function back() {
        if (working.current && !controller.current) return true;
        if (working.current && controller.current) controller.current.abort();
        if (page === 'planning') { setPage('letter'); setError(''); return true; }
        if (page === 'list') return false;
        setPage('list'); setError(''); return true;
    }
    useLocalBackHandler(back, 30);
    useAppShortcut(AppID.Voyage, async (intent, isCurrent) => {
        if (!intent.resourceId) return;
        try {
            const items = await listInvitations();
            if (!isCurrent()) return;
            const target = items.find(item => item.id === intent.resourceId && item.charId === intent.characterId);
            if (target && characters.some(c => c.id === target.charId)) show(target);
            else setError('这封邀请已不在当前用户空间。');
        } catch { if (isCurrent()) setError('邀请暂时读不到，请重试。'); }
    });
    function compose() {
        draftId.current = createLocalId(); select('');
        setRecipient(characters.find(c => c.id === activeCharacterId)?.id || characters[0]?.id || '');
        setNote(''); setOccasion('gift'); setCompanion('recipient'); setError(''); setPage('compose');
    }
    function show(item: TravelInvitation) {
        setLetters(items => [item, ...items.filter(r => r.id !== item.id)].sort((a, b) => b.sentAt - a.sentAt));
        select(item.id); setError(''); setPage('letter');
    }
    async function run(action: 'send' | 'reply') {
        if (working.current || !actor) return;
        working.current = true; setBusy(true); setError('');
        try {
            if (action === 'send') {
                const sent = await sendInvitation(draftId.current, actor.id, occasion, note, companion);
                trackVoyageResult(action, true);
                if (alive.current) show(sent);
            } else if (letter) {
                controller.current = new AbortController();
                const answered = await requestInvitationReply(letter, actor, userProfile, apiConfig, controller.current.signal);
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
        <header className="voyage-bar"><button aria-label="返回" onClick={() => { if (!back()) closeApp(); }}><CaretLeft size={22}/></button>
            <h1>{{ list: '旅迹', compose: '写邀请', letter: letter?.approvedPlan ? '旅行手账' : '邀请详情',
                planning: letter?.approvedPlan ? '行程册' : '旅行策划', context: '策划资料' }[page]}</h1>
            {page === 'list' && characters.length > 0 && <button aria-label="写旅行邀请" onClick={compose}><PencilSimpleLine size={22}/></button>}
        </header>
        <main className="voyage-body">
            {page === 'list' && <>
                <section className="voyage-gift voyage-stationery"><span className="voyage-sticker voyage-postage" aria-hidden="true"/>
                    <h2>旅行邀请</h2><button className="voyage-primary" disabled={!characters.length} onClick={compose}>写一封邀请 <PaperPlaneTilt size={16}/></button>
                </section>
                {characters.length > 0 && <button className="voyage-row" onClick={() => {
                    select(''); setRecipient(characters.find(c => c.id === activeCharacterId)?.id || characters[0].id);
                    setError(''); setPage('context');
                }}><SlidersHorizontal size={22}/><span>策划资料</span><CaretRight size={16}/></button>}
                {!characters.length && <button className="voyage-link" onClick={() => openApp(AppID.Character)}>去神经链接添加角色</button>}
                <h3>已送出的邀请</h3>
                {letters.filter(item => characters.some(c => c.id === item.charId)).map(item => {
                    const c = characters.find(c => c.id === item.charId)!;
                    return <button className="voyage-row" key={item.id} onClick={() => show(item)}>
                        <TokenImg value={c.avatar} alt="" className="voyage-avatar"/><span><strong>{c.name}</strong><small className="voyage-meta"><span>{invitationTitle(item.occasion)}</span><span>{sentDate(item.sentAt)}</span></small></span>
                        <em>{invitationStatus(item)}</em><CaretRight size={15}/></button>;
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
                    <select value={recipient} onChange={e => setRecipient(e.target.value)}>{characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></span></label>
                <div className="voyage-switch" aria-label="邀请类型">{(['gift', 'birthday'] as const).map(kind => <button key={kind} aria-pressed={occasion === kind} onClick={() => setOccasion(kind)}>{kind === 'gift' ? '旅行赠礼' : '生日赠礼'}</button>)}</div>
                <fieldset className="voyage-companions"><legend>我是否同行</legend>
                    <div className="voyage-switch">{companionOptions.map(({ value, label }) => <button key={value} type="button" aria-pressed={companion === value} onClick={() => setCompanion(value)}>{label}</button>)}</div>
                </fieldset>
                <VoyageInvitationPaper occasion={occasion} recipient={actor?.name || '收件人'}
                    footer={<label className="voyage-field">你的留言<textarea value={note} maxLength={600} rows={4} placeholder="想写给对方的话" onChange={e => setNote(e.target.value)}/></label>}>
                    <p>{invitationBodyFor(companion)}</p>
                </VoyageInvitationPaper>
                <button className="voyage-primary" disabled={busy || !actor} onClick={() => void run('send')}>{busy ? '正在送出…' : '送出邀请'} <PaperPlaneTilt size={17}/></button>
            </>}
            {page === 'letter' && letter && <>
                {letter.approvedPlan && <header className="voyage-book-title"><small>出发前</small><h2>{letter.approvedPlan.content.destination}</h2></header>}
                <VoyageInvitationPaper occasion={letter.occasion} recipient={actor?.name || '收件人'}
                    footer={<p className="voyage-muted voyage-meta"><span>旅费全免</span>{letter.approvedPlan?.travelDates
                        ? <span>{letter.approvedPlan.travelDates.startDate} 至 {letter.approvedPlan.travelDates.endDate}</span>
                        : !letter.approvedPlan && <span>出发日待定</span>}</p>}>
                    <small className="voyage-meta"><span>{sentDate(letter.sentAt)}</span><span>{invitationStatus(letter)}</span></small>
                    <p>{invitationBodyFor(letter.companion)}</p>
                    {letter.note && <p className="voyage-invite-note">{letter.note}</p>}
                </VoyageInvitationPaper>
                {letter.reply ? <section className="voyage-answer voyage-reply-paper"><h3>{actor?.name}的回信</h3><p className="voyage-letter-text">{letter.reply.text}</p>
                    <ReplySticker value={letter.reply.moodSticker}/></section>
                    : <button className="voyage-primary" disabled={busy || !actor} onClick={() => void run('reply')}>{busy ? '正在等回信…' : '请对方回信'}</button>}
                {letter.reply?.decision === 'later' && <button className="voyage-link" disabled={busy || !actor} onClick={() => void run('reply')}>{busy ? '正在等回信…' : '再问问对方'}</button>}
                {letter.reply?.decision === 'accept' && <button className="voyage-primary" onClick={() => setPage('planning')}>{letter.approvedPlan ? '查看行程' : '旅行策划'} <CaretRight size={16}/></button>}
                {actor && <button className="voyage-link" disabled={busy} onClick={() => { setActiveCharacterId(actor.id); openApp(AppID.Chat); }}>去聊天 <CaretRight size={15}/></button>}
            </>}
            {page === 'planning' && letter && actor && <VoyagePlanning key={letter.id} letter={letter} actor={actor} reviewAs={{ actor, user: userProfile, config: apiConfig }}/>}
            {error && <div role="alert" className="voyage-error">{error}{page === 'list' && <button onClick={() => { setError(''); refresh(n => n + 1); }}>重新读取</button>}</div>}
        </main>
    </div>;
}
