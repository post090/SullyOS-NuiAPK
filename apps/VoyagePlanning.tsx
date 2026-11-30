import React, { useEffect, useRef, useState } from 'react';
import { ArrowsClockwise, CaretDown, Info } from '@phosphor-icons/react';
import { trackVoyageResult } from '../utils/voyage/analytics';
import { saveApprovedPlan } from '../utils/voyage/invitations';
import { companionBrief, matchesTripDigest, type TravelInvitation, type TripDraft } from '../utils/voyage/letter';
import type { VoyageReviewer } from '../utils/voyage/characterReview';
import { travelEffortLabels, type VoyageStop } from '../utils/voyage/itinerary';
import { readStopPhotos, type VoyagePhoto } from '../utils/voyage/photos';
import { allowChatReview, makeConnection, plannerRequestId, readConnection, readPlan, readPlannerStatus, rememberConnection, requireCharacterReview, reviewPlan, submitBrief, type PlannerConnection, type PlannerRequest } from '../utils/voyage/planner';
import type { CharacterProfile } from '../types';
import VoyageContextFields, { useVoyageContext } from './VoyageContextFields';

const stateLabels = { requested: '等待策划', draft: '等你审核', returned: '已退回修改', approved: '行程已批准',
    character_review:'等角色审阅', character_later:'角色想晚些决定', declined:'角色已婉拒行程' };
type Operation = 'connect' | 'refresh' | 'submit' | 'approve' | 'return' | 'enableChat' | 'enableCharacter' | 'characterReview';
// The planning screen unmounts on Back. A failed model reply needs an explicit retry within this app session.
const automaticallyAsked = new Set<string>();

function ReferencePhoto({ photo }: { photo: VoyagePhoto }) {
    const [failed, setFailed] = useState(false);
    const original = new URL(photo.imageUrl);
    const filename = original.hostname === 'upload.wikimedia.org' &&
        /^\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+\.(?:jpe?g|png|webp))$/i.exec(original.pathname)?.[1];
    // Commons returns the original when it is already smaller than the requested width.
    const preview = filename ? 'https://commons.wikimedia.org/wiki/Special:Redirect/file/' + filename + '?width=960' : photo.imageUrl;
    return <figure className="voyage-photo">
        {failed ? <small>图片暂时无法加载</small> :
            <img src={preview} alt={photo.caption} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}/>}
        <figcaption>{photo.caption}<small className="voyage-meta"><span>{photo.credit}</span><a href={photo.licenseUrl} target="_blank" rel="noopener noreferrer">{photo.license}</a>
            <a href={photo.sourceUrl} target="_blank" rel="noopener noreferrer">原始作品</a>
            <a href={photo.imageUrl} target="_blank" rel="noopener noreferrer">打开图片</a></small></figcaption>
    </figure>;
}

function StopReferences({ stop }: { stop: VoyageStop }) {
    if (!stop.visuals) return null;
    // Imported approvals can predate this client or come from an edited backup.
    let visuals;
    try { visuals = readStopPhotos(stop.visuals); } catch { return <><dt>实景参考照</dt><dd>本站照片资料无效</dd></>; }
    return <><dt>实景参考照</dt><dd>{visuals.photos.length
        ? visuals.photos.map(photo => <ReferencePhoto key={photo.imageUrl} photo={photo}/>)
        : visuals.unavailableReason}</dd></>;
}

