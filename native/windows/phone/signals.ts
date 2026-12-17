export interface Pulse {
    event:'start'|'permission'|'stop'|'cancel';
    session:string; turn?:string|null; at:number;
}
interface Activity {
    turn?:string|null; at:number; event:Pulse['event'];
}
const ttl=15*60_000;
const describe=(event:Pulse['event'])=>({
    start:'有新一轮请求',permission:'有权限请求',stop:'一轮回复已停下',cancel:'本轮已中断',
})[event];
export class Signals {
    private readonly sessions=new Map<string,Activity>();
    private readonly finished=new Map<string,number>();
    private last?:{pulse:Pulse,until:number};
    private activeUntil=0;

    accept(pulse:Pulse,now:number) {
        this.expire(now);
        if(now-pulse.at>60_000||pulse.at>now+2000)return false;
        const current=this.sessions.get(pulse.session);
        const turn=pulse.session+'/'+pulse.turn;
        const end=pulse.event==='stop'||pulse.event==='cancel';
        if(pulse.turn&&this.finished.has(turn))return false;
        if(current){
            if(pulse.at<current.at || pulse.at===current.at&&pulse.event===current.event)return false;
            if(pulse.event!=='start'&&current.turn&&pulse.turn&&current.turn!==pulse.turn)return false;
            if(pulse.turn&&pulse.turn===current.turn&&pulse.event==='start')return false;
            if(pulse.event===current.event&&pulse.turn===current.turn&&pulse.at-current.at<1000)return false;
        }
        if(end&&pulse.turn)this.finished.set(turn,pulse.at);
        if(end&&!pulse.turn&&current?.turn)return false;
        const state={turn:pulse.turn??(pulse.event==='permission'?current?.turn:null),at:pulse.at,event:pulse.event};
        this.sessions.set(pulse.session,state);
        this.last={pulse,until:now+(pulse.event==='permission'?16000:6000)};
        this.activeUntil=now+ttl;
        return true;
    }
    private expire(now:number) {
        for(const [id,session] of this.sessions)if(now-session.at>ttl)this.sessions.delete(id);
        for(const [id,at] of this.finished)if(now-at>ttl)this.finished.delete(id);
        if(this.last&&this.last.until<=now)this.last=undefined;
    }
    read(now:number){
        this.expire(now);
        let active=0;
        for(const state of this.sessions.values())if(state.event==='start'||state.event==='permission')active++;
        return {active,label:this.last?describe(this.last.pulse.event):'',recent:this.activeUntil>now};
    }
}
export function windowRatio(width:number,height:number){
    return Math.min(1,width/360,height/720);
}
