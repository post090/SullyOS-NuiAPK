import React, { useEffect, useState } from 'react';
import type { CharHomeProfile } from '../../types';
import { useOS } from '../../context/OSContext';
import { type HomeReview, readHomeReviews } from '../../utils/homeReview';
import { allowHomeSupplies, dismissHomeReview } from '../../utils/homeOps';
import Switch from '../os/Switch';
import { trackEvent } from '../../utils/analytics';

const labels = {consume:'用完', restock:'补货', discard:'丢弃'};
const button = 'rounded-xl text-xs font-semibold px-3 py-2 active:scale-95 focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50';

export default function HomeChatReview({profile, style, openSource, review, refresh}: {
    refresh: () => Promise<void>;
    profile: CharHomeProfile;
    style: React.CSSProperties;
    openSource: (id:number) => void;
    review: (item:HomeReview) => void;
}) {
    const {addToast} = useOS();
    const [items,setItems] = useState<HomeReview[]>([]);
    const [pending,setPending] = useState('');
    const [failed,setFailed] = useState(false);
    const [loading,setLoading] = useState(true);
    const [history,setHistory] = useState<{profile: CharHomeProfile}>();
    const [page,setPage] = useState(0);
    const size = 6;
    const currentPage = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1));
    useEffect(() => {
        const controller = new AbortController();
        setFailed(false);
        setLoading(true);
        setPage(0);
        setItems([]);
        readHomeReviews(profile, history?.profile === profile, controller.signal).then(rows=>{
            if (!controller.signal.aborted) setItems(rows);
        },()=>{
            if (!controller.signal.aborted) setFailed(true);
        }).finally(()=>{ if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    },[profile,history]);
    const setAuto = async (enabled:boolean) => {
        setPending('auto');
        try {
            await allowHomeSupplies(profile.charId,enabled);
            await refresh();
        } catch {
            addToast('自动补记设置未保存，请重试','error');
        } finally { setPending(''); }
    };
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
    const secondary = button+' bg-teal-50 text-teal-800 hover:bg-teal-100';
    return <section className="rounded-2xl p-4" style={style} aria-label="聊天待核对">
        <div className="flex items-center justify-between gap-2 pb-3 mb-2 border-b border-teal-100">
            <label className="text-xs font-semibold text-teal-800" htmlFor="home-auto-supply">自动记下 TA 的补货和用完记录</label>
            <Switch id="home-auto-supply" checked={!!profile.autoSupplySince} size="sm" disabled={!!pending} onChange={setAuto}/>
        </div>
        <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-xs text-teal-800">聊天待核对　{failed ? '读取失败' : loading ? '读取中…' : items.length || '暂无'}</h3>
            <button disabled={loading || !!pending} onClick={()=>setHistory({profile})} className={secondary}>{failed?'重试':'回看历史'}</button>
        </div>
        <div className="divide-y divide-slate-100">{items.slice(currentPage*size,(currentPage+1)*size).map(item=><div key={item.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="flex-1 min-w-0">
                <div className="text-xs text-slate-700 font-semibold truncate">{item.speaker==='user'?'我':'TA'}　{item.name || '待选物品'}　{labels[item.action]}{item.uncertain?'？':''}</div>
                <button onClick={()=>openSource(item.messageId)} className="text-[11px] text-teal-700 py-1 rounded-lg hover:text-teal-900 focus-visible:ring-2 focus-visible:ring-teal-400">查看原话</button>
            </div>
            <button disabled={!!pending} className={button+' bg-slate-100 text-slate-600 hover:bg-slate-200'} onClick={()=>dismiss(item.id)}>{pending===item.id?'处理中…':'忽略'}</button>
            <button disabled={!!pending} className={button+' bg-teal-50 text-teal-800 hover:bg-teal-100'} onClick={()=>review(item)}>核对</button>
        </div>)}</div>
        {items.length > size && <div className="flex items-center justify-between text-xs text-teal-800">
            <button className={secondary} disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>上一页</button>
            <span>{currentPage+1} / {Math.ceil(items.length/size)}</span>
            <button className={secondary} disabled={(currentPage+1)*size>=items.length} onClick={()=>setPage(currentPage+1)}>下一页</button>
        </div>}
    </section>;
}
