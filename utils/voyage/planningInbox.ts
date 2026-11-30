import type { VoyageReviewer } from './characterReview';
import { PLANNER_INBOX_CHANGED, type TravelInvitation } from './letter';
import { listInvitations, saveApprovedPlan, writeLetter } from './invitations';
import { plannerHash, plannerRequestId, PLANNER_CONNECTION_CHANGED, readConnection, readPlan, sendAmendmentTransfer, type PlannerConnection, type PlannerRequest } from './planner';
import { trackVoyageResult } from './analytics';

const updates = new Set<(letter: TravelInvitation, origin: string, row: PlannerRequest) => void>();
const pending = new Map<string,Promise<PlannerRequest>>();
const checkInterval = 90_000;

export function onPlannerUpdate(listener: (letter: TravelInvitation, origin: string, row: PlannerRequest) => void) {
    updates.add(listener);
    return () => { updates.delete(listener); };
}

export async function rememberPlannerRow(letter: TravelInvitation, serviceHash: string, row: PlannerRequest) {
    const paused = row.state === 'declined' || row.state === 'superseded' || row.state === 'character_later';
    await writeLetter(letter.id,letter.charId,current => {
        if (!current || current.reply?.decision !== 'accept') throw new Error('这封邀请尚未被接受。');
        if (current.planningServiceHash && current.planningServiceHash !== serviceHash) throw new Error('请连接寄出这封简报时使用的旅行服务。');
        if (current.planningServiceHash === serviceHash && !!current.planningPaused === paused) return;
        return {letter:{...current,planningServiceHash:serviceHash,planningPaused:paused}};
    });
}

/** A persisted claim protects one model call across screens, app restarts, and tabs without Web Locks. */
export function askForPlannerReview(connection: PlannerConnection, serviceHash: string, row: PlannerRequest,
    letter: TravelInvitation, reviewer: VoyageReviewer, signal: AbortSignal, manual: boolean): Promise<PlannerRequest> {
    if (letter.journeyReviewsAmendment) {
        if (!manual || !row.draft || !['character_review','character_later'].includes(row.state)) return Promise.resolve(row);
        return queueAmendmentReread(letter,row,signal);
    }
    const draft = row.draft;
    if (!draft || !row.requireCharacterReview || row.state !== 'character_review' && !(row.state === 'character_later' && (manual || letter.pendingCharacterReview))) return Promise.resolve(row);
    const key = [serviceHash,row.id,draft.version,draft.digest].join('/');
    const active = pending.get(key);
    if (active) return active;
    const run = async () => {
        signal.throwIfAborted();
        const paired = readConnection();
        let claimed = false;
        let savedReplyOnly = false;
        const saved = await writeLetter(letter.id,letter.charId,current => {
            if (!current || current.planningServiceHash !== serviceHash || current.reply?.decision !== 'accept' || current.approvedPlan)
                throw new Error('这封邀请的连接或审批状态已更新，请刷新。');
            const previous = current.planningReviewAttempt;
            if (previous && (previous.version > draft.version || previous.version === draft.version && previous.digest !== draft.digest))
                throw new Error('行程版本已更新，请刷新。');
            const receipt = current.pendingCharacterReview;
            if (!manual && receipt?.serviceHash === serviceHash && receipt.requestId === row.id
                && receipt.version === draft.version && receipt.digest === draft.digest
                && (row.state === 'character_review' || receipt.previousFeedback === row.characterReview?.feedback)) {
                savedReplyOnly = true;
                return;
            }
            if (!manual && row.state === 'character_later') return;
            if (!manual && previous?.version === draft.version) return;
            claimed = true;
            return {letter:{...current,planningReviewAttempt:{version:draft.version,digest:draft.digest}}};
        });
        if (!claimed && !savedReplyOnly) return row;
        // The reader can leave the planning page while the character is writing. Only a changed pairing invalidates this reply.
        const delivery = new AbortController();
        const pairingChanged = () => {
            const current = readConnection();
            if (current?.origin !== connection.origin || current.token !== connection.token) delivery.abort();
        };
        window.addEventListener(PLANNER_CONNECTION_CHANGED,pairingChanged);
        if (paired) pairingChanged();
        try {
            delivery.signal.throwIfAborted();
            const { deliverCharacterReview } = await import('./characterReview');
            const answer = await deliverCharacterReview(connection,row,saved,reviewer,delivery.signal,savedReplyOnly);
            if (answer !== row) trackVoyageResult('characterReview',true);
            return answer;
        } catch (error) {
            if (!delivery.signal.aborted && !savedReplyOnly) trackVoyageResult('characterReview',false);
            throw error;
        } finally {
            window.removeEventListener(PLANNER_CONNECTION_CHANGED,pairingChanged);
        }
    };
    const result = run().finally(() => pending.delete(key));
    pending.set(key,result);
    return result;
}

