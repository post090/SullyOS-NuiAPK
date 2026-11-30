import type { VoyageBranchOption, VoyageItinerary } from './itinerary';

type Route = Pick<VoyageItinerary, 'stops' | 'branches'>;
type Selections = ReadonlyMap<number, string>;

// Main station IDs remain compatible with old journals. Alternate IDs never depend on
// which option wins, so retries, purchases and photo references have a stable address.
function alternatives(route: Route) {
    let offset = route.stops.length;
    return (route.branches ?? []).flatMap(branch => branch.options.map(option => {
        const first = offset;
        offset += option.stops.length;
        return { branch, option, first };
    }));
}

export function voyageStationCount(route: Route) {
    return route.stops.length + (route.branches ?? []).reduce((sum, branch) =>
        sum + branch.options.reduce((count, option) => count + option.stops.length, 0), 0);
}

export function voyageStationByIndex(route: Route, index: number) {
    if (index < route.stops.length) return route.stops[index];
    const alt = alternatives(route).find(({first, option}) => index >= first && index < first + option.stops.length);
    return alt?.option.stops[index - alt.first];
}

export function voyageRouteIndexes(route: Route, selections: Selections) {
    const options = alternatives(route);
    const result: number[] = [];
    for (let i = 0; i < route.stops.length; i++) {
        result.push(i);
        const selected = options.find(({branch, option}) => branch.atStop === i && option.id === selections.get(i));
        if (selected) {
            result.push(...selected.option.stops.map((_, offset) => selected.first + offset));
            i = selected.branch.rejoinAt - 1;
        }
    }
    return result;
}

export function voyageRouteStop(route: Route, index: number, selections: Selections) {
    const stop = voyageStationByIndex(route, index);
    const connection = voyageRejoinOption(route, index, selections);
    return stop && connection ? { ...stop, route: connection.rejoinRoute } : stop;
}

export function voyageRejoinOption(route: Route, index: number, selections: Selections): VoyageBranchOption | undefined {
    if (index >= route.stops.length && index !== voyageStationCount(route)) return;
    const target = index === voyageStationCount(route) ? route.stops.length : index;
    const branch = route.branches?.find(item => item.rejoinAt === target);
    return branch?.options.find(option => option.id === selections.get(branch.atStop));
}

export function voyageSelections(receipts: readonly {stopIndex: number; branchChoice?: string}[]) {
    return new Map(receipts.flatMap(entry => entry.branchChoice ? [[entry.stopIndex, entry.branchChoice] as const] : []));
}
