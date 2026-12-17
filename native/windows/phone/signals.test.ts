import {expect,it} from 'vitest';
import {Signals,windowRatio} from './signals';

it('keeps separate turns, refuses repeats and late stops, and falls quiet over sleep',()=>{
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
    expect(s.read(1e7)).toEqual({active:0,label:'',recent:false});
});
it('ignores stale packets, preserves a known turn on untargeted completion and does not treat a stop as success',()=>{
    const s=new Signals();
    expect(s.accept({session:'s',at:0,event:'stop'},1e6)).toBe(false);
    s.accept({session:'s',at:1,turn:'known',event:'start'},5);
    expect(s.accept({session:'s',at:6,event:'stop'},6)).toBe(false);
    expect(s.read(7).active).toBe(1);
    expect(s.accept({session:'s',at:7,event:'stop',turn:'known'},7)).toBe(true);
    expect(s.read(8).label).not.toMatch(/完成|成功|通过/);
});
it('keeps a phone-sized CSS viewport on a low-resolution desktop',()=>{
    for(const [width,height] of [[280,560],[385,779],[460,890]]){
        const ratio=windowRatio(width,height);
        expect(width/ratio).toBeGreaterThanOrEqual(360);
        expect(height/ratio).toBeGreaterThanOrEqual(720);
        expect(ratio).toBeLessThanOrEqual(1);
    }
});