async function queueAmendmentReread(letter:TravelInvitation,row:PlannerRequest,signal:AbortSignal) {
    const origin=letter.amendmentOrigin;
    const parent=origin && (await listInvitations()).find(candidate=>candidate.id===origin.id && candidate.charId===letter.charId);
    if (!origin || !parent?.journey || parent.journey.detached || parent.approvedPlan?.digest!==origin.digest || !row.draft ||
        parent.journey.status==='cancelled' || await plannerRequestId(letter)!==row.id)
        throw new Error('请重新打开这趟旅程再送阅。');
    const {ActiveMsgClient}=await import('../activeMsgClient');
    const {voyageRunNamespace}=await import('./execution');
    const ns=voyageRunNamespace(letter.charId,parent.journey.jobId);
    const suffix=origin.stopIndex+':'+row.draft.version+':'+row.draft.digest;
    const feedback=row.state==='character_later' ? row.characterReview?.feedback : undefined;
    const [stored,used]=await Promise.all([ActiveMsgClient.readClientStateValue(ns,'reread-wish:'+suffix),
        ActiveMsgClient.readClientStateValue(ns,'reread-used:'+suffix)]);
    const previous=stored ? JSON.parse(stored) : undefined;
    const nonce=typeof previous?.nonce==='string' && previous.nonce!==used && previous.feedback===feedback ? previous.nonce : crypto.randomUUID();
    signal.throwIfAborted();
    await ActiveMsgClient.writeClientStateValue(ns,'reread-wish:'+suffix,JSON.stringify({nonce,feedback}));
    await ActiveMsgClient.queueVoyageReview(letter.charId,parent.journey.jobId,origin.stopIndex,nonce);
    return row;
}

export async function keepApprovedPlannerRow(row: PlannerRequest, letter: TravelInvitation, reviewer?: VoyageReviewer) {
    if (row.state !== 'approved' || !row.approvedDraft) return;
    if (letter.journeyReviewsAmendment) return; // The independent traveler may still miss the connection before handoff.
    const saved = await saveApprovedPlan(letter.id,letter.charId,row.approvedDraft);
    if (!saved.approvedPlan) return;
    if (saved.amendmentOrigin && !saved.journey && reviewer && !saved.journeyReviewsAmendment) {
        try {
            const {arrangeAmendment}=await import('./changeover');
            await arrangeAmendment(saved,reviewer.actor,reviewer.user,reviewer.config,true);
        } catch (error) { return '已收到角色确认。'+(error instanceof Error?error.message:'可在旅途手帐查看后续安排。'); }
    }
    if (saved.journeyConsent && !saved.amendmentOrigin && !saved.journey && saved.approvedPlan?.travelDates && reviewer) {
        try {
            const { registerJourney } = await import('./cloudJourney');
            await registerJourney(saved,reviewer.actor,reviewer.user,reviewer.config);
        } catch (error) {
            return '行程已定稿，出发安排还没确认。可在旅途手帐重试。' + (error instanceof Error ? ' ' + error.message : '');
        }
    }
}

const foreground = () => document.visibilityState !== 'hidden' && navigator.onLine !== false;
type FindReviewer = (charId:string) => VoyageReviewer | undefined;

