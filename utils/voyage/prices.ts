import type { TravelInvitation } from './letter';
import type { VoyageOffer, VoyageStop } from './itinerary';
import { voyageLocalDate } from './lifeClock';

const fractionDigits = (currency: string) => new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits ?? 2;
export function roundAmount(amount: number, currency: string) {
    const factor = 10 ** fractionDigits(currency);
    const rounded = Math.round((amount + Number.EPSILON) * factor);
    if (!Number.isSafeInteger(rounded) || rounded < 0) throw new Error('旅行消费金额无法核对。');
    return rounded / factor;
}

export function quoteVoyageOffer(letter: Pick<TravelInvitation, 'approvedPlan' | 'proposal'>, offer: VoyageOffer, currency: string, at = Date.now()) {
    if (offer.currency === currency) return { converted:roundAmount(offer.amount,currency), walletCurrency:currency, exchangeRate:1 };
    const rate = letter.approvedPlan?.content.itinerary?.exchangeRates?.find(row => row.from === offer.currency && row.to === currency);
    const rateSource = rate && letter.approvedPlan?.content.sources[rate.sourceNumber - 1];
    if (!rate || !rateSource || rate.asOf > voyageLocalDate(letter.approvedPlan!.content.itinerary!.timeZone,new Date(at))) return undefined;
    return { converted:roundAmount(offer.amount * rate.rate,currency), walletCurrency:currency, exchangeRate:rate.rate,
        rateDate:rate.asOf, rateSource };
}

export function planSelfFunding(letter: Pick<TravelInvitation, 'approvedPlan' | 'proposal'>) {
    const proposal = letter.proposal;
    const itinerary = letter.approvedPlan?.content.itinerary;
    if (!proposal || !itinerary) throw new Error('还没有已确认的自费计划。');
    const estimate = itinerary.estimatedBudget;
    if (!estimate || estimate.currency !== proposal.currency) throw new Error('请先让策划补齐钱包币种的全程预计开销。');
    // Each stop permits at most one approved purchase. Reserving the sum of the most expensive
    // options makes independent/offline receipts safe even if two stops arrive out of order.
    const priceStop = (stop:VoyageStop) => {
        const offers = stop.offers?.filter(offer => {
            const quote = quoteVoyageOffer(letter,offer,proposal.currency);
            return quote && quote.converted > 0;
        });
        return stop.offers ? { ...stop, offers } : stop;
    };
    const stops = itinerary.stops.map(priceStop);
    const branches = itinerary.branches?.map(node => ({...node, options:node.options.map(option => ({
        ...option, stops:option.stops.map(priceStop)
    }))}));
    const allStops = [...stops,...(branches ?? []).flatMap(b => b.options.flatMap(o => o.stops))];
    const maxCost = (stops:VoyageStop[]) => stops.reduce((sum, stop) => sum + Math.max(0,...(stop.offers ?? []).map(offer =>
        quoteVoyageOffer(letter,offer,proposal.currency)!.converted)),0);
    let maximumPurchases = maxCost(stops);
    for (const node of branches ?? []) {
        const defaultCost = maxCost(stops.slice(node.atStop+1,node.rejoinAt));
        maximumPurchases += Math.max(defaultCost,...node.options.map(option => maxCost(option.stops))) - defaultCost;
    }
    const required = roundAmount(Math.max(estimate.amount, maximumPurchases),proposal.currency);
    if (required > proposal.budget) throw new Error('已审报价超过角色的预算，请调低消费或修改行程。');
    const offerPrices = allStops.map(stop => (stop.offers ?? []).map(offer => quoteVoyageOffer(letter,offer,proposal.currency)!.converted));
    return { required, stops, branches, funding:{mode:'self' as const,currency:proposal.currency,budget:required,offerPrices} };
}
