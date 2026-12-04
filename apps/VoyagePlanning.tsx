import React, { useEffect, useRef, useState } from 'react';
import { ArrowsClockwise, Books, CaretDown, EnvelopeOpen, Info, PaperPlaneTilt, Stamp } from '@phosphor-icons/react';
import { trackVoyageResult } from '../utils/voyage/analytics';
import { askForPlannerReview, keepApprovedPlannerRow, onPlannerUpdate, rememberPlannerRow } from '../utils/voyage/planningInbox';
import { companionBrief, matchesTripDigest, type TravelInvitation, type TripDraft } from '../utils/voyage/letter';
import { allVoyageStops } from '../utils/voyage/itinerary';
import type { VoyageReviewer } from '../utils/voyage/characterReview';
import PlanPaper from '../components/voyage/VoyagePlanPaper';

import { fundingBrief } from '../utils/voyage/finance';
import { allowChatReview, forgetRejectedPairing, makeConnection, pairingAddress, PlannerPairingError, plannerHash, plannerRequestId, readConnection, readPlan, readPlannerStatus, rememberConnection, requireCharacterReview, reviewPlan, submitBrief, type PlannerConnection, type PlannerRequest } from '../utils/voyage/planner';
import type { CharacterProfile } from '../types';
import VoyageContextFields, { useVoyageContext } from './VoyageContextFields';
import JourneyConsent from '../components/voyage/JourneyConsent';

const stateLabels = { requested: '等待策划', draft: '等你审核', returned: '已退回修改', approved: '行程已批准',
    character_review:'等角色审阅', character_later:'角色想晚些决定', superseded:'已接上其他行程', declined:'角色已婉拒行程' };
type Operation = 'connect' | 'refresh' | 'submit' | 'approve' | 'return' | 'enableChat' | 'enableCharacter' | 'characterReview';
const reviewKey=(request:PlannerRequest)=>[request.id,request.draft?.version,request.state,request.characterReview?.feedback].join('/');

