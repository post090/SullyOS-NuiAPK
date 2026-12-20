import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CaretLeft,Minus,PushPinSimple,SlidersHorizontal,ArrowsOutCardinal,PawPrint,ArrowDown,Plus,X,DeviceMobile,CursorClick,PlugsConnected} from '@phosphor-icons/react';
import {Signals,windowRatio,type Pulse} from './signals';
import {control,edges,initialPrefs,settingsKey,useWindowFrame,type Preferences} from './windowFrame';
import './shell.css';

const native=(action:string,data:Record<string,unknown>={})=>control('window_action',{action,...data});

function CodexConnection({flash}:{flash:(message:string)=>void}){
    const [preview,setPreview]=useState('');
    const [loading,setLoading]=useState(false);
    const [failed,setFailed]=useState(false);
    const read=async()=>{
        setLoading(true);
        setFailed(false);
        try{setPreview(await control<string>('hook_preview'));}
        catch{setFailed(true);}
        finally{setLoading(false);}
    };
    return <details onToggle={event=>{
        if(event.currentTarget.open&&!preview&&!loading)void read();
    }}>
        <summary><PlugsConnected/>如何连接 Codex</summary>
        <ol>
            <li>开启「Codex 状态」，接收本机任务和授权提醒。</li>
            <li>核对下方程序路径，将所需事件合并到可信项目的 <code>.codex/hooks.json</code>，保留原有条目。</li>
            <li>在项目里新开 Codex 命令行会话，输入 <code>/hooks</code>，逐项审阅后再信任。</li>
            <li>发一条测试请求，查看上方状态。授权仍由你在 Codex 确认。</li>
        </ol>
        {loading?<span role="status">读取连接设置中…</span>:failed?
            <button type="button" className="quit" onClick={read}>读取失败，重试</button>:<>
            <textarea aria-label="Codex 连接设置" value={preview} onFocus={e=>e.currentTarget.select()} readOnly/>
            <button type="button" className="copy" disabled={!preview} onClick={()=>void navigator.clipboard.writeText(preview)
                .then(()=>flash('已复制连接设置')).catch(()=>flash('请选中文本后复制'))}>复制连接设置</button>
        </>}
    </details>;
}

