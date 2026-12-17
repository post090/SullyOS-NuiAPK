import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useOS} from '../../../context/OSContext';
import {AppID} from '../../../types';
import Modal from '../../../components/os/Modal';
import {MAX_AUDIO_BYTES} from '../../../utils/audioApi';
import {formatBytes} from '../../../utils/format';
import {MODAL_OPEN_ATTR} from '../../../utils/modalOpenMarker';
import {useLocalBackHandler} from '../../../hooks/useLocalBackHandler';
import {collectFiles,moveItem,sendQueue,type DropItem} from './desktopDropQueue';
import type {DesktopFiles} from '../../../utils/chatFiles';

interface Props extends DesktopFiles {
    char:string;
    original?:boolean;
}

const control='rounded-xl hover:brightness-95 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:opacity-50';
const secondary=control+' bg-slate-100 text-slate-700';
const primary=control+' bg-primary text-white font-bold py-2.5 flex-1';

function Preview({item}:{item:DropItem}){
    const {file,kind}=item;
    const [url,setUrl]=useState('');
    const [failed,setFailed]=useState(false);
    const [playing,setPlaying]=useState(false);
    const player=useRef<HTMLAudioElement>(null);
    useEffect(()=>{
        if(kind==='job')return;
        const src=URL.createObjectURL(file);
        setUrl(src);
        return ()=>URL.revokeObjectURL(src);
    },[file,kind]);
    if(kind==='job')return <div className="rounded-xl bg-slate-50 p-3 text-center text-sm">
        {file.name.split('.').pop()?.toUpperCase()} 求职文件，转入上岸计划后脱敏预览
    </div>;
    if(failed)return <div role="status" className="text-sm text-slate-600">无法{kind==='image'?'预览':'试听'}，仍可发送</div>;
    if(!url)return null;
    if(kind==='image')return <img className="w-full max-h-40 object-contain rounded-2xl bg-slate-50"
        src={url} alt={file.name} onError={()=>setFailed(true)}/>;
    return <>
        <audio ref={player} src={url} preload="metadata" onError={()=>setFailed(true)}
            onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} />
        <button type="button" className={secondary+' w-full py-2.5'}
            onClick={()=>playing?player.current!.pause():void player.current!.play().catch(()=>setFailed(true))}>
            {playing?'暂停试听':'试听音频'}
        </button>
    </>;
}

