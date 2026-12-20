import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CaretLeft,Minus,PushPinSimple,SlidersHorizontal,ArrowsOutCardinal,PawPrint,ArrowDown,Plus,X,DeviceMobile} from '@phosphor-icons/react';
import {Signals,windowRatio,type Pulse} from './signals';
import './shell.css';

type Command=<T=void>(name:string,args?:Record<string,unknown>)=>Promise<T>;
const invoke=(window as Window & {sullyControl?:Command}).sullyControl;
const control:Command=(name,args)=>invoke?invoke(name,args):Promise.reject(new Error('Shell unavailable'));
const native=(action:string,data:Record<string,unknown>={})=>control('window_action',{action,...data});
const defaults={percent:100,pinned:false,clear:false,quiet:false,listen:false};
type Preferences=typeof defaults;
const settingsKey='nui:win:shell:v1';
function initialPrefs():Preferences{
    const stored=localStorage.getItem(settingsKey);
    if(!stored)return defaults;
    let source:unknown;
    try{source=JSON.parse(stored);}catch{return defaults;}
    if(!source||typeof source!=='object')return defaults;
    const value=source as Record<string,unknown>;
    const percent=Number.isInteger(value.percent)&&Number(value.percent)>=65&&Number(value.percent)<=160?Number(value.percent):100;
    return {percent,pinned:value.pinned===true,clear:value.clear===true,quiet:value.quiet===true,listen:value.listen===true};
}