function PlanStop({ stop, sources }: { stop: VoyageStop; sources: string[] }) {
    const [open, setOpen] = useState(false);
    return <details onToggle={event => setOpen(event.currentTarget.open)}>
        <summary><span className="voyage-meta"><span>第 {stop.day} 天</span><time>{stop.startLocal}</time><span>{stop.durationMinutes} 分钟</span></span><strong>{stop.place}</strong></summary>
        <dl>
            {open && <StopReferences stop={stop}/>}
            {stop.effort && <><dt>活动强度</dt><dd>{travelEffortLabels[stop.effort]}</dd></>}
            {stop.flexibleMinutes !== undefined && <><dt>可自由安排</dt><dd>{stop.flexibleMinutes} 分钟</dd></>}
            {!!stop.availableOn?.length && <><dt>已核实可到访日期</dt><dd>{stop.availableOn.join('、')}</dd></>}
            <dt>怎么到</dt><dd>{stop.route}</dd>
            <dt>预计当地费用</dt><dd>{stop.cost}</dd>
            <dt>天气与备选</dt><dd>{stop.weatherPlan}</dd>
            <dt>地点与故事</dt><dd>{stop.placeNotes}</dd>
            <dt>到站现场（虚拟）</dt><dd>{stop.scene}</dd>
            <dt>可以怎么选</dt><dd><ul>{stop.choices.map(choice => <li key={choice}>{choice}</li>)}</ul></dd>
            <dt>本站来源</dt><dd>{stop.sourceNumbers.map(n => {
                const url = sources[n - 1];
                return url && /^https:\/\//i.test(url) && <a key={n} href={url} target="_blank" rel="noopener noreferrer">来源 {n}</a>;
            })}</dd>
        </dl>
    </details>;
}

function PlanPaper({ draft, approved }: { draft: TripDraft; approved: boolean }) {
    const { destination, outline, weather, alternatives, sources, itinerary } = draft.content;
    return <article className="voyage-paper voyage-plan">
        <small className="voyage-meta"><span>{approved ? '已批准' : '待审核'}</span><span>第 {draft.version} 版</span></small>
        <h2>{destination}</h2>
        {draft.travelDates && <p className="voyage-meta"><time>{draft.travelDates.startDate}</time> 至 <time>{draft.travelDates.endDate}</time><span>{draft.travelDates.timeZone}</span></p>}
        {draft.characterFeedback && <section><h3>角色的回信</h3><p className="voyage-letter-text">{draft.characterFeedback}</p></section>}
        <p>{outline}</p>
        {itinerary && <section className="voyage-stops">
            <h3>分站行程</h3><small className="voyage-meta"><span>当地时间</span><span>{itinerary.timeZone}</span></small>
            {itinerary.stops.map((stop, index) => <PlanStop key={index} stop={stop} sources={sources}/>)}
        </section>}
        <section className="voyage-weather"><span className="voyage-sticker voyage-weather-sticker" aria-hidden="true"/>
            <h3>天气资料</h3><p>{weather}</p><h3>天气备选</h3><p>{alternatives}</p></section>
        <h3>资料来源</h3><ul>{sources.filter(url => /^https:\/\//i.test(url)).map((url, index) =>
            <li key={index}><a href={url} target="_blank" rel="noopener noreferrer">{url}</a></li>)}</ul>
    </article>;
}