export default function DesktopDrop({char,send,jobs,original,audioReady,reviewing}:Props){
    const {activeApp,activeCharacterId,isLocked,addToast,characters}=useOS();
    const recipient=characters.find(c=>c.id===char);
    const ready=!!recipient&&activeApp===AppID.Chat&&activeCharacterId===char&&!isLocked;
    const input=useRef<HTMLDivElement>(null);
    const active=useRef<symbol>();
    const [items,setItems]=useState<DropItem[]>([]);
    const [selected,select]=useState(0);
    const [busy,setBusy]=useState<'send'|'jobs'>();
    const [done,setDone]=useState(0);
    const [skipped,setSkipped]=useState<string[]>([]);
    const [jobError,setJobError]=useState('');
    const preview=items.find(item=>item.id===selected)??items[0];
    const open=ready&&!!preview&&!reviewing;
    const close=()=>{if(!active.current)setItems([]);};
    useLocalBackHandler(()=>{close();return true;},70,open);
    useLayoutEffect(()=>{
        setItems([]);
        setBusy(undefined);
        return ()=>{active.current=undefined;};
    },[ready,char]);

    useLayoutEffect(()=>{
        let dragging=false;
        const canPreview=()=>ready&&!reviewing&&!items.length&&!document.documentElement.hasAttribute(MODAL_OPEN_ATTR);
        const receive=(list:FileList)=>{
            const files=Array.from(list);
            const next=collectFiles(files);
            if(!next.length){addToast('文件为空或格式不支持','info');return;}
            const accepted=new Set(next.map(item=>item.id));
            setSkipped(files.flatMap((file,id)=>accepted.has(id)?[]:[file.name+(file.size?' 格式不支持':' 为空')]));
            select(next[0].id);
            setJobError('');
            setItems(next);
        };
        const paste=(e:ClipboardEvent)=>{
            if(!e.clipboardData?.files.length||!canPreview()||!(e.target instanceof HTMLTextAreaElement)||
                !e.target.matches('.sully-chat-textarea')||!input.current?.closest('.sully-chat-root')?.contains(e.target))return;
            e.preventDefault();receive(e.clipboardData.files);
        };
        const over=(e:DragEvent)=>{
            if(e.dataTransfer?.types.includes('Files')){e.preventDefault();dragging=canPreview();}
        };
        const drop=(e:DragEvent)=>{
            if(!e.dataTransfer?.files.length)return;
            e.preventDefault();
            if(dragging&&canPreview())receive(e.dataTransfer.files);
            dragging=false;
        };
        window.addEventListener('paste',paste);
        window.addEventListener('dragover',over);
        window.addEventListener('drop',drop);
        return ()=>{
            window.removeEventListener('paste',paste);
            window.removeEventListener('dragover',over);
            window.removeEventListener('drop',drop);
        };
    },[ready,char,items.length,addToast,reviewing]);

    const docs=items.filter(item=>item.kind==='job');
    const count=items.length-docs.length;
    const hasImages=items.some(item=>item.kind==='image');
    const submit=async(target:'jobs'|'send'|'materials')=>{
        if(!ready||active.current)return;
        const batch=Symbol();
        active.current=batch;
        const current=()=>active.current===batch;
        try {
            if(target==='send'){
                setBusy('send');
                setDone(0);
                const remaining=await sendQueue(items,send,current,setDone);
                if(current())setItems(remaining);
            }else{
                setBusy('jobs');
                const selected=target==='materials'?items.filter(item=>item.kind!=='audio'):docs;
                await jobs!(selected.map(item=>item.file),current);
                if(current())setItems(items.filter(item=>!selected.includes(item)));
            }
        } catch(error){
            if(current())setJobError(error instanceof Error?error.message:'未能转入上岸计划');
        } finally {
            if(current()){
                active.current=undefined;
                setBusy(undefined);
            }
        }
    };

    const label=({kind,file}:DropItem)=>{
        if(kind==='image')return original?'原图':'图片';
        if(kind==='job')return '求职文件';
        if(file.size>MAX_AUDIO_BYTES)return `音频超过 ${MAX_AUDIO_BYTES/1024/1024} MB，只发送原件，不识别`;
        return audioReady?'音频':'音频识别未启用，只发送原件';
    };
    return <>
        <div hidden ref={input}/>
        {open&&createPortal(<Modal title={count?'发给 '+recipient.name:'委托 '+recipient.name} isOpen onClose={close}
            footerClassName="flex-wrap text-sm"
            footer={<>
                <button type="button" autoFocus className={secondary+' px-4 py-2.5'} disabled={!!busy} onClick={close}>取消</button>
                {!!count&&<button type="button" className={primary} onClick={()=>submit('send')} disabled={!!busy}>
                    {busy==='send'?`发送中 ${done}/${count}`:`${items.some(item=>item.error)?'重试':'发送'} ${count} 项`}
                </button>}
                {!!docs.length&&<button type="button" className={count?secondary+' w-full py-2.5':primary}
                    disabled={!!busy||!jobs} onClick={()=>submit('jobs')}>{busy==='jobs'?'核对委托中…':hasImages?'只转文件到上岸计划':'交给上岸计划'}</button>}
                {hasImages&&jobs&&<button type="button" className={secondary+' w-full py-2.5'}
                    disabled={!!busy} onClick={()=>submit('materials')}>{docs.length?'图片和文件一起转入':'转图片到上岸计划'}</button>}
            </>}>
            <div className="space-y-3 text-slate-800 [color-scheme:light]">
                {!busy&&<Preview key={preview.id} item={preview}/>}
                {!!docs.length&&!jobs&&<div className="text-xs text-slate-600" role="status">尚未授权当前角色处理上岸计划</div>}
                {!!skipped.length&&<details className="text-xs text-amber-800">
                    <summary className="cursor-pointer rounded-lg p-1 hover:bg-amber-50 focus-visible:ring-2 focus-visible:ring-primary">未加入 {skipped.length} 项</summary>
                    {skipped.map((name,i)=><p key={i} className="break-words px-1">{name}</p>)}
                </details>}
                {jobError&&<div className="text-xs text-rose-600" role="alert">{jobError}</div>}
                <ol className="max-h-[32vh] overflow-y-auto overscroll-contain no-scrollbar space-y-2 pb-2">
                    {items.map((item,i)=><li key={item.id} className="flex gap-1 items-center text-sm">
                        <button type="button" aria-pressed={item===preview} title={item.file.name} disabled={!!busy}
                            className={control+' min-w-0 flex-1 p-2 text-left '+(item===preview?'bg-primary-light text-primary':'bg-slate-50')}
                            onClick={()=>select(item.id)}>
                            <span className="block truncate">{item.file.name}</span>
                            <span className="block text-xs text-slate-600">{formatBytes(item.file.size)} {label(item)}</span>
                            {item.error&&<span className="block break-words text-xs text-rose-600">{item.error}</span>}
                        </button>
                        <button type="button" className={secondary+' p-2'} aria-label="上移" disabled={!!busy||i===0}
                            onClick={()=>setItems(moveItem(items,i,i-1))}>↑</button>
                        <button type="button" className={secondary+' p-2'} aria-label="下移" disabled={!!busy||i===items.length-1}
                            onClick={()=>setItems(moveItem(items,i,i+1))}>↓</button>
                        <button type="button" className={secondary+' p-2'} disabled={!!busy}
                            onClick={()=>setItems(items.filter(other=>other!==item))}>移除</button>
                    </li>)}
                </ol>
            </div>
        </Modal>,document.body)}
    </>;
}
