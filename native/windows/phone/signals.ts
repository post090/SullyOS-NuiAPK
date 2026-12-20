export interface Pulse {
    event:'start'|'permission'|'stop'|'cancel';
    session:string; turn?:string|null; at:number;
}
type Activity=Pulse & {uncertain:boolean};
const freshness=15*60_000;
const packetAge=60_000;
const hintDuration={start:6000,permission:16000,stop:6000,cancel:6000};
const describe=(event:Pulse['event'])=>({
    start:'正在处理请求',permission:'有权限请求',stop:'一轮回复已停下',cancel:'本轮已中断',
})[event];
export class Signals {
    private readonly open=new Map<string,Activity>();
    private readonly finished=new Set<string>();
    private last?:Pulse;
    private outcome='';
    private previousPoll?:number;
    private lost=false;

    accept(pulse:Pulse,now:number) {
        const {event,session,turn,at}=pulse;
        if(now-at>=packetAge||at>now+2000)return false;
        const end=event==='stop'||event==='cancel';
        const anonymous=session+'/';
        let key=anonymous+(turn??'');
        if(this.finished.has(key)&&(turn||event!=='start'))return false;
        let current=this.open.get(key);
        if(!current&&event!=='start'){
            const same=[...this.open.values()].filter(item=>item.session===session);
            if(turn){
                current=this.open.get(anonymous);
                if(!current&&same.length&&end)return false;
            }else if(same.length){
                if(end||same.length>1){
                    for(const item of same)if(item.at<=at)item.uncertain=true;
                    if(this.last?.session===session)this.last=undefined;
                    return false;
                }
                current=same[0];
                key=anonymous+current.turn;
            }
        }
        if(current&&(at<current.at||event==='start'))return false;
        if(current&&event===current.event&&at-current.at<1000&&!current.uncertain)return false;
        if(current&&!current.turn)this.open.delete(anonymous);
        if(end){
            this.open.delete(key);
            this.finished.add(key);
            this.outcome=describe(event);
            this.last=pulse;
        }else{
            this.finished.delete(anonymous);
            const item={...pulse,turn:turn??current?.turn,uncertain:false};
            this.open.set(key,item);
            this.outcome='';
            this.last=item;
        }
        return true;
    }

    poll(pulses:Pulse[],now:number,muted:boolean,lost=false,mutedUntil=-Infinity){
        const gap=this.previousPoll!==undefined&&(now<this.previousPoll||now-this.previousPoll>=packetAge);
        this.previousPoll=now;
        if(gap||lost){
            for(const item of this.open.values())item.uncertain=true;
            this.last=undefined;
        }
        this.lost ||= lost;
        const requests=new Set<Pulse>();
        let changed=false;
        for(const pulse of pulses.sort((a,b)=>a.at-b.at)){
            if(!this.accept(pulse,now))continue;
            changed=true;
            if(this.last?.event==='permission')requests.add(this.last);
        }
        if(requests.size){
            for(const item of this.open.values()){
                if(requests.has(item)&&!item.uncertain&&item.at>mutedUntil&&now-item.at<hintDuration.permission)this.last=item;
            }
        }
        if(muted||(this.last&&this.last.at<=mutedUntil))this.last=undefined;
        const view=this.read(now);
        return {view,notify:changed&&view.label?this.last?.event:undefined};
    }
    read(now:number){
        let busy=0,waiting=0,uncertain=0;
        for(const item of this.open.values()){
            if(now-item.at>=freshness||now<item.at-2000)item.uncertain=true;
            if(item.uncertain)uncertain++;
            else if(item.event==='permission')waiting++;
            else busy++;
        }
        const parts=[];
        if(busy)parts.push('忙碌 '+busy);
        if(waiting)parts.push('等待授权 '+waiting);
        if(uncertain)parts.push('待确认 '+uncertain);
        if(this.lost)parts.push('有事件丢失，待确认');
        if(this.outcome)parts.push(this.outcome);
        if(this.last&&now-this.last.at>=hintDuration[this.last.event])this.last=undefined;
        return {active:this.open.size,label:this.last?describe(this.last.event):'',summary:parts.join('  ')||'监听中，尚未收到事件'};
    }
}
export function windowRatio(width:number,height:number){
    return Math.min(1,width/360,height/720);
}
