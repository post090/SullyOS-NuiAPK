import React,{useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useOS} from '../../../context/OSContext';
import {AppID} from '../../../types';
import Modal from '../../../components/os/Modal';
import {audioMimeFromName,MAX_AUDIO_BYTES} from '../../../utils/audioApi';
import {MODAL_OPEN_ATTR} from '../../../utils/modalOpenMarker';
import {useLocalBackHandler} from '../../../hooks/useLocalBackHandler';

interface Props{
    char:string; original?:boolean; image:(file:File,original?:boolean)=>void|Promise<void>;
    audio?:(file:File)=>void;
}

export default function DesktopDrop({char,image,audio,original}:Props){
    const {activeApp,activeCharacterId,isLocked,addToast,characters}=useOS();
    const [preview,show]=useState<{file:File;url:string;type:'image'|'audio'}>();
    const [working,setWorking]=useState(false);
    const [failed,setFailed]=useState(false);
    const [playing,setPlaying]=useState(false);
    const player=useRef<HTMLAudioElement>(null);
    const recipient=characters.find(c=>c.id===char);
    const ready=!!recipient&&activeApp===AppID.Chat&&activeCharacterId===char&&!isLocked;
    const closed=useRef(false);
    const drag=useRef(false);
    const input=useRef<HTMLDivElement>(null);
    const close=()=>{if(!working){show(undefined);setFailed(false);}};
    useLocalBackHandler(()=>{close();return true;},70,!!preview);
    useEffect(()=>{
        if(!ready)show(undefined);
    },[ready]);
    useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview.url);},[preview]);
    useEffect(()=>{
        closed.current=false;
        const canPreview=()=>ready&&!preview&&!document.documentElement.hasAttribute(MODAL_OPEN_ATTR);
        const receive=(list:FileList)=>{
            if(!canPreview())return;
            if(list.length!==1){addToast('请一次选择一个文件','info');return;}
            const file=list[0];
            const isImage=/^image\/(png|jpeg|gif|webp|avif|bmp|heic|heif)$/i.test(file.type);
            if(!isImage&&!(audio&&(file.type.startsWith('audio/')||audioMimeFromName(file.name)))){
                addToast('此处只接收图片和音频','info');return;
            }
            if(!file.size||(!isImage&&file.size>MAX_AUDIO_BYTES)){addToast('文件为空或音频过大','error');return;}
            setPlaying(false);setFailed(false);show({file,url:URL.createObjectURL(file),type:isImage?'image':'audio'});
        };
        const paste=(e:ClipboardEvent)=>{
            if(!e.clipboardData?.files.length||!canPreview()||!(e.target instanceof HTMLTextAreaElement)||
                !input.current?.closest('.sully-chat-root')?.contains(e.target))return;
            e.preventDefault();receive(e.clipboardData.files);
        };
        const over=(e:DragEvent)=>{
            if(e.dataTransfer?.types.includes('Files')){e.preventDefault();drag.current=canPreview();}
        };
        const drop=(e:DragEvent)=>{
            if(!e.dataTransfer?.files.length)return;
            e.preventDefault();
            if(drag.current)receive(e.dataTransfer.files);
            drag.current=false;
        };
        window.addEventListener('paste',paste);
        window.addEventListener('dragover',over);
        window.addEventListener('drop',drop);
        return ()=>{
            closed.current=true;
            window.removeEventListener('paste',paste);
            window.removeEventListener('dragover',over);
            window.removeEventListener('drop',drop);
        };
    },[ready,!!preview,!!audio,addToast]);
    const submit=async()=>{
        if(!preview||!ready||working||closed.current)return;
        setWorking(true);
        try {
            if(preview.type==='image')await image(preview.file,original);
            else await audio!(preview.file);
            show(undefined);
        } catch{addToast('文件未发送，请重试','error');}
        finally {setWorking(false);}
    };
    return <>
        <div hidden ref={input}/>
        {preview&&ready&&createPortal(<Modal title={'发给 '+recipient.name} isOpen onClose={close}>
            <div className="space-y-3 text-slate-800 [color-scheme:light]">
                {preview.type==='image'?<img className="w-full max-h-64 object-contain rounded-2xl bg-slate-50" src={preview.url}
                    alt="所选图片" onError={()=>setFailed(true)}/>:<>
                    <audio ref={player} src={preview.url} onError={()=>setFailed(true)}
                        onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} />
                    <button type="button" disabled={working||failed}
                        className="w-full rounded-xl py-3 bg-primary-light text-primary font-bold hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                        onClick={()=>playing?player.current?.pause():void player.current?.play().catch(()=>setFailed(true))}>
                        {playing?'暂停试听':'试听音频'}
                    </button>
                </>}
                <div className="truncate text-sm text-slate-600">{preview.file.name}</div>
                {failed&&<p className="text-xs text-rose-600" role="alert">文件无法预览</p>}
                <div className="flex gap-3">
                    <button className="flex-1 rounded-xl py-2.5 bg-slate-100 text-slate-700 hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                        type="button" disabled={working} onClick={close}>取消</button>
                    <button className="flex-1 rounded-xl py-2.5 bg-primary text-white font-bold hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
                        type="button" onClick={submit} disabled={failed||working}>{working?'发送中…':'发送'}</button>
                </div>
            </div>
        </Modal>,document.body)}
    </>;
}
