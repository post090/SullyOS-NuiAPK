import React, { useEffect, useState } from 'react';
import type { CharHomeProfile } from '../../types';
import { useOS } from '../../context/OSContext';
import { type HomeReview, readHomeReviews } from '../../utils/homeReview';
import { dismissHomeReview } from '../../utils/homeOps';
import { trackEvent } from '../../utils/analytics';

const labels = {consume:'用完', restock:'补货', discard:'丢弃'};
const button = 'rounded-xl text-xs font-semibold px-3 py-2 active:scale-95 focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50';

export default function HomeChatReview({profile, style, openSource, review}: {
    profile: CharHomeProfile;
    style: React.CSSProperties;
    openSource: (id:number) => void;
    review: (item:HomeReview) => void;
}) {
    const {addToast} = useOS();
    const [items,setItems] = useState<HomeReview[]>([]);
    const [pending,setPending] = useState('');
    const [failed,setFailed] = useState(false);
    const [retry,setRetry] = useState(0);
    useEffect(() => {
        let current = true;
        setFailed(false);
        setItems([]);
        readHomeReviews(profile).then(rows=>{ if (current) setItems(rows); },()=>{ if (current) setFailed(true); });
        return () => { current = false; };
    },[profile,retry]);
    const dismiss = async (id:string) => {
        setPending(id);
        try {
            await dismissHomeReview(profile.charId,id);
            setItems(rows=>rows.filter(row=>row.id !== id));
            trackEvent('忽略栖居补记');
        } catch {
            addToast('未能忽略这条记录','error');
            trackEvent('忽略栖居补记失败');
        } finally { setPending(''); }
    };
    if (failed) return <button onClick={()=>setRetry(n=>n+1)} className={button+' bg-white text-teal-800 hover:bg-teal-50'}>重新读取聊天补记</button>;
    if (!items.length) return null;
    return <section className="rounded-2xl p-4" style={style} aria-label="聊天待核对">
        <h3 className="font-bold text-xs text-teal-800 mb-2">聊天待核对　{items.length}</h3>
        <div className="divide-y divide-slate-100">{items.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="flex-1 min-w-24">
                <div className="text-xs text-slate-700 font-semibold break-words">{item.name}　{labels[item.action]}</div>
                <button onClick={()=>openSource(item.messageId)} className="text-[11px] text-teal-700 py-1 rounded-lg hover:text-teal-900 focus-visible:ring-2 focus-visible:ring-teal-400">查看原话</button>
            </div>
            <button disabled={!!pending} className={button+' bg-slate-100 text-slate-600 hover:bg-slate-200'} onClick={()=>dismiss(item.id)}>{pending===item.id?'处理中…':'忽略'}</button>
            <button disabled={!!pending} className={button+' bg-teal-50 text-teal-800 hover:bg-teal-100'} onClick={()=>review(item)}>核对</button>
        </div>)}</div>
    </section>;
}
