import type { CharWalletProfile } from '../../types';
import { buildWalletIntuition } from '../assetGen';
import { openDB } from '../db';
import { enqueueWalletOp } from '../walletOps';
import type { VoyageOffer } from './itinerary';
import { INVITATIONS_CHANGED, VOYAGE_INVITE_PREFIX, type TravelInvitation } from './letter';
import { inVoyagePaymentWindow, voyageLocalDate } from './lifeClock';
import { loadVoyageLives } from './life';

const holdId = (jobId: string) => 'voyage-reserve/' + jobId;
export const walletCurrency = (wallet?: CharWalletProfile | null) => wallet?.currency ?? 'CNY';
export function fundingBrief(letter: TravelInvitation): string {
    if (!letter.proposal) return '';
    const {currency,budget} = letter.proposal;
    return '自费旅行，旅行者本人提出。总预算 ' + budget + ' ' + currency
        + '。按交通、食宿、门票和可选购物核算总开销，在 itinerary.estimatedBudget 填写整个旅程的 ' + currency
        + ' 估算。需要实际消费的项目写入对应站点 offers，并标明价格来源。每站最多选择一项；必要交通、住宿可单列一站。'
        + '外币商品须提供有日期及来源的 exchangeRates 报价，缺报价的商品不能结算。';
}

const fractionDigits = (currency: string) => new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits ?? 2;
function roundAmount(amount: number, currency: string) {
    const factor = 10 ** fractionDigits(currency);
    const rounded = Math.round((amount + Number.EPSILON) * factor);
    if (!Number.isSafeInteger(rounded) || rounded < 0) throw new Error('旅行消费金额无法核对。');
    return rounded / factor;
}

export function quoteVoyageOffer(letter: TravelInvitation, offer: VoyageOffer, currency: string, at = Date.now()) {
    if (offer.currency === currency) return { converted:roundAmount(offer.amount,currency), walletCurrency:currency, exchangeRate:1 };
    const rate = letter.approvedPlan?.content.itinerary?.exchangeRates?.find(row => row.from === offer.currency && row.to === currency);
    const rateSource = rate && letter.approvedPlan?.content.sources[rate.sourceNumber - 1];
    if (!rate || !rateSource || rate.asOf > voyageLocalDate(letter.approvedPlan!.content.itinerary!.timeZone,new Date(at))) return undefined;
    return { converted:roundAmount(offer.amount * rate.rate,currency), walletCurrency:currency, exchangeRate:rate.rate,
        rateDate:rate.asOf, rateSource };
}

export function planSelfFunding(letter: TravelInvitation) {
    const proposal = letter.proposal;
    const itinerary = letter.approvedPlan?.content.itinerary;
    if (!proposal || !itinerary) throw new Error('还没有已确认的自费计划。');
    const estimate = itinerary.estimatedBudget;
    if (!estimate || estimate.currency !== proposal.currency) throw new Error('请先让策划补齐钱包币种的全程预计开销。');
    // Each stop permits at most one approved purchase. Reserving the sum of the most expensive
    // options makes independent/offline receipts safe even if two stops arrive out of order.
    const stops = itinerary.stops.map(stop => {
        const offers = stop.offers?.filter(offer => {
            const quote = quoteVoyageOffer(letter,offer,proposal.currency);
            return quote && quote.converted > 0;
        });
        return stop.offers ? { ...stop, offers } : stop;
    });
    const maximumPurchases = stops.reduce((sum, stop) => sum + Math.max(0,...(stop.offers ?? []).map(offer =>
        quoteVoyageOffer(letter,offer,proposal.currency)!.converted)),0);
    const required = roundAmount(Math.max(estimate.amount, maximumPurchases),proposal.currency);
    if (required > proposal.budget) throw new Error('已审报价超过角色的预算，请调低消费或修改行程。');
    const offerPrices = stops.map(stop => (stop.offers ?? []).map(offer => quoteVoyageOffer(letter,offer,proposal.currency)!.converted));
    return { required, stops, funding:{mode:'self' as const,currency:proposal.currency,budget:required,offerPrices} };
}

/** The continuation uses the same budget envelope. If the old trip keeps running, its
 * outstanding hold must still cover receipts which haven't reached this device. */
