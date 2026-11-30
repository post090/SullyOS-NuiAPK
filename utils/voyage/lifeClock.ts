import type { TravelInvitation } from './letter';

// A page is pinned to one SullyOS user space. Only registered journeys can supersede residence.
let registrations: TravelInvitation[] = [];
type PaymentWindow = {startDate:string;endDate:string;timeZone:string;registeredAt:number;endedAt?:number};
let paymentWindows = new Map<string,PaymentWindow[]>();

export function replaceVoyageRegistrations(letters: TravelInvitation[]) {
    const active:TravelInvitation[] = [];
    const windows = new Map<string,PaymentWindow[]>();
    for (const letter of letters) {
        const journal = letter.journey, dates = letter.approvedPlan?.travelDates;
        if (!journal || journal.detached || journal.registrationPending || !dates) continue;
        try { voyageLocalDate(dates.timeZone,new Date(journal.registeredAt)); } catch { continue; }
        if (journal.status === 'scheduled' || journal.status === 'traveling') active.push(letter);
        const rows = windows.get(letter.charId) ?? [];
        rows.push({...dates, registeredAt:journal.registeredAt, endedAt:journal.cancelledAt ?? journal.completedAt});
        windows.set(letter.charId,rows);
    }
    registrations = active;
    paymentWindows = windows;
}

export function inVoyagePaymentWindow(charId:string, timestamp:number) {
    return paymentWindows.get(charId)?.some(window => {
        if (timestamp < window.registeredAt || window.endedAt !== undefined && timestamp > window.endedAt) return false;
        const day = voyageLocalDate(window.timeZone,new Date(timestamp));
        return day >= window.startDate && day <= window.endDate;
    }) ?? false;
}

const calendars = new Map<string, Intl.DateTimeFormat>();
export function voyageLocalDate(timeZone: string, at: Date): string {
    let calendar = calendars.get(timeZone);
    if (!calendar) {
        calendar = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
        calendars.set(timeZone, calendar);
    }
    const parts = calendar.formatToParts(at);
    const field = (name: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === name)?.value;
    return [field('year'), field('month'), field('day')].join('-');
}

export function activeVoyageAt(charId?: string, at = new Date()): TravelInvitation | undefined {
    return registrations.find(letter => {
        if (letter.charId !== charId) return false;
        const dates = letter.approvedPlan!.travelDates!;
        const localDate = voyageLocalDate(dates.timeZone, at);
        return localDate >= dates.startDate && localDate <= dates.endDate;
    });
}

export function nextScheduledVoyage(charId:string,at=new Date()):TravelInvitation|undefined {
    return registrations.filter(letter=>letter.charId===charId && letter.journey?.status==='scheduled' &&
        letter.approvedPlan!.travelDates!.startDate>voyageLocalDate(letter.approvedPlan!.travelDates!.timeZone,at))
        .sort((a,b)=>a.approvedPlan!.travelDates!.startDate.localeCompare(b.approvedPlan!.travelDates!.startDate))[0];
}
