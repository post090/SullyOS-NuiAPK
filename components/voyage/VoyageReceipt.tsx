import React, { lazy, Suspense, useState } from 'react';
import { ArrowRight, Check, Clock, EnvelopeOpen, PaperPlaneTilt, PencilSimple, X } from '@phosphor-icons/react';
import type { ReviewTarget } from './VoyagePlanPreview';
import './paperPalette.css';
import './VoyageReceipt.css';

const Preview = lazy(() => import('./VoyagePlanPreview'));
const stamps = {
    received:{title:'已收到行程',icon:EnvelopeOpen},approve:{title:'已确认行程',icon:Check},return:{title:'行程修改笺',icon:PencilSimple},
    later:{title:'稍后再决定',icon:Clock},decline:{title:'婉拒回执',icon:X},accept:{title:'已收下邀请',icon:PaperPlaneTilt},
} as const;
type Kind = keyof typeof stamps;

export function readVoyageReviewCard(value:unknown): (Omit<ReviewTarget,'charId'> & {kind:Exclude<Kind,'accept'>}) | undefined {
    if (!value || typeof value !== 'object') return;
    const r = value as Record<string,unknown>;
    if (typeof r.letterId !== 'string' || !r.letterId || typeof r.digest !== 'string' || !r.digest
        || typeof r.version !== 'number' || !Number.isSafeInteger(r.version) || r.version < 1) return;
    const k = r.kind;
    if (k !== 'received' && k !== 'approve' && k !== 'return' && k !== 'later' && k !== 'decline') return;
    return { letterId:r.letterId,digest:r.digest,version:r.version,kind:k,
        ...(typeof r.reading === 'string' && /^[a-f0-9]{64}$/.test(r.reading) && {reading:r.reading}) };
}

export function VoyagePreviewButton({target}: {target:ReviewTarget}) {
    const [reading,setReading] = useState(false);
    return <><button className="voyage-secondary" onClick={() => setReading(true)}>查看行程 <ArrowRight size={16}/></button>
        {reading && <Suspense fallback={<span role="status">正在翻开行程…</span>}><Preview {...target} onClose={() => setReading(false)}/></Suspense>}</>;
}

export default function VoyageReceipt({kind,text,name,target,onOpen,disabled=false}:{
    kind:Kind;text:string;name?:string;target?:ReviewTarget;onOpen?:()=>void;disabled?:boolean;
}) {
    const [reading,setReading] = useState(false);
    const stamp = stamps[kind], Icon = stamp.icon;
    const Face = onOpen || target ? 'button' : 'article';
    return <><Face className="sully-chat-card-face voyage-receipt-note" data-voyage-kind={kind}
        {...(Face === 'button' ? { type:'button' as const,disabled,onClick:() => target ? setReading(true) : onOpen?.() } : {})}>
        <span className="voyage-receipt-seal" aria-hidden="true"><Icon size={22} weight="duotone"/></span>
        <span className="voyage-receipt-heading"><small>{name ? name + '的回执' : '旅行回执'}</small><strong>{stamp.title}</strong></span>
        {text && <span className="voyage-receipt-copy">{text}</span>}
        {target ? <span className="voyage-receipt-open"><span>第 {target.version} 版</span>翻看行程 <ArrowRight size={14}/></span>
            : onOpen && <span className="voyage-receipt-open">查看原信 <ArrowRight size={14}/></span>}
    </Face>
        {reading && target && <Suspense fallback={<span role="status">正在翻开行程…</span>}><Preview {...target} onClose={() => setReading(false)}/></Suspense>}
    </>;
}
