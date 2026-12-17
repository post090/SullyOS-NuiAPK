export type Needs = Record<'food'|'energy'|'social'|'fun',number>;
export const petBedtime = (hour:number) => hour >= 22 || hour < 8;
export const petDueForSleep = (hour:number,energy:number) => petBedtime(hour)||energy<30;
export const petReadyToWake = (hour:number,energy:number) => !petBedtime(hour)&&energy>=75;
export const petStepSeconds = (elapsed:number) => Math.max(0,Math.min(elapsed,1));
const bound = (n:number)=>Math.max(0,Math.min(100,n));
export function spendPetNeeds(needs:Needs,seconds:number) {
    needs.food=bound(needs.food-seconds*.018);
    needs.energy=bound(needs.energy-seconds*.014);
    needs.social=bound(needs.social-seconds*.012);
    needs.fun=bound(needs.fun-seconds*.02);
}
export function recoverPetEnergy(needs:Needs,seconds:number) {
    needs.energy=bound(needs.energy+seconds*.6);
}