export async function checkPlannerInbox(findReviewer: FindReviewer, signal: AbortSignal) {
    if (!foreground() || signal.aborted) return false;
    const connection = readConnection();
    if (!connection) return false;
    const [hash, letters] = await Promise.all([plannerHash(connection.origin),listInvitations()]);
    const matches = () => {
        const current = readConnection();
        return !signal.aborted && foreground() && current?.origin === connection.origin && current.token === connection.token;
    };
    let waitForMore = false;
    for (const letter of letters) {
        if (!matches()) break;
        if (letter.planningServiceHash !== hash || letter.journey?.detached) continue;
        const transfer=letter.amendmentTransfer;
        if (letter.amendmentOrigin && !letter.journeyReviewsAmendment && transfer && !transfer.delivered) {
            try {
                await sendAmendmentTransfer(connection,await plannerRequestId(letter),transfer,signal);
                await writeLetter(letter.id,letter.charId,saved=>{
                    const current=saved?.amendmentTransfer;
                    if (!saved || saved.planningServiceHash!==hash || !current || current.delivered || current.version!==transfer.version
                        || current.digest!==transfer.digest || current.kind!==transfer.kind) return;
                    return {letter:{...saved,amendmentTransfer:{...current,delivered:true}}};
                });
            } catch { waitForMore=true; continue; }
        }
        if (letter.planningPaused && !letter.pendingCharacterReview
            || letter.reply?.decision !== 'accept' || letter.approvedPlan || letter.journey) continue;
        const reviewer = findReviewer(letter.charId);
        if (!reviewer) continue;
        try {
            const id = await plannerRequestId(letter);
            let row = await readPlan(connection,id,signal);
            if (!matches()) break;
            if (!row) continue;
            if (letter.pendingCharacterReview) {
                const { reconcileCharacterReceipt } = await import('./characterReview');
                await reconcileCharacterReceipt(connection,row,letter);
            }
            if (!matches()) break;
            if (row.state === 'character_review' || row.state === 'character_later' && letter.pendingCharacterReview)
                row = await askForPlannerReview(connection,hash,row,letter,reviewer,signal,false);
            if (signal.aborted) break;
            if (!!letter.planningPaused !== (row.state === 'character_later' || row.state === 'superseded' || row.state === 'declined')) await rememberPlannerRow(letter,hash,row);
            for (const notify of updates) notify(letter,connection.origin,row);
            await keepApprovedPlannerRow(row,letter,reviewer);
            if (!['approved','declined','superseded','character_later'].includes(row.state)) waitForMore = true;
        } catch {
            // Only network lookups repeat. A failed model attempt remains claimed until the owner explicitly asks again.
            waitForMore = true;
        }
    }
    return waitForMore;
}

export function startPlannerInbox(findReviewer: FindReviewer) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false, closed = false, changed = false;
    let controller = new AbortController();
    async function wake() {
        clearTimeout(timer);
        if (closed || !foreground() || !readConnection()) return;
        if (checking) { changed = true; return; }
        checking = true;
        let again = false;
        try { again = await checkPlannerInbox(findReviewer,controller.signal); } catch { /* A local read can be retried on resume. */ }
        finally {
            checking = false;
            if (!closed && foreground() && (changed || again)) timer = setTimeout(wake,changed ? 0 : checkInterval);
            changed = false;
        }
    }
    function reconnect() { controller.abort(); controller = new AbortController(); void wake(); }
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('online',wake);
    window.addEventListener('offline',wake);
    window.addEventListener(PLANNER_INBOX_CHANGED,wake);
    window.addEventListener(PLANNER_CONNECTION_CHANGED,reconnect);
    void wake();
    return () => {
        closed = true; clearTimeout(timer); controller.abort();
        document.removeEventListener('visibilitychange',wake);
        window.removeEventListener('online',wake);
        window.removeEventListener('offline',wake);
        window.removeEventListener(PLANNER_INBOX_CHANGED,wake);
        window.removeEventListener(PLANNER_CONNECTION_CHANGED,reconnect);
    };
}
