import {recordLetterEvents} from './events';
import {unpackStateValue} from '../amsgFirePack';
import {readJournalLetter} from './journal';
import {writeLetter} from './invitations';
import {parseDraft,readCharacterDecision} from './reviewProtocol';
import {continuationIds,readHandoff} from './handoff';
import {matchesTripDigest} from './letter';
import type {CharWalletProfile} from '../../types';
import {openDB} from '../db';
import {enqueueWalletOp} from '../walletOps';
import {INVITATIONS_CHANGED,VOYAGE_INVITE_PREFIX,type TravelInvitation} from './letter';
import {stationWish} from './journalTypes';
import {plannerRequestId} from './planner';
import {releaseVoyageFunds,reserveVoyageFunds} from './finance';
import {planSelfFunding} from './prices';
import {saveVoyageReviewEvent} from './reviewHistory';

const read=<T>(req:IDBRequest<T>) => new Promise<T>((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
});

// Reconcile every frozen parent receipt first. Move the reserve and create the child's
// journal in one local transaction before accepting any receipts for the continuation.
export async function receiveHandoff(parent:TravelInvitation,raw:string,sentJobId:string) {
    if (!parent.journey || parent.journey.detached || !parent.approvedPlan) throw new Error('找不到原旅程。');
    const handoff=await readHandoff(raw,{id:parent.id,charId:parent.charId,jobId:parent.journey.jobId,digest:parent.approvedPlan.digest});
    if (sentJobId!==handoff.jobId) throw new Error('策划确认的后续行程编号不匹配。');
    const origin={id:parent.id,stopIndex:handoff.stopIndex,digest:parent.approvedPlan.digest,
        ...(parent.amendmentOrigin && {parentRequestId:await plannerRequestId(parent)})};
    const draft={...handoff.draft,characterFeedback:handoff.feedback};
    const id=handoff.letterId;
    if (handoff.requestId!==await plannerRequestId({id,charId:parent.charId,amendmentOrigin:origin})) throw new Error('后续回信与申请不符。');
    const child=await enqueueWalletOp(async()=>{
        const db=await openDB();
        const tx=db.transaction(['assets','char_wallets','messages'],'readwrite');
        const finished=new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);});
        try {
            const store=tx.objectStore('assets'), wallets=tx.objectStore('char_wallets');
            const [source,target,profile]=await Promise.all([read(store.get(VOYAGE_INVITE_PREFIX+parent.id)),read(store.get(VOYAGE_INVITE_PREFIX+id)),
                read<CharWalletProfile|undefined>(wallets.get(parent.charId))]);
            const saved:TravelInvitation|undefined=source && JSON.parse(source.data);
            const existing:TravelInvitation|undefined=target && JSON.parse(target.data);
            const wish=saved?.journey && stationWish(saved.journey,handoff.stopIndex);
            if (!saved?.journey || saved.id!==parent.id || saved.charId!==parent.charId || saved.journey.detached || saved.journey.jobId!==parent.journey!.jobId ||
                saved.approvedPlan?.digest!==origin.digest || !wish ||
                (saved.continuedBy && (saved.continuedBy.letterId!==id || saved.continuedBy.digest!==draft.digest)) ||
                (existing && (existing.id!==id || existing.charId!==parent.charId || existing.amendmentOrigin?.id!==parent.id
                    || existing.amendmentOrigin.digest!==origin.digest || existing.amendmentOrigin.stopIndex!==origin.stopIndex
                    || existing.approvedPlan && existing.approvedPlan.digest!==draft.digest && (existing.journey || existing.approvedPlan.version>=draft.version))))
                throw new Error('原行程与后续行程不匹配。');
            if (existing?.journey) {
                if (existing.journey.jobId!==handoff.jobId || existing.approvedPlan?.digest!==draft.digest || existing.journey.detached)
                    throw new Error('后续行程的登记编号不匹配。');
                await finished;
                return existing;
            }
            if (saved.proposal?.currency!==handoff.funding?.currency) throw new Error('后续行程的付款方式已变更。');
            if (handoff.funding) {
                const self=planSelfFunding({approvedPlan:draft,proposal:handoff.funding});
                releaseVoyageFunds(profile,saved.journey.jobId);
                wallets.put(reserveVoyageFunds(profile,handoff.jobId,self.required,self.funding.currency));
            }
            const child:TravelInvitation={...existing,id,charId:parent.charId,occasion:parent.occasion,companion:parent.companion,
                note:wish,sentAt:existing?.sentAt ?? handoff.at,reply:existing?.reply ?? {decision:'accept',at:handoff.at,text:wish},
                planningServiceHash:parent.planningServiceHash,amendmentOrigin:origin,approvedPlan:draft,journeyConsent:true,
                journeyUseVision:parent.journeyUseVision,sendTravelWishes:true,proposal:handoff.funding,
                journey:{jobId:handoff.jobId,status:'scheduled',registeredAt:handoff.at,experiences:[]}};
            saved.continuedBy={letterId:id,digest:draft.digest,approvedAt:handoff.at};
            if (saved.journey.status!=='completed') {
                saved.journey.status='cancelled';
                saved.journey.cancelledAt=handoff.at;
            }
            store.put({id:VOYAGE_INVITE_PREFIX+parent.id,data:JSON.stringify(saved)});
            store.put({id:VOYAGE_INVITE_PREFIX+id,data:JSON.stringify(child)});
            recordLetterEvents(tx,existing,child);
            await finished;
            return child;
        } catch(e) {try {tx.abort();} catch {/* already finished */} await finished.catch(()=>undefined); throw e;}
    });
    if (handoff.roleText) await saveVoyageReviewEvent(child,draft,'received','收到后续行程。',{roleText:handoff.roleText,replayed:true,recordedAt:handoff.at});
    await saveVoyageReviewEvent(child,draft,'approve',handoff.feedback,{...draft.travelDates,roleText:handoff.roleText,replayed:true,recordedAt:handoff.at});
    if (typeof window!=='undefined') window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED,{detail:{charId:child.charId}}));
    return child;
}