export default function VoyagePlanning({ letter, actor, reviewAs }: { letter: TravelInvitation; actor: Pick<CharacterProfile, 'id' | 'systemPrompt' | 'mountedWorldbooks'>; reviewAs?: VoyageReviewer }) {
    const [connection, setConnection] = useState(readConnection);
    const [address, setAddress] = useState(connection?.origin || '');
    const [password, setPassword] = useState('');
    const [status, setStatus] = useState<Awaited<ReturnType<typeof readPlannerStatus>> | null>(null);
    const context = useVoyageContext(actor);
    const [request, setRequest] = useState<PlannerRequest | null>(null);
    const [loaded, setLoaded] = useState(false);
    const [incompletePlan, setIncompletePlan] = useState<TripDraft | null>(null);
    const incomplete = !!letter.approvedPlan && incompletePlan === letter.approvedPlan;
    const [brief, setBrief] = useState('');
    const [feedback, setFeedback] = useState('');
    const [returning, setReturning] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const pending = useRef<AbortController | null>(null);
    const cachedConnection = useRef(connection);
    const attemptedReview = useRef('');
    const companion = companionBrief(letter.companion);
    const briefLimit = 2000 - companion.length - 2;

    async function run(op: Operation, supplied?: PlannerConnection) {
        if (pending.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        pending.current = controller;
        setBusy(true); setError('');
        try {
            const c = supplied ?? (op === 'connect' ? makeConnection(address, password) : connection);
            if (!c) throw new Error('请先连接旅行服务。');
            const id = await plannerRequestId(letter);
            let row: PlannerRequest | null;
            if (op === 'refresh' || op === 'connect') {
                const [service, remote] = await Promise.all([readPlannerStatus(c, signal), readPlan(c, id, signal)]);
                if (signal.aborted) return;
                if (letter.approvedPlan && incomplete && (remote?.approvedDraft?.version !== letter.approvedPlan.version ||
                    remote.approvedDraft.digest !== letter.approvedPlan.digest)) throw new Error('服务中没有找到这份已批准的行程。');
                if (letter.pendingCharacterReview && remote) {
                    const { reconcileCharacterReceipt } = await import('../utils/voyage/characterReview');
                    await reconcileCharacterReceipt(c,remote,letter);
                    if (signal.aborted) return;
                }
                setStatus(service); setConnection(c); cachedConnection.current = c; rememberConnection(c); setPassword('');
                row = remote;
            } else if (op === 'submit') {
                if (!status?.requireCharacterReview) throw new Error('请先更新旅行服务，启用角色审稿，再提交简报。');
                if (!brief.trim()) throw new Error('请先填写旅行想法。');
                const reference = await context.referenceForSubmission();
                if (signal.aborted) return;
                if (reference && !status?.characterReference) throw new Error('请更新旅行服务以发送角色资料，或选择只发送简报。');
                row = await submitBrief(c, id, brief.trim() + '\n\n' + companion, signal, reference, status?.chatReviewAvailable);
            } else if (op === 'enableChat') {
                row = await allowChatReview(c, id, signal);
            } else if (op === 'enableCharacter') {
                if (request?.state === 'draft' && (!request.draft?.content.itinerary || request.draft.content.itinerary.stops.some(stop => !stop.visuals)))
                    throw new Error('这份旧稿缺少分站资料。请先退回点点补稿，再启用角色审稿。');
                row = await requireCharacterReview(c, id, signal);
            } else if (op === 'characterReview') {
                if (!request || !reviewAs) throw new Error('请重新打开这封邀请，再请角色审稿。');
                const { deliverCharacterReview } = await import('../utils/voyage/characterReview');
                row = await deliverCharacterReview(c, request, letter, reviewAs, signal);
            } else {
                if (!request?.draft || request.state !== 'draft') throw new Error('请先刷新草稿。');
                row = await reviewPlan(c, id, request.draft, op, feedback, signal);
            }
            if (row?.state === 'approved' && row.approvedDraft) await saveApprovedPlan(letter.id, letter.charId, row.approvedDraft);
            if (signal.aborted) return;
            setRequest(row); setLoaded(true); setReturning(false); setFeedback('');
            trackVoyageResult(op, true);
        } catch (cause) {
            if (!signal.aborted) {
                setError(cause instanceof Error ? cause.message : '旅行服务连接失败。');
                trackVoyageResult(op, false);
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
    useEffect(() => {
        const refresh = () => {
            if (document.visibilityState !== 'hidden' && (!letter.approvedPlan || incomplete) && cachedConnection.current) void run('refresh', cachedConnection.current);
        };
        refresh();
        document.addEventListener('visibilitychange', refresh);
        return () => document.removeEventListener('visibilitychange', refresh);
    }, [letter.id, letter.charId, letter.approvedPlan, incomplete]);
    useEffect(() => {
        if (busy || !connection || !reviewAs || request?.state !== 'character_review' || !request.draft || document.visibilityState === 'hidden') return;
        const key = [connection.origin, request.id, request.draft.version, request.draft.digest].join('/');
        if (attemptedReview.current === key) return;
        if (automaticallyAsked.has(key) && !letter.pendingCharacterReview) return;
        attemptedReview.current = key;
        automaticallyAsked.add(key);
        void run('characterReview');
    }, [busy, connection, request, reviewAs, letter.pendingCharacterReview]);

    function disconnect() {
        rememberConnection(null); cachedConnection.current = null; setConnection(null); setStatus(null); setRequest(null);
        setAddress(''); setPassword(''); setLoaded(false); setError(''); setReturning(false); setFeedback('');
    }
    const approved = letter.approvedPlan ?? request?.approvedDraft;
    const connectForm = <section className="voyage-paper">
            <h3>连接旅行服务</h3>
            <details className="voyage-pairing-help">
                <summary><Info size={17} aria-hidden="true"/>地址和配对码在哪里？<CaretDown size={14} aria-hidden="true"/></summary>
                <p>服务地址可以从点点的「旅迹策划」连接里复制，末尾带 <code>/mcp</code> 也可以。</p>
                <p>设备配对码在部署旅行服务时保存的 <code>device-pairing.txt</code> 里。打开文件，复制整行到下方。</p>
            </details>
            <label className="voyage-field">服务地址<input type="url" autoCapitalize="none" spellCheck={false} value={address} placeholder="https://voyage.example.com" onChange={e => { setAddress(e.target.value); setPassword(''); }}/></label>
            <label className="voyage-field">设备配对码<input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={password} placeholder="粘贴设备配对码" onChange={e => setPassword(e.target.value)}/></label>
            <button className="voyage-primary" disabled={busy || !address || !password} onClick={() => void run('connect')}>连接</button>
        </section>;
    if (approved) return <div className="voyage-planning"><PlanPaper draft={approved} approved/>
        {incomplete && <><p>本机只保存了部分已批准资料。</p>{connection
            ? <button disabled={busy} onClick={() => void run('refresh')}>同步完整行程</button> : connectForm}</>}
        {busy && <p role="status">正在同步…</p>}{error && <p className="voyage-error" role="alert">{error}</p>}
        {connection && <button className="voyage-link" disabled={busy} onClick={disconnect}>断开本机连接</button>}</div>;
    return <div className="voyage-planning">
        {connection ? <section className="voyage-connection">
            <strong>{!status ? '旅行策划' : status.subscriptions > 0 ? 'Dot 已订阅' : '等待 Dot 订阅'}</strong>
            <div className="voyage-tools"><button disabled={busy} onClick={() => void run('refresh')}><ArrowsClockwise size={16}/>刷新</button>
                <button disabled={busy} onClick={disconnect}>断开本机连接</button></div>
        </section> : connectForm}
        {!request && (!connection || loaded) && <VoyageContextFields context={context} busy={busy}/>}
        {loaded && connection && !request && <section className="voyage-paper">
            <label className="voyage-field">给 Dot 的旅行简报<textarea rows={5} maxLength={briefLimit} value={brief} onChange={e => setBrief(e.target.value)} placeholder="想去哪里，何时有空，有什么期待"/></label>
            <p>{companion}</p>
            {letter.reply && <button className="voyage-link" disabled={busy} onClick={() => setBrief(letter.reply!.text.slice(0, briefLimit))}>采用对方的回信</button>}
            <button className="voyage-primary" disabled={busy || !context.choice || !brief.trim()} onClick={() => void run('submit')}>
                {status?.chatReviewAvailable ? '发给点点，在聊天中审核' : '提交旅行简报'}</button>
        </section>}
        {request && <section className="voyage-answer">
            <h3>{stateLabels[request.state]}</h3><details><summary>已发送的简报</summary><p className="voyage-letter-text">{request.brief}</p></details>
            {request.referenceText && <details><summary>已发送的角色资料</summary><p className="voyage-letter-text">{request.referenceText}</p></details>}
            {request.reviewMode === 'chat' && request.state === 'draft' && <p>在点点的聊天里回复「通过」，或告诉它想改哪里。</p>}
            {!request.requireCharacterReview && status?.requireCharacterReview && ['requested','draft','returned'].includes(request.state) && <button className="voyage-link" disabled={busy} onClick={() => void run('enableCharacter')}>启用角色审稿</button>}
            {request.reviewMode === 'device' && status?.chatReviewAvailable && ['requested','draft','returned'].includes(request.state) && <button className="voyage-link" disabled={busy} onClick={() => void run('enableChat')}>改为在点点聊天中审核</button>}
            {request.characterReview && <><h3>角色的回信</h3><p className="voyage-letter-text">{request.characterReview.feedback}</p></>}
            {request.state === 'returned' && !request.characterReview && <><h3>修改意见</h3><p className="voyage-letter-text">{request.feedback}</p></>}
            {(request.state === 'character_later' || request.state === 'character_review') && <button className="voyage-link" disabled={busy} onClick={() => void run('characterReview')}>
                {request.state === 'character_later' ? '再听听角色的想法' : '请角色看行程'}</button>}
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
