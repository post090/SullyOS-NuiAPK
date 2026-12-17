import type { JobPosition } from '../types';
import { getLocalDateKey } from './localDate';

export function jobCalendar(positions: JobPosition[]) {
    return positions.flatMap(p=>{
        if (p.stage === 'rejected' || p.stage === 'offer') return [];
        const times = new Set<number>();
        for (const round of p.rounds ?? []) {
            if (round.kind === 'interview' && round.at && (round.status === 'scheduled' || round.status === 'pending')) times.add(round.at);
        }
        if (p.interviewAt) times.add(p.interviewAt);
        const entries = [...times].map(at => ({at, label:'面试'}));
        if (p.deadlineAt && !p.submittedAt) entries.push({at:p.deadlineAt,label:'投递截止'});
        return entries.map(({at,label})=>{
            const date = new Date(at);
            return { id:p.id+'/'+label+'/'+at, kind:'job' as const, date:getLocalDateKey(date), personal:true,
                title:date.toTimeString().slice(0,5)+' '+label, characterId:'' };
        });
    });
}