export async function syncRevisionLetters(parent:TravelInvitation,entries:Array<{key:string;value:string}>) {
    const copies=entries.filter(r=>/^(review|reread)-copy:/.test(r.key)).sort((a,b)=>{
        const [phase,index,version]=a.key.split(':');
        const [otherPhase,otherIndex,otherVersion]=b.key.split(':');
        return Number(index)-Number(otherIndex) || Number(version)-Number(otherVersion) ||
            Number(phase==='reread-copy')-Number(otherPhase==='reread-copy');
    });
    if (!copies.length || !parent.journey || !parent.approvedPlan) return;
    const fresh=await readJournalLetter(parent.id);
    if (!fresh?.journey || fresh.journey.detached || fresh.journey.jobId!==parent.journey.jobId) return;
    const receipts=new Map(entries.map(r=>[r.key,r.value]));
    for (const row of copies) {
        const match=/^(?:review|reread)-copy:(-?\d+):(\d+):([a-f0-9]{64})$/.exec(row.key);
        if (!match) continue;
        const index=Number(match[1]);
        const wish=stationWish(fresh.journey,index);
        if (!wish) continue;
        const copy=JSON.parse(await unpackStateValue(row.value));
        const draft=parseDraft(copy.draft);
        if (!draft || draft.version!==Number(match[2]) || draft.digest!==match[3] || typeof copy.roleText!=='string' || !await matchesTripDigest(draft)) continue;
        const origin={id:parent.id,stopIndex:index,digest:parent.approvedPlan.digest,
            ...(parent.amendmentOrigin && {parentRequestId:await plannerRequestId(parent)})};
        const {letterId:id}=await continuationIds(parent.charId,parent.id,parent.journey.jobId,parent.approvedPlan.digest,index,draft.digest);
        if (copy.requestId!==await plannerRequestId({id,charId:parent.charId,amendmentOrigin:origin})) continue;
        const child=await writeLetter(id,parent.charId,current=>current?undefined:{letter:{id,charId:parent.charId,
            note:wish,occasion:parent.occasion,companion:parent.companion,reply:{decision:'accept',at:copy.at,text:wish},
            sentAt:copy.at,amendmentOrigin:origin,planningServiceHash:parent.planningServiceHash,journeyReviewsAmendment:true,
            ...(parent.proposal && {proposal:parent.proposal})}});
        if (child.amendmentOrigin?.id!==parent.id || child.amendmentOrigin.digest!==origin.digest || child.amendmentOrigin.stopIndex!==index) continue;
        const receipt=receipts.get(row.key.replace('-copy:',':'));
        const saved=receipt && JSON.parse(receipt);
        const reading={roleText:saved?.roleText || copy.roleText,replayed:true,recordedAt:copy.at};
        await saveVoyageReviewEvent(child,draft,'received','收到后续行程。',reading);
        if (saved && saved.decision?.digest===draft.digest) {
            const decision=readCharacterDecision(saved.decision,draft);
            await saveVoyageReviewEvent(child,draft,decision.decision,decision.feedback,{...decision,...reading});
        }
    }
}