export function remainingVoyageBudget(parent:TravelInvitation, wallet:CharWalletProfile | null | undefined, replacing:boolean) {
    const proposal = parent.proposal;
    if (!proposal || !wallet || walletCurrency(wallet) !== proposal.currency || wallet.charId !== parent.charId ||
        !parent.journey || parent.journey.detached) throw new Error('无法核对原旅行的钱包与预算，请先查看原手帐。');
    const paid = parent.journey.experiences.reduce((sum,entry) => sum + (entry.purchase?.charged ?? 0),0);
    const hold = wallet.accounts.find(account => account.id === holdId(parent.journey!.jobId))?.balance ?? 0;
    const cash = wallet.accounts.find(account => account.type === 'cash')?.balance ?? 0;
    const available = Math.min(proposal.budget - paid - (replacing ? 0 : hold), cash + (replacing ? hold : 0));
    return {budget:roundAmount(Math.max(0,available),proposal.currency),currency:proposal.currency};
}

export function checkAmendmentFunding(child:TravelInvitation,parent:TravelInvitation | undefined,wallet:CharWalletProfile | null | undefined,replacing:boolean) {
    if (!child.amendmentOrigin) return;
    if (!parent || child.charId !== parent.charId || child.amendmentOrigin.id !== parent.id ||
        child.amendmentOrigin.digest !== parent.approvedPlan?.digest || child.proposal?.currency !== parent.proposal?.currency)
        throw new Error('新行程的付款方式与原旅行不符，请核对申请。');
    if (!parent.proposal) return;
    const available = remainingVoyageBudget(parent,wallet,replacing);
    if (planSelfFunding(child).required > available.budget) throw new Error('扣除已发生与仍在预留的旅费后，新行程可用 ' + available.budget + ' ' + available.currency + '，请调整报价。');
}

export function reserveVoyageFunds(profile: CharWalletProfile | undefined, jobId: string, required: number, currency: string) {
    if (!profile) throw new Error('自费旅行需要已有的钱包档案。');
    if (walletCurrency(profile) !== currency) throw new Error('钱包币种和已审预算不一致，请重新确认。');
    const cash = profile.accounts.find(account => account.type === 'cash');
    if (required > (cash?.balance ?? 0)) throw new Error('零钱不足以预留这次旅行的预算，可以修改行程或推迟出发。');
    if (profile.accounts.some(account => account.id === holdId(jobId))) throw new Error('钱包中已有这次旅行的预留款，请核对行程。');
    if (cash) cash.balance = Math.round((cash.balance - required) * 1000) / 1000;
    profile.accounts.push({ id:holdId(jobId),type:'savings', name:'旅行预留款',balance:required });
    profile.intuition = buildWalletIntuition(profile);
    return profile;
}

export function settleVoyageOffer(letter: TravelInvitation, offer: VoyageOffer, profile?: CharWalletProfile, at = Date.now()) {
    const currency = letter.proposal?.currency ?? walletCurrency(profile);
    const quote = quoteVoyageOffer(letter,offer,currency,at);
    const charged = letter.proposal ? quote?.converted : 0;
    if (charged === undefined || (letter.proposal && charged <= 0)) throw new Error('缺少已审核的旅行汇率，无法扣款。');
    if (letter.proposal) {
        const hold = profile?.accounts.find(account => account.id === holdId(letter.journey!.jobId));
        if (!profile || !hold || hold.balance < charged) throw new Error('旅行预留款不足，无法核对这笔消费。');
        hold.balance = roundAmount(hold.balance - charged,currency);
        profile.intuition = buildWalletIntuition(profile);
    }
    return { name:offer.label,currency:offer.currency,amount:offer.amount,souvenir:offer.kind === 'souvenir',charged,...quote };
}

export function releaseVoyageFunds(profile: CharWalletProfile | undefined, jobId: string) {
    const hold = profile?.accounts.find(account => account.id === holdId(jobId));
    if (!profile || !hold) return;
    let cash = profile.accounts.find(account => account.type === 'cash');
    if (!cash) { cash = {id:'voyage-refund/' + jobId,type:'cash',name:'零钱',balance:0}; profile.accounts.push(cash); }
    cash.balance = Math.round((cash.balance + hold.balance) * 1000) / 1000;
    profile.accounts = profile.accounts.filter(account => account !== hold);
    profile.intuition = buildWalletIntuition(profile);
}

