import {expect,it} from 'vitest';
import {Signals,windowRatio} from './signals';

it('keeps separate turns, refuses repeats and late stops, and retains unresolved work',()=>{
    const s=new Signals();
    const event=(session:string,turn:string,at:number,event:'start'|'permission'|'stop'|'cancel')=>s.accept({session,turn,event,at},at);
    expect(event('a','one',1,'start')).toBe(true);
    expect(event('a','one',2,'start')).toBe(false);
    event('b','two',3,'start');
    expect(s.read(3).active).toBe(2);
    expect(event('a','one',4,'stop')).toBe(true);
    expect(s.read(4)).toMatchObject({active:1,label:'一轮回复已停下'});
    expect(event('a','one',5,'stop')).toBe(false);
    event('a','next',6,'start');
    expect(event('a','one',7,'cancel')).toBe(false);
    expect(event('a','next',8,'permission')).toBe(true);
    expect(s.read(9)).toMatchObject({active:2,label:'有权限请求'});
    expect(s.read(18000).label).toBe('');
    expect(event('a','next',18001,'cancel')).toBe(true);
    expect(s.read(18001).active).toBe(1);
    expect(s.read(1e7)).toMatchObject({active:1,label:'',summary:expect.stringContaining('待确认 1')});
    expect(event('a','one',1e7,'start')).toBe(false);
    expect(event('b','two',1e7,'stop')).toBe(true);
    expect(s.read(1e7).active).toBe(0);
});
it('ignores stale packets, preserves a known turn on untargeted completion and does not treat a stop as success',()=>{
    const s=new Signals();
    expect(s.accept({session:'s',at:0,event:'stop'},1e6)).toBe(false);
    s.accept({session:'s',at:1,turn:'known',event:'start'},5);
    expect(s.accept({session:'s',at:6,event:'stop'},6)).toBe(false);
    expect(s.read(7)).toMatchObject({active:1,summary:'待确认 1'});
    expect(s.accept({session:'s',at:7,event:'stop',turn:'known'},7)).toBe(true);
    expect(s.read(8).label).not.toMatch(/完成|成功|通过/);
});
it('ages busy and waiting turns independently without inventing outcomes',()=>{
    const s=new Signals();
    const start={session:'a',turn:'x',at:0,event:'start'} as const;
    s.accept(start,0);
    s.accept({...start,turn:'y',event:'permission',at:100},100);
    expect(s.read(20000)).toEqual({active:2,label:'',summary:'忙碌 1  等待授权 1'});
    expect(s.read(900000).summary).toBe('等待授权 1  待确认 1');
    expect(s.read(900100)).toEqual({active:2,label:'',summary:'待确认 2'});
    expect(s.accept({...start,at:900101},900101)).toBe(false);
    expect(s.accept({...start,event:'cancel',at:900102},900102)).toBe(true);
    expect(s.read(900102)).toMatchObject({active:1,label:'本轮已中断'});
    expect(s.accept({...start,turn:'y',event:'stop',at:900103},900103)).toBe(true);
    expect(s.read(920000)).toEqual({active:0,label:'',summary:'一轮回复已停下'});
});
it('binds an anonymous start to a later turn and keeps an unscoped permission on the same turn',()=>{
    const s=new Signals();
    s.accept({session:'a',event:'start',at:1},1);
    s.accept({session:'a',turn:'x',event:'permission',at:2},2);
    expect(s.read(2)).toMatchObject({active:1,summary:'等待授权 1'});
    expect(s.accept({session:'a',event:'permission',at:3},3)).toBe(false);
    expect(s.accept({session:'a',turn:'x',event:'stop',at:4},4)).toBe(true);
    expect(s.read(4).active).toBe(0);
});
it('does not replay notices across quiet mode, lost packets, or a sleeping poller',()=>{
    const s=new Signals();
    const request={session:'a',turn:'x',event:'permission',at:1} as const;
    expect(s.poll([request],1,true)).toEqual({view:{active:1,label:'',summary:'等待授权 1'},notify:undefined});
    expect(s.poll([],2,false).view.label).toBe('');
    expect(s.poll([{...request,turn:'y',at:3}],4,false,false,4).notify).toBeUndefined();
    expect(s.poll([],75000,false).view).toEqual({active:2,label:'',summary:'待确认 2'});
    expect(s.poll([{...request,event:'cancel',at:75001}],75001,false).notify).toBe('cancel');
    expect(s.poll([],75002,false,true).view.summary).toContain('有事件丢失，待确认');
});
it('keeps a pending permission visible when another turn starts in the same poll',()=>{
    const s=new Signals();
    const {view,notify}=s.poll([
        {session:'a',turn:'x',event:'permission',at:1},
        {session:'a',turn:'y',event:'start',at:2},
    ],3,false);
    expect(notify).toBe('permission');
    expect(view).toEqual({active:2,label:'有权限请求',summary:'忙碌 1  等待授权 1'});
});
it('orders a batch and never notifies about a permission already interrupted or a repeated stop',()=>{
    const s=new Signals();
    const permission={session:'a',turn:'x',event:'permission',at:1} as const;
    const stop={...permission,event:'stop',at:2} as const;
    expect(s.poll([stop,permission],3,false).notify).toBe('stop');
    expect(s.poll([stop],4,false).notify).toBeUndefined();
    expect(s.poll([{...permission,turn:'y',at:5},{...permission,turn:'y',event:'cancel',at:6}],7,false).notify).toBe('cancel');
    expect(s.read(7).active).toBe(0);
});
it('keeps a phone-sized CSS viewport on a low-resolution desktop',()=>{
    for(const [width,height] of [[280,560],[385,779],[460,890]]){
        const ratio=windowRatio(width,height);
        expect(width/ratio).toBeGreaterThanOrEqual(360);
        expect(height/ratio).toBeGreaterThanOrEqual(720);
        expect(ratio).toBeLessThanOrEqual(1);
    }
});