function Phone(){
    const [prefs,setPrefs]=useState(initialPrefs);
    const [pet,setPet]=useState(false);
    const [panel,setPanel]=useState(false);
    const [feedback,display]=useState('');
    const [locked,setLocked]=useState(true);
    const [state,setState]=useState({label:'',summary:'正在连接…'});
    const mutedUntil=useRef(0);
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
        current.current.prefs=next;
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
    const sizing=useWindowFrame(pet,prefs,update,flash);
    const startDrag=(e:React.PointerEvent)=>{
        if(e.button===0)action('drag');
    };
    useEffect(()=>{
        const receive=(e:MessageEvent)=>{
            if(e.source!==frame.current?.contentWindow||e.origin!==location.origin)return;
            switch(e.data?.kind){
                case 'locked': setLocked(true);setPanel(false);break;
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
            'sully:center':sizing.center,
            'sully:quiet':()=>update({quiet:!current.current.prefs.quiet}),
            'sully:wake':()=>flash('已恢复鼠标操作'),
        };
        for(const [name,fn] of Object.entries(tray))window.addEventListener(name,fn);
        return ()=>{
            window.removeEventListener('message',receive);
            for(const [name,fn] of Object.entries(tray))window.removeEventListener(name,fn);
        };
    },[]);
    useEffect(()=>{
        const resize=()=>{
            const node=stage.current;if(!node)return;
            const ratio=pet?1:windowRatio(node.clientWidth,node.clientHeight);
            node.style.setProperty('--screen-scale',String(ratio));
        };
        const observer=new ResizeObserver(resize);
        observer.observe(stage.current!);resize();
        return ()=>observer.disconnect();
    },[pet]);
    useEffect(()=>{if(pet)post('quiet',prefs.quiet);},[pet,prefs.quiet]);
    useEffect(()=>{
        mutedUntil.current=Date.now();
        setState(old=>old.label?{...old,label:''}:old);
    },[prefs.quiet,locked]);
    useEffect(()=>{
        let alive=true,running=false;
        const signals=new Signals();
        setState({label:'',summary:'正在连接…'});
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
                setState({label:'',summary:'监听失败，请重新开启'});
                if(!prefs.listen)flash('本机状态关闭失败');
            }finally{running=false;}
        };
        const id=prefs.listen?window.setInterval(()=>void listen(),3000):undefined;
        void listen(prefs.listen);
        return ()=>{alive=false;window.clearInterval(id);};
    },[prefs.listen]);
    const summary=locked?'解锁后可用':!prefs.listen?'已关闭':state.summary;
    const hint=feedback||(!prefs.quiet&&prefs.listen&&!locked&&state.label);
    const toggle=()=>setPanel(v=>!v);
    const icon=(title:string,child:React.ReactNode,click:()=>void,pressed?:boolean,disabled=false)=><button type="button"
        title={title} aria-label={title} aria-pressed={pressed} disabled={disabled} onClick={click}>{child}</button>;
    const {edge,startResize,moveResize,endResize,top,pinning,togglePin,center,reset,smaller,larger,percent,atMin,atMax,busy}=sizing;
    const pinTitle=pinning?'正在设置置顶':top===undefined?'置顶状态未知，重新置顶':top?'取消置顶':'置顶';
    const limit=atMax?'已达上限':atMin?'已达下限':'';
    return <div className={pet?'case pet-only':'case'} data-resizing={edge} onKeyDown={e=>{
        if(e.key==='Escape'){if(panel)toggle();else if(pet)switchTo(false);else post('back');}
    }}>
        {pet?<div className="pet-tools">
            <button title="移动" type="button" aria-label="移动" onPointerDown={startDrag}><ArrowsOutCardinal/></button>
            {icon('鼠标穿透，托盘可恢复',<CursorClick/>,()=>action('through',{pet:true,value:true}))}
            {icon('回到手机',<DeviceMobile/>,()=>switchTo(false))}
        </div>:<>
            <div className="cap">
                {icon('返回',<CaretLeft/>,()=>post('back'))}
                {icon('窗口设置',<SlidersHorizontal/>,toggle,panel)}
                <div className="handle" onPointerDown={startDrag} onDoubleClick={reset} title="移动窗口，双击还原大小">
                    <span className="star" aria-hidden="true"/><span>SullyOS</span>
                </div>
                <button type="button" className="hold" title={pinTitle} aria-label={pinTitle} aria-pressed={top}
                    disabled={pinning} onClick={togglePin}>
                    <PushPinSimple weight={top?'fill':'bold'}/>
                    <span>{pinning?'设置中':top===undefined?'待确认':top?'已置顶':'置顶'}</span>
                </button>
                {icon('只留桌宠',<PawPrint/>,()=>post('dock'))}
                {icon('最小化',<Minus/>,()=>action('minimize'))}
                {icon('收进托盘',<ArrowDown/>,()=>action('tray'))}
            </div>
            <div className="keys">
                {icon(atMax?'已达上限':'放大',<Plus/>,larger,undefined,busy||atMax)}
                {icon(atMin?'已达下限':'缩小',<Minus/>,smaller,undefined,busy||atMin)}
            </div>
            <div className="chin" onPointerDown={startDrag} onDoubleClick={reset} aria-hidden="true"><i/></div>
            {edges.map(side=><div key={side} className="grip" data-edge={side} aria-hidden="true"
                onPointerDown={event=>startResize(event,side)} onPointerMove={moveResize}
                onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}/>)}
        </>}
        <div className="screen" ref={stage}>
            <iframe ref={frame} key={pet?'pet':'os'} src={pet?'/desktop-pet.html':'/index.html'} title={pet?'随行桌宠':'SullyOS'}
                allow="camera 'self'; microphone 'self'; fullscreen 'self'; clipboard-write 'self'; autoplay 'self'"/>
        </div>
        {hint&&<div className="toast" role="status">{hint}</div>}
        {panel&&!pet&&<div className="shade" onPointerDown={e=>{if(e.target===e.currentTarget)toggle();}}>
            <section className="panel" role="dialog" aria-label="窗口设置">
                <div className="row"><strong>窗口设置</strong>{icon('收起',<X/>,toggle)}</div>
                <div className="row"><span>窗口比例{limit&&<small>{limit}</small>}</span><div className="adjust">
                    {icon('缩小窗口',<Minus/>,smaller,undefined,busy||atMin)}
                    <button type="button" title="还原大小" disabled={busy} onClick={reset}>
                        {percent===undefined?'…':Number(percent.toFixed(1))+'%'}
                    </button>
                    {icon('放大窗口',<Plus/>,larger,undefined,busy||atMax)}
                </div></div>
                <button type="button" className="row" role="switch" aria-checked={top??'mixed'}
                    disabled={pinning} onClick={togglePin}>
                    <span>始终置顶{(pinning||top===undefined)&&<small>{pinning?'设置中…':'状态待确认'}</small>}</span><i/>
                </button>
                {([['quiet','安静模式'],['listen','Codex 状态']] as const).map(([key,label])=>
                    <button key={key} type="button" className="row" role="switch" aria-checked={prefs[key]}
                        disabled={key==='listen'&&locked} onClick={()=>update({[key]:!prefs[key]})}>
                        <span>{label}{key==='listen'&&<small role="status">{summary}</small>}</span><i/>
                    </button>)}
                {!locked&&<CodexConnection flash={flash}/>}
                <div className="row"><button type="button" onClick={center}>移回主屏幕</button>
                    <button type="button" className="quit" onClick={()=>action('quit')}>退出 SullyOS</button></div>
            </section>
        </div>}
    </div>;
}

createRoot(document.getElementById('shell')!).render(<Phone/>);
