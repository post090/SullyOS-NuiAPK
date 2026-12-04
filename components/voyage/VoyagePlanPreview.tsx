import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from '@phosphor-icons/react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { useOSOptional } from '../../context/OSContext';
import { readVoyageReviewSnapshot } from '../../utils/voyage/reviewHistory';
import VoyagePlanPaper from './VoyagePlanPaper';
import './paperPalette.css';
import '../../apps/voyage.css';
import './VoyagePlanPreview.css';

export interface ReviewTarget { letterId:string; charId:string; version:number; digest:string; reading?:string }

export default function VoyagePlanPreview({letterId,charId,version,digest,reading,onClose}:ReviewTarget & {onClose:()=>void}) {
    const [snapshot,setSnapshot] = useState<Awaited<ReturnType<typeof readVoyageReviewSnapshot>>>();
    const [message,setMessage] = useState('正在翻开行程…');
    const [tab,setTab] = useState<'role'|'full'>('role');
    const darkMode = useOSOptional()?.theme.darkMode;
    const [retry,setRetry] = useState(0);
    const id = useId(), panel = useRef<HTMLDivElement>(null);
    const tabs = useRef<HTMLDivElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const positions = useRef({role:0,full:0});
    useLocalBackHandler(() => {onClose();return true;},100);
    useEffect(() => {
        let current = true;
        setSnapshot(undefined); setMessage('正在翻开行程…');
        void readVoyageReviewSnapshot(letterId,charId,version,digest,reading).then(saved => {
            if (current) { setSnapshot(saved); setMessage(saved ? '' : '本机还没有这版寄稿的留底。'); }
        }).catch(() => { if (current) setMessage('这版行程暂时读不到。'); });
        return () => {current = false;};
    },[letterId,charId,version,digest,reading,retry]);
    useEffect(() => {
        const previous = document.activeElement;
        closeButton.current?.focus({preventScroll:true});
        return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true}); };
    },[]);
    useEffect(() => { if (panel.current) panel.current.scrollTop = positions.current[tab]; },[tab]);
    function select(next:'role'|'full') {
        if (panel.current) positions.current[tab] = panel.current.scrollTop;
        setTab(next);
    }
    return createPortal(<div className="voyage-preview-backdrop" onClick={e => { e.stopPropagation(); if(e.currentTarget === e.target) onClose(); }}>
        <section className={'voyage-plan-preview voyage-app' + (darkMode ? ' voyage-dark' : '')} role="dialog" aria-modal="true" aria-labelledby={id}
            onKeyDown={e => {
                if(e.key === 'Escape') {e.stopPropagation(); onClose();return;}
                if(e.key !== 'Tab') return;
                const focusables = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]),[tabindex="0"],a[href],summary')]
                    .filter(el => !el.closest('[hidden]') && !el.parentElement?.closest('details:not([open])'));
                const first = focusables[0], last = focusables.at(-1);
                if(e.shiftKey && document.activeElement === first) {e.preventDefault();last?.focus();}
                else if(!e.shiftKey && document.activeElement === last) {e.preventDefault();first?.focus();}
            }}>
            <header><h2 id={id}>行程留底 <small>第 {version} 版</small></h2><button ref={closeButton} onClick={onClose} aria-label="关闭行程预览"><X size={20}/></button></header>
            <div className="voyage-preview-tabs" ref={tabs} role="tablist" aria-label="行程内容" onKeyDown={e => {
                if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
                e.preventDefault(); const next = e.key === 'Home' ? 'role' : e.key === 'End' ? 'full' : tab === 'role' ? 'full' : 'role';
                select(next); tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next === 'role' ? 0 : 1]?.focus();
            }}>
                {(['role','full'] as const).map(t => <button key={t} id={id+'-'+t} role="tab" aria-selected={tab === t}
                    aria-controls={id+'-content'} tabIndex={tab === t ? 0 : -1} onClick={() => select(t)}>{t === 'role' ? '角色收到的行程' : '完整行程'}</button>)}
            </div>
            <div className="voyage-preview-page" ref={panel} tabIndex={0} role="tabpanel" id={id+'-content'} aria-labelledby={id+'-'+tab}>
                {snapshot ? (tab === 'role' ? <p className="voyage-reading-copy">{snapshot.roleText}</p> : <VoyagePlanPaper draft={snapshot.draft} approved={false} archive/>)
                    : <p role="status">{message}{message !== '正在翻开行程…' && <button className="voyage-link" onClick={() => setRetry(n=>n+1)}>重新读取</button>}</p>}
            </div>
        </section>
    </div>,document.body);
}