export default function VoyagePlanning({ letter, actor, reviewAs }: { letter: TravelInvitation; actor: Pick<CharacterProfile, 'id' | 'systemPrompt' | 'mountedWorldbooks'>; reviewAs?: VoyageReviewer }) {
    const [connection, setConnection] = useState(readConnection);
    const [address, setAddress] = useState(() => connection?.origin || pairingAddress());
    const [password, setPassword] = useState('');
    const [status, setStatus] = useState<Awaited<ReturnType<typeof readPlannerStatus>> | null>(null);
    const context = useVoyageContext(actor);
    const [request, setRequest] = useState<PlannerRequest | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [incompletePlan, setIncompletePlan] = useState<TripDraft | null>(null);
    const incomplete = !!letter.approvedPlan && incompletePlan === letter.approvedPlan;
    const [feedback, setFeedback] = useState('');
    const [returning, setReturning] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [sentForReread,setSentForReread]=useState('');
    const [savingConsent, setSavingConsent] = useState(false);
    const pending = useRef<AbortController | null>(null);
    const cachedConnection = useRef(connection);
    const attemptedReview = useRef('');
    const companion = [companionBrief(letter.companion), fundingBrief(letter)].filter(Boolean).join('\n');
    const idea = (letter.proposal ? letter.note : letter.reply?.text)?.trim() || '';
    const brief = [idea.slice(0, 2000 - companion.length - 2), companion].filter(Boolean).join('\n\n');

    async function run(op: Operation, supplied?: PlannerConnection, automatic = false) {
        if (pending.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        pending.current = controller;
        setBusy(true); setError('');
        let c: PlannerConnection | null = null;
        try {
            c = supplied ?? (op === 'connect' ? makeConnection(address, password) : connection);
            if (!c) throw new Error('请先连接旅行服务。');
            const [id, serviceHash] = await Promise.all([plannerRequestId(letter), plannerHash(c.origin)]);
            if (letter.planningServiceHash && letter.planningServiceHash !== serviceHash) throw new Error('请连接寄出这封简报时使用的旅行服务。');
            let row: PlannerRequest | null;
            if (op === 'refresh' || op === 'connect') {
                const service = await readPlannerStatus(c, signal);
                if (signal.aborted) return;
                if (op === 'connect') rememberConnection(c);
                setStatus(service); setConnection(c); cachedConnection.current = c; setPassword('');
                const remote = await readPlan(c, id, signal);
                if (signal.aborted) return;
                if (letter.approvedPlan && incomplete && (remote?.approvedDraft?.version !== letter.approvedPlan.version ||
                    remote.approvedDraft.digest !== letter.approvedPlan.digest)) throw new Error('服务中没有找到这份已批准的行程。');
                if (letter.pendingCharacterReview && remote) {
                    const { reconcileCharacterReceipt } = await import('../utils/voyage/characterReview');
                    await reconcileCharacterReceipt(c,remote,letter);
                    if (signal.aborted) return;
                }
                row = remote;
            } else if (op === 'submit') {
                if (!status?.requireCharacterReview) throw new Error('请先更新旅行服务，启用角色审稿，再提交简报。');
                const reference = await context.referenceForSubmission();
                if (signal.aborted) return;
                if (reference && !status?.characterReference) throw new Error('请更新旅行服务以发送角色资料，或选择只发送简报。');
                row = await submitBrief(c, id, brief, signal, reference, status?.chatReviewAvailable);
            } else if (op === 'enableChat') {
                row = await allowChatReview(c, id, signal);
            } else if (op === 'enableCharacter') {
                if (request?.state === 'draft' && (!request.draft?.content.itinerary || allVoyageStops(request.draft.content.itinerary).some(stop => !stop.visuals)))
                    throw new Error('这份旧稿缺少分站资料。请先退回 Dot 补稿，再启用角色审稿。');
                row = await requireCharacterReview(c, id, signal);
            } else if (op === 'characterReview') {
                if (!request || !reviewAs) throw new Error('请重新打开这封邀请，再请角色审稿。');
                row = await askForPlannerReview(c, serviceHash, request, letter, reviewAs, signal, !automatic);
                if (!automatic && letter.journeyReviewsAmendment) setSentForReread(reviewKey(request));
            } else {
                if (!request?.draft || request.state !== 'draft') throw new Error('请先刷新草稿。');
                row = await reviewPlan(c, id, request.draft, op, feedback, signal);
            }
            if (row) {
                await rememberPlannerRow(letter, serviceHash, row);
                const departureIssue = await keepApprovedPlannerRow(row, letter, reviewAs);
                if (departureIssue && !signal.aborted) setError(departureIssue);
            }
            if (signal.aborted) return;
            setRequest(row); setLoaded(true); setReturning(false); setFeedback('');
            if (op !== 'characterReview') trackVoyageResult(op, true);
        } catch (cause) {
            if (!signal.aborted) {
                if (cause instanceof PlannerPairingError && c) {
                    forgetRejectedPairing(c);
                    setAddress(c.origin); setPassword(''); setConnection(null); cachedConnection.current = null;
                    setStatus(null); setRequest(null); setLoaded(false);
                }
                setError(cause instanceof Error ? cause.message : '旅行服务连接失败。');
                if (op !== 'characterReview') trackVoyageResult(op, false);
            }
        } finally {
            if (pending.current === controller) { pending.current = null; setBusy(false); }
        }
    }
    useEffect(() => {
        let current = true;
        const plan = letter.approvedPlan;
        setIncompletePlan(null);
        if (plan) {
            void matchesTripDigest(plan).then(matches => { if (current && matches === false) setIncompletePlan(plan); });
        }
        return () => { current = false; };
    }, [letter.approvedPlan]);
    useEffect(() => () => { pending.current?.abort(); pending.current = null; }, [letter.id, letter.charId]);
    useEffect(() => onPlannerUpdate((changed,origin,row) => {
        if (letter.id === changed.id && letter.charId === changed.charId && cachedConnection.current?.origin === origin) {
            setRequest(row); setLoaded(true);
        }
    }),[letter.id,letter.charId]);
    useEffect(() => {
        const refresh = () => {
            if (document.visibilityState !== 'hidden' && (!letter.approvedPlan || incomplete) && cachedConnection.current) void run('refresh', cachedConnection.current);
        };
        refresh();
        window.addEventListener('online', refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            window.removeEventListener('online', refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [letter.id, letter.charId, letter.approvedPlan, incomplete]);
    useEffect(() => {
        if (busy || !connection || !reviewAs || request?.state !== 'character_review' || !request.draft || document.visibilityState === 'hidden') return;
        const key = [connection.origin, request.id, request.draft.version, request.draft.digest].join('/');
        if (attemptedReview.current === key) return;
        attemptedReview.current = key;
        void run('characterReview', undefined, true);
    }, [busy, connection, request, reviewAs, letter.pendingCharacterReview]);

    function disconnect() {
        try { rememberConnection(null); } catch (cause) { setError(cause instanceof Error ? cause.message : '本机未能断开配对。'); return; }
        cachedConnection.current = null; setConnection(null); setStatus(null); setRequest(null);
        setAddress(''); setPassword(''); setLoaded(false); setError(''); setReturning(false); setFeedback('');
    }
    const approved = letter.approvedPlan ?? request?.approvedDraft;
    const connectForm = <section className="voyage-paper">
            <h3>连接旅行服务</h3>
            <details className="voyage-pairing-help">
                <summary><Info size={17} aria-hidden="true"/>地址和配对码在哪里？<CaretDown size={14} aria-hidden="true"/></summary>
                <p>服务地址可以从 Dot 的「旅迹策划」连接里复制，末尾带 <code>/mcp</code> 也可以。</p>
                <p>设备配对码在部署旅行服务时保存的 <code>device-pairing.txt</code> 里。打开文件，复制整行到下方。</p>
            </details>
            <label className="voyage-field">服务地址<input type="url" autoCapitalize="none" spellCheck={false} value={address} placeholder="https://voyage.example.com" onChange={e => { setAddress(e.target.value); setPassword(''); }}/></label>
            <label className="voyage-field">设备配对码<input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={password} placeholder="粘贴设备配对码" onChange={e => setPassword(e.target.value)}/></label>
            <button className="voyage-primary" disabled={busy || !address || !password} onClick={() => void run('connect')}>连接</button>
        </section>;
    if (approved) return <div className="voyage-planning"><PlanPaper draft={approved} approved/>
        {incomplete && <><p>本机只保存了部分已批准资料。</p>{connection
            ? <button className="voyage-secondary" disabled={busy} onClick={() => void run('refresh')}>同步完整行程</button> : connectForm}</>}
        {busy && <p role="status">正在同步…</p>}{error && <p className="voyage-error" role="alert">{error}</p>}
        {connection && <button className="voyage-link" disabled={busy} onClick={disconnect}>断开本机连接</button>}</div>;
    return <div className="voyage-planning">
        {connection ? <section className="voyage-connection">
            <strong>{!status ? '旅行策划' : status.subscriptions > 0 ? 'Dot 已订阅' : '等待 Dot 订阅'}</strong>
            <div className="voyage-tools"><button disabled={busy} onClick={() => void run('refresh')}><ArrowsClockwise size={16}/>刷新</button>
                <button disabled={busy} onClick={disconnect}>断开本机连接</button></div>
        </section> : connectForm}
        {reviewAs && !letter.amendmentOrigin && <JourneyConsent name={reviewAs.actor.name} checked={!!letter.journeyConsent} disabled={busy || savingConsent} vision={!!letter.journeyUseVision} onVision={async value => {
            setSavingConsent(true); setError('');
            try { const { setJourneyVision } = await import('../utils/voyage/cloudJourney'); await setJourneyVision(letter,value); }
            catch (cause) { setError(cause instanceof Error ? cause.message : '照片选择未保存，请重试。'); }
            finally { setSavingConsent(false); }
        }} onChange={async value => {
            setSavingConsent(true); setError('');
            try { const { setJourneyConsent } = await import('../utils/voyage/cloudJourney'); await setJourneyConsent(letter, value); }
            catch (cause) { setError(cause instanceof Error ? cause.message : '授权选择未保存，请重试。'); }
            finally { setSavingConsent(false); }
        }}/>}
        {!request && (!connection || loaded) && <VoyageContextFields context={context} busy={busy} brief={brief}/>}
        {loaded && connection && !request && <button className="voyage-primary" disabled={busy || !context.choice} onClick={() => void run('submit')}>
            <PaperPlaneTilt size={18} aria-hidden="true"/>发给 Dot</button>}
        {request && <section className="voyage-answer voyage-paper">
            <header><Stamp size={23} weight="duotone" aria-hidden="true"/><h3>{stateLabels[request.state]}</h3>
                {request.draft && <small>第 {request.draft.version} 版</small>}</header>
            <div className="voyage-attachments">
                <details><summary><EnvelopeOpen size={21} aria-hidden="true"/><span>已寄出的旅行想法</span><CaretDown className="voyage-disclosure" size={16} aria-hidden="true"/></summary><p className="voyage-letter-text">{request.brief}</p></details>
                {request.referenceText && <details><summary><Books size={21} aria-hidden="true"/><span>已发送的角色资料</span><CaretDown className="voyage-disclosure" size={16} aria-hidden="true"/></summary><p className="voyage-letter-text">{request.referenceText}</p></details>}
            </div>
            {request.reviewMode === 'chat' && request.state === 'draft' && <p>在 Dot 的聊天里回复「通过」，或告诉它想改哪里。</p>}
            {!request.requireCharacterReview && status?.requireCharacterReview && ['requested','draft','returned'].includes(request.state) && <button className="voyage-link" disabled={busy} onClick={() => void run('enableCharacter')}>启用角色审稿</button>}
            {request.reviewStage !== 'traveler_revision' && !letter.amendmentOrigin && request.reviewMode === 'device' && status?.chatReviewAvailable && ['requested','draft','returned'].includes(request.state) && <button className="voyage-link" disabled={busy} onClick={() => void run('enableChat')}>改为在 Dot 聊天中审核</button>}
            {request.characterReview && <><h3>角色的回信</h3><p className="voyage-letter-text">{request.characterReview.feedback}</p></>}
            {request.state === 'returned' && !request.characterReview && <><h3>修改意见</h3><p className="voyage-letter-text">{request.feedback}</p></>}
            {(request.state === 'character_later' || request.state === 'character_review') && (
                sentForReread===reviewKey(request)
                    ? <span role="status">已排队，等角色读信</span>
                    : <button className="voyage-primary" disabled={busy} onClick={() => void run('characterReview')}><PaperPlaneTilt size={18} aria-hidden="true"/>
                        {request.state === 'character_later' ? '再听听角色的想法' : '请角色看行程'}</button>)}
        </section>}
        {request?.state === 'draft' && request.draft && <>
            <PlanPaper draft={request.draft} approved={false}/>
            {request.reviewMode === 'device' && (returning ? <section className="voyage-paper">
                <label className="voyage-field">修改意见<textarea rows={3} maxLength={1000} value={feedback} onChange={e => setFeedback(e.target.value)}/></label>
                <button className="voyage-primary" disabled={busy || !feedback.trim()} onClick={() => void run('return')}>发送修改意见</button>
                <button className="voyage-link" disabled={busy} onClick={() => setReturning(false)}>取消</button>
            </section> : <div className="voyage-tools"><button className="voyage-primary" disabled={busy} onClick={() => void run('approve')}>批准第 {request.draft.version} 版</button>
                <button disabled={busy} onClick={() => setReturning(true)}>退回修改</button></div>)}
        </>}
        {busy && <p className="voyage-muted" role="status">正在同步…</p>}
        {error && <p className="voyage-error" role="alert">{error}</p>}
    </div>;
}
