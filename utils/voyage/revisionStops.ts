import type {VoyageItinerary, VoyageStop} from './itinerary';
import {voyageRouteIndexes, voyageRouteStop, voyageSelections} from './route';

export type RevisionStop = {stopIndex:number; to:number|null; reason?:string};
type Remaining = Pick<VoyageStop, 'place'|'day'|'startLocal'|'reviewLabel'> & {stopIndex:number};
type Route = Pick<VoyageItinerary,'stops'|'branches'>;

export function readRevisionStops(rows:unknown): RevisionStop[] {
    if (!Array.isArray(rows) || !rows.length || rows.length>48) throw new Error('请逐站核对原行程的去向');
    return rows.map(row=>{
        if (!Number.isInteger(row?.stopIndex) || row.stopIndex<0 || row.stopIndex>=48 ||
            (row.to!==null && (!Number.isInteger(row.to) || row.to<0 || row.to>=48)) ||
            (row.to===null && (typeof row.reason!=='string' || !row.reason.trim() || row.reason.length>100)))
            throw new Error('每站须指定新站序号，取消时请填 to=null 并写明原因');
        return {stopIndex:row.stopIndex,to:row.to,...(row.to===null && {reason:row.reason.trim()})};
    });
}

export function remainingStops(route:Route, anchor:number, receipts:readonly {stopIndex:number;branchChoice?:string}[]) {
    const choices=voyageSelections(receipts);
    const completed=new Set(receipts.map(e=>e.stopIndex));
    // Early clients sent only the stable alternate-station index.
    let offset=route.stops.length;
    for (const branch of route.branches ?? []) for (const option of branch.options) {
        if (anchor>=offset && anchor<offset+option.stops.length) choices.set(branch.atStop,option.id);
        offset+=option.stops.length;
    }
    const path=voyageRouteIndexes(route,choices);
    if (anchor!==-1 && !path.includes(anchor)) throw new Error('提出心愿的站点与已选路线不符');
    return path.slice(path.indexOf(anchor)+1).filter(i=>!completed.has(i)).map(stopIndex=>({
        ...voyageRouteStop(route,stopIndex,choices)!,stopIndex,
    }));
}

export function checkRevision(remaining:Remaining[], next:VoyageStop[], changes:RevisionStop[] = []) {
    const used=new Set<number>();
    const byId=new Map<number,RevisionStop>();
    for (const row of changes) {
        if (!remaining.some(s=>s.stopIndex===row.stopIndex) || byId.has(row.stopIndex) ||
            (row.to!==null && (!next[row.to] || used.has(row.to)))) throw new Error('站点已走过、重复或超出路线，请重新核对余程');
        if (row.to!==null) used.add(row.to);
        byId.set(row.stopIndex,row);
    }
    // In an unmapped replacement, reserve the new first stop before matching later visits to the same place.
    if (!changes.length && next.length && next.length===remaining.length && !remaining.some(s=>s.place===next[0].place)) {
        const {stopIndex}=remaining[0];
        byId.set(stopIndex,{stopIndex,to:0});
        used.add(0);
    }
    const missing:Remaining[]=[];
    for (const stop of remaining) {
        if (byId.has(stop.stopIndex)) continue;
        const to=next.findIndex((s,i)=>!used.has(i) && s.place===stop.place);
        if (to<0) missing.push(stop);
        else {
            used.add(to);
            byId.set(stop.stopIndex,{stopIndex:stop.stopIndex,to});
        }
    }
    if (missing.length) {
        throw new Error('补稿遗漏了'+missing.map(s=>'第'+s.day+'天的'+(s.reviewLabel || s.place)).join('、')+'。请保留这些站，替换或取消请在 revisionStops 逐站注明。');
    }
    return remaining.map(s=>{
        const row=byId.get(s.stopIndex)!;
        const from='第'+s.day+'天 '+s.startLocal+' '+(s.reviewLabel||s.place);
        if (row.to===null) return from+' 取消，'+row.reason;
        const dest=next[row.to];
        return from+' → 第'+dest.day+'天 '+dest.startLocal+' '+(dest.reviewLabel||dest.place);
    }).join('\n');
}
