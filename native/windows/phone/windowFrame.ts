import {useEffect,useRef,useState,type PointerEvent as ReactPointerEvent} from 'react';

type Command=<T=void>(name:string,args?:Record<string,unknown>)=>Promise<T>;
export const control:Command=(name,args)=>{
    const invoke=(window as Window & {sullyControl?:Command}).sullyControl;
    return invoke?invoke(name,args):Promise.reject(new Error('Shell unavailable'));
};

type Position=[number,number];
type Size={percent:number;min:number;max:number;position:Position};
export const edges=['n','ne','e','se','s','sw','w','nw'] as const;
type Edge=typeof edges[number];
type Drag={id:number;target:HTMLElement;dirty:boolean;running:boolean;ended:boolean;size?:Size};
export const settingsKey='nui:win:shell:v1';
const defaults={percent:100,pinned:false,quiet:false,listen:false};
export type Preferences=typeof defaults & {position?:Position};

export function initialPrefs():Preferences{
    let value;
    try{value=JSON.parse(localStorage.getItem(settingsKey)??'null');}
    catch{return defaults;}
    if(!value||typeof value!=='object')return defaults;
    const {percent,position,pinned,quiet,listen}=value;
    const saved=Array.isArray(position)&&position.length===2&&position.every(n=>Number.isInteger(n)&&Math.abs(n)<2**31);
    return {
        percent:typeof percent==='number'&&percent>0&&percent<=160?percent:100,
        position:saved?position as Position:undefined,
        pinned:pinned===true,quiet:quiet===true,listen:listen===true,
    };
}

export function useWindowFrame(pet:boolean,prefs:Preferences,update:(patch:Partial<Preferences>)=>void,flash:(message:string)=>void){
    const [size,setSize]=useState<Size>();
    const [edge,setEdge]=useState<Edge>();
    const [busy,setBusy]=useState(false);
    const [top,setTop]=useState<boolean>();
    const [pinning,setPinning]=useState(false);
    const drag=useRef<Drag>();
    const lastSaved=useRef<Size>();
    const layoutId=useRef(0);
    const topId=useRef(0);
    const latest=useRef({pet,prefs});
    latest.current={pet,prefs};

    const save=(frame:Size)=>{
        setSize(frame);
        const last=lastSaved.current;
        if(last&&last.percent===frame.percent&&last.position[0]===frame.position[0]&&last.position[1]===frame.position[1])return;
        lastSaved.current=frame;
        update({percent:frame.percent,position:frame.position});
    };
    const fit=async(percent?:number,center=false,restore=false)=>{
        const {pet,prefs}=latest.current;
        const id=++layoutId.current;
        setBusy(true);
        try{
            const frame=await control<Size>('window_layout',{request:{
                kind:'fit',pet,percent:percent??prefs.percent,center,saved:restore?prefs.position:undefined,
            }});
            if(id===layoutId.current&&!pet)save(frame);
        }catch(error){
            if(id===layoutId.current&&error!=='minimized')flash('窗口大小调整失败');
        }finally{
            if(id===layoutId.current)setBusy(false);
        }
    };
    const pin=async(value:boolean,manual=false)=>{
        const id=++topId.current;
        setPinning(true);
        try{
            const actual=await control<boolean>('window_top',{value});
            if(id!==topId.current)return;
            setTop(actual);
            if(actual!==value)flash('置顶状态未改变');
            else if(manual){
                flash(actual?'已置顶':'已取消置顶');
                update({pinned:actual});
            }
        }catch{
            if(id!==topId.current)return;
            try{
                const actual=await control<boolean>('window_top');
                if(id===topId.current){setTop(actual);flash('置顶操作失败');}
            }catch{
                if(id===topId.current){setTop(undefined);flash('无法确认置顶状态');}
            }
        }finally{
            if(id===topId.current)setPinning(false);
        }
    };

    const release=(d:Drag)=>{
        d.ended=true;
        d.dirty=false;
        if(d.target.hasPointerCapture(d.id))d.target.releasePointerCapture(d.id);
        setEdge(undefined);
        if(!d.running){
            drag.current=undefined;
            if(d.size)save(d.size);
        }
    };
    const flush=async(d:Drag,start?:Edge)=>{
        d.running=true;
        try{
            if(start)await control('window_layout',{request:{kind:'start',edge:start}});
            while(d.dirty&&drag.current===d){
                d.dirty=false;
                const frame=await control<Size>('window_layout',{request:{kind:'resize'}});
                if(drag.current===d){
                    d.size=frame;
                    setSize(frame);
                }
            }
        }catch{
            if(drag.current===d){d.ended=true;flash('拖动调整大小失败');}
        }finally{
            d.running=false;
            if(drag.current===d&&d.ended)release(d);
        }
    };
    const startResize=(event:ReactPointerEvent<HTMLElement>,side:Edge)=>{
        if(event.button!==0||!event.isPrimary||drag.current||busy)return;
        event.preventDefault();
        const id=event.pointerId,target=event.currentTarget;
        target.setPointerCapture(id);
        const d={id,target,dirty:false,running:false,ended:false};
        drag.current=d;
        setEdge(side);
        void flush(d,side);
    };
    const moveResize=(event:ReactPointerEvent)=>{
        const d=drag.current;
        if(!d||d.ended||d.id!==event.pointerId)return;
        if(!(event.buttons&1)){release(d);return;}
        d.dirty=true;
        if(!d.running)void flush(d);
    };
    const endResize=(event:ReactPointerEvent)=>{
        const d=drag.current;
        if(d&&!d.ended&&d.id===event.pointerId)release(d);
    };

    useEffect(()=>{
        void fit(undefined,pet||!prefs.position,!pet);
        void pin(prefs.pinned||pet);
        let timer:number;
        const refresh=()=>{
            if(drag.current)return;
            window.clearTimeout(timer);
            timer=window.setTimeout(()=>{
                if(!drag.current)void fit();
            },220);
        };
        const blur=()=>{if(drag.current)release(drag.current);};
        window.addEventListener('sully:geometry',refresh);
        window.addEventListener('blur',blur);
        return ()=>{
            ++layoutId.current;
            ++topId.current;
            const d=drag.current;
            if(d){
                drag.current=undefined;
                if(d.target.hasPointerCapture(d.id))d.target.releasePointerCapture(d.id);
                setEdge(undefined);
            }
            window.clearTimeout(timer);
            window.removeEventListener('sully:geometry',refresh);
            window.removeEventListener('blur',blur);
        };
    },[pet]);

    const step=(delta:number)=>void fit((size?.percent??prefs.percent)+delta);
    return {
        edge,startResize,moveResize,endResize,top,pinning,togglePin:()=>void pin(!top,true),
        center:()=>void fit(undefined,true),reset:()=>void fit(100,true),
        smaller:()=>step(-5),larger:()=>step(5),percent:size?.percent,
        atMin:!!size&&size.percent<=size.min,atMax:!!size&&size.percent>=size.max,
        busy:busy||!!edge||!size,
    };
}