function Phone(){
    const [prefs,setPrefs]=useState(initialPrefs);
    const [pet,setPet]=useState(false);
    const [panel,setPanel]=useState(false);
    const [feedback,display]=useState('');
    const [locked,setLocked]=useState(true);
    const [state,setState]=useState({label:'',summary:'等待事件'});
    const mutedUntil=useRef(0);
    const [preview,showPreview]=useState('');
    const frame=useRef<HTMLIFrameElement>(null);
    const stage=useRef<HTMLDivElement>(null);
    const current=useRef({prefs,pet,locked});
    current.current={prefs,pet,locked};
    const timer=useRef<number>();
    const flash=(message:string)=>{
        window.clearTimeout(timer.current);display(message);
        timer.current=window.setTimeout(()=>display(''),3500);
    };
    const update=(patch:Partial<Preferences>)=>{
        const next={...current.current.prefs,...patch};
        setPrefs(next);
        try{localStorage.setItem(settingsKey,JSON.stringify(next));}
        catch{flash('窗口设置保存失败');}
    };
    const action=(name:string,data?:Record<string,unknown>)=>void native(name,data).catch(()=>flash('窗口操作未完成'));
    const post=(kind:string,enabled?:boolean)=>frame.current?.contentWindow?.postMessage({kind,enabled},location.origin);
    const switchTo=(next:boolean)=>{
        setPanel(false);
        if(!next)action('through',{value:false,pet:true});
        setPet(next);
    };
    const center=()=>action('layout',{pet:current.current.pet,scale:current.current.prefs.percent,value:true});
    const startDrag=(e:React.PointerEvent)=>{
        if(e.button===0)action('drag');
    };
    useEffect(()=>{
        const receive=(e:MessageEvent)=>{
            if(e.source!==frame.current?.contentWindow||e.origin!==location.origin)return;
            switch(e.data?.kind){
                case 'locked': setLocked(true);setPanel(false);showPreview('');break;
                case 'unlocked':setLocked(false);break;
                case 'busy':flash('请先结束当前操作并回到桌面');break;
                case 'no-pet':flash('请先在随行桌宠里安排自己或角色出勤');break;
                case 'read-error':flash('伙伴读取失败');break;
                case 'inbox':
                    if(!document.hasFocus()&&!current.current.prefs.quiet)
                        void control('native_notice',{kind:'inbox'}).catch(()=>flash('系统通知未送达'));
                    break;
                case 'dock':if(!current.current.locked)switchTo(true);break;
                case 'home':switchTo(false);break;
                case 'pet-ready':post('quiet',current.current.prefs.quiet);break;
            }
        };
        window.addEventListener('message',receive);
        const tray:Record<string,()=>void>={
            'sully:restore':()=>switchTo(false),
            'sully:center':center,
            'sully:quiet':()=>update({quiet:!current.current.prefs.quiet}),
            'sully:wake':()=>flash('已恢复鼠标操作'),
        };
        for(const [name,fn] of Object.entries(tray))window.addEventListener(name,fn);
        return ()=>{
            window.removeEventListener('message',receive);
            for(const [name,fn] of Object.entries(tray))window.removeEventListener(name,fn);
        };
    },[]);
    const previous=useRef(pet);
    useEffect(()=>{
        action('layout',{pet,scale:prefs.percent,value:previous.current!==pet});
        previous.current=pet;
        const resize=()=>{
            const node=stage.current;if(!node)return;
            const ratio=pet?1:windowRatio(node.clientWidth,node.clientHeight);
            node.style.setProperty('--screen-scale',String(ratio));
        };
        const observer=new ResizeObserver(resize);
        observer.observe(stage.current!);resize();
        return ()=>observer.disconnect();
    },[pet,prefs.percent]);
    useEffect(()=>{action('top',{value:prefs.pinned||pet});},[prefs.pinned,pet]);
    useEffect(()=>{if(pet)post('quiet',prefs.quiet);},[pet,prefs.quiet]);
    useEffect(()=>{
        mutedUntil.current=Date.now();
        setState(old=>old.label?{...old,label:''}:old);
    },[prefs.quiet,locked]);
    useEffect(()=>{
        let alive=true,running=false;
        const signals=new Signals();
        setState({label:'',summary:'等待事件'});
        const listen=async(enable?:boolean)=>{
            if(running)return;
            running=true;
            try {
                const {pulses,lost}=await control<{pulses:Pulse[],lost:boolean}>('status_events',{enable});
                if(!alive||!current.current.prefs.listen)return;
                const muted=current.current.prefs.quiet||current.current.locked;
                const {view,notify}=signals.poll(pulses,Date.now(),muted,lost,mutedUntil.current);
                if(notify&&current.current.pet)post(notify);
                if((notify==='stop'||notify==='permission')&&!document.hasFocus()){
                    void control('native_notice',{kind:notify}).catch(()=>flash('系统通知未送达'));
                }
                setState(old=>old.label===view.label&&old.summary===view.summary?old:view);
            }catch{
                if(!alive)return;
                window.clearInterval(id);
                setState({label:'',summary:'连接出错，状态待确认'});
                if(!prefs.listen)flash('本机状态关闭失败');
            }finally{running=false;}
        };
        const id=prefs.listen?window.setInterval(()=>void listen(),3000):undefined;
        void listen(prefs.listen);
        return ()=>{alive=false;window.clearInterval(id);};
    },[prefs.listen]);
    const summary=!prefs.listen?'已关闭':locked?'已锁定':state.summary;
    const hint=feedback||(!prefs.quiet&&prefs.listen&&!locked&&state.label);
    const toggle=()=>setPanel(v=>!v);
    const icon=(title:string,child:React.ReactNode,click:()=>void,pressed?:boolean)=><button type="button" title={title} aria-label={title} aria-pressed={pressed} onClick={click}>{child}</button>;
    const reset=()=>{update({percent:100});action('layout',{pet,scale:100,value:true});};
    return <div className={['case',pet?'pet-only':prefs.clear?'clear':''].join(' ')} onKeyDown={e=>{
        if(e.key==='Escape'){if(panel)toggle();else if(pet)switchTo(false);else post('back');}
    }}>
        {pet?<div className="pet-tools">
            <button title="移动" type="button" aria-label="移动" onPointerDown={startDrag}><ArrowsOutCardinal/></button>
            {icon('鼠标穿透，托盘可恢复',<PushPinSimple/>,()=>action('through',{pet:true,value:true}))}
            {icon('回到手机',<DeviceMobile/>,()=>switchTo(false))}
        </div>:<>
            <div className="cap">
                {icon('返回',<CaretLeft/>,()=>post('back'))}
                {icon('窗口设置',<SlidersHorizontal/>,toggle,panel)}
                <div className="handle" onPointerDown={startDrag} onDoubleClick={reset} title="移动窗口，双击还原大小">
                    <span className="star" aria-hidden="true"/><span>SullyOS</span>
                </div>
                {icon('只留桌宠',<PawPrint/>,()=>post('dock'))}
                {icon('最小化',<Minus/>,()=>action('minimize'))}
                {icon('收进托盘',<ArrowDown/>,()=>action('tray'))}
            </div>
            <div className="keys">
                {icon('放大',<Plus/>,()=>update({percent:Math.min(160,prefs.percent+5)}))}
                {icon('缩小',<Minus/>,()=>update({percent:Math.max(65,prefs.percent-5)}))}
            </div>
            <button type="button" title="置顶" aria-label="置顶" aria-pressed={prefs.pinned} className="hold" onClick={()=>update({pinned:!prefs.pinned})}><PushPinSimple/></button>
            <div className="chin" onPointerDown={startDrag} onDoubleClick={reset} aria-hidden="true"><i/></div>
        </>}
        <div className="screen" ref={stage}>
            <iframe ref={frame} key={pet?'pet':'os'} src={pet?'/desktop-pet.html':'/index.html'} title={pet?'随行桌宠':'SullyOS'}
                allow="camera 'self'; microphone 'self'; fullscreen 'self'; clipboard-write 'self'; autoplay 'self'"/>
        </div>
        {hint&&<div className="toast" role="status">{hint}</div>}
        {panel&&!pet&&<div className="shade" onPointerDown={e=>{if(e.target===e.currentTarget)toggle();}}>
            <section className="panel" role="dialog" aria-label="窗口设置">
                <div className="row"><strong>窗口设置</strong>{icon('收起',<X/>,toggle)}</div>
                <div className="row"><span>窗口比例</span><div className="adjust">
                    {icon('缩小窗口',<Minus/>,()=>update({percent:Math.max(65,prefs.percent-5)}))}
                    <button type="button" title="还原大小" onClick={reset}>{prefs.percent}%</button>
                    {icon('放大窗口',<Plus/>,()=>update({percent:Math.min(160,prefs.percent+5)}))}
                </div></div>
                {([['pinned','始终置顶'],['clear','隐藏边框'],['quiet','安静模式'],['listen','Codex 状态']] as const).map(([key,label])=>
                    <button key={key} type="button" className="row" role="switch" aria-checked={prefs[key]}
                        disabled={key==='listen'&&locked} onClick={()=>update({[key]:!prefs[key]})}>
                        <span>{label}{key==='listen'&&<small>{summary}</small>}</span><i/>
                    </button>)}
                {!locked&&prefs.listen&&<details onToggle={event=>{
                    if(event.currentTarget.open&&!preview)void control<string>('hook_preview').then(showPreview).catch(()=>flash('读取连接设置失败'));
                }}>
                    <summary>查看 Codex 连接设置</summary>
                    <textarea aria-label="连接设置" value={preview} onFocus={e=>e.currentTarget.select()} readOnly/>
                    <button type="button" disabled={!preview} onClick={()=>void navigator.clipboard.writeText(preview)
                        .then(()=>flash('已复制')).catch(()=>flash('请选中文本后复制'))}>复制设置</button>
                </details>}
                <div className="row"><button type="button" onClick={center}>移回主屏幕</button>
                    <button type="button" className="quit" onClick={()=>action('quit')}>退出 SullyOS</button></div>
            </section>
        </div>}
    </div>;
}

createRoot(document.getElementById('shell')!).render(<Phone/>);