export function hasVoyageReserve(profile: CharWalletProfile | null) {
    return !!profile?.accounts.some(account => account.id.startsWith('voyage-reserve/'));
}

/** Delayed chat deliveries are charged according to the journey at message time. */
export async function wasTravelingWhenSent(charId:string, timestamp:number) {
    await loadVoyageLives();
    return inVoyagePaymentWindow(charId,timestamp);
}

const result = <T>(request:IDBRequest<T>) => new Promise<T>((resolve,reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

/** Register the intent and its wallet hold together before the network call; a retry reuses both. */
export async function beginSelfFundedJourney(letter: TravelInvitation, jobId:string): Promise<void> {
    await enqueueWalletOp(async () => {
        const db = await openDB();
        const tx = db.transaction(['assets','char_wallets'],'readwrite');
        const done = new Promise<void>((resolve,reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('预留旅费失败。'));
        });
        try {
            const store = tx.objectStore('assets'), wallets = tx.objectStore('char_wallets'), key = VOYAGE_INVITE_PREFIX + letter.id;
            const [row, wallet] = await Promise.all([result(store.get(key)),result<CharWalletProfile | undefined>(wallets.get(letter.charId))]);
            const current: TravelInvitation | undefined = row && JSON.parse(row.data);
            if (!current || !current.proposal || current.approvedPlan?.digest !== letter.approvedPlan?.digest || current.charId !== letter.charId
                || current.journey && (current.journey.jobId !== jobId || current.journey.detached || current.journey.status === 'cancelled')) throw new Error('这封旅行申请已更新。');
            if (!current.journey) {
                const self = planSelfFunding(current);
                if (current.amendmentOrigin) {
                    const source = await result(store.get(VOYAGE_INVITE_PREFIX + current.amendmentOrigin.id));
                    const parent:TravelInvitation | undefined = source && JSON.parse(source.data);
                    if (parent?.continuedBy?.letterId !== current.id || parent.continuedBy.digest !== current.approvedPlan?.digest)
                        throw new Error('尚未确认接上这段行程。');
                    checkAmendmentFunding(current,parent,wallet,false);
                }
                wallets.put(reserveVoyageFunds(wallet,jobId,self.required,self.funding.currency));
                current.journeyConsent = true;
                current.journey = { jobId,status:'scheduled',registrationPending:true,registeredAt:Date.now(),experiences:[] };
                store.put({id:key,data:JSON.stringify(current)});
            }
            await done;
        } catch (error) {
            try { tx.abort(); } catch { /* already aborted */ }
            await done.catch(() => undefined);
            throw error;
        }
    });
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED,{detail:{charId:letter.charId}}));
}

export async function finishCancelledJourney(letter:TravelInvitation) {
    const db = await openDB();
    return enqueueWalletOp(async () => {
        const tx = db.transaction(['assets','char_wallets'],'readwrite');
        const done = new Promise<void>((resolve,reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('返还旅行预留款失败。'));
        });
        try {
            const store = tx.objectStore('assets'), wallets = tx.objectStore('char_wallets'), key = VOYAGE_INVITE_PREFIX + letter.id;
            const [row,wallet] = await Promise.all([result(store.get(key)),result<CharWalletProfile | undefined>(wallets.get(letter.charId))]);
            const saved: TravelInvitation | undefined = row && JSON.parse(row.data);
            if (!saved?.journey || saved.journey.jobId !== letter.journey?.jobId || saved.charId !== letter.charId || saved.journey.detached) throw new Error('旅程已变动。');
            if (saved.proposal && wallet) { releaseVoyageFunds(wallet,saved.journey.jobId); wallets.put(wallet); }
            if (saved.journey.status !== 'completed') {
                saved.journey = {...saved.journey,registrationPending:false,cancellationRequested:false,status:'cancelled',cancelledAt:Date.now()};
                saved.journeyConsent = false;
                store.put({id:key,data:JSON.stringify(saved)});
            }
            await done;
            if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED,{detail:{charId:letter.charId}}));
            return saved;
        } catch (error) {
            try { tx.abort(); } catch { /* already aborted */ }
            await done.catch(() => undefined);
            throw error;
        }
    });
}
