import {useCharacterRecord} from '../hooks/useCharacterRecord';
/**
 * 栖居 App —— 资产系统的空间与物品面板（原「智能家居」，AppID 仍为 smart_home）。
 *
 * 世界观包装：假装角色家里装了一个"栖居统计 App"，把房间/物品/补给情况
 * 统计出来并共享给用户看——这解释了"你为什么能看到 ta 家里有几卷纸"。
 *
 *  - 两级导航：角色列表页（每人一张住所卡）→ 点击推入角色住所详情页
 *  - 房间卡网格 → 点开看物品清单（少数物品带保质期钩子，过期/临期高亮）
 *  - 补给（冰箱/日用品）走档位制：充足/还够/快没了/用完了——记类别不数鸡蛋
 *  - 一键生成/明确重置；日常变化走购买/补货/消耗/丢弃事件（见 homeOps）
 *
 * UI：浅色玻璃 + 温和卡片（对齐全站扁平毛玻璃规范；安全区走 --chrome-top）。
 */

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocalDateKey } from '../hooks/useLocalDateKey';
import { residentTimeZone } from '../utils/timezone';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { appShortcutLaunch } from '../utils/appShortcutLaunch';
import { isHomeSource, type HomeReview } from '../utils/homeReview';
import { voyageLocalDate } from '../utils/voyage/lifeClock';
import HomeChatReview from '../components/home/HomeChatReview';
import { useOS } from '../context/OSContext';
import { useBackGuard } from '../hooks/useBackGuard';
import { DB } from '../utils/db';
import { AppID, HomeItemKind, HomeLifeEventType, HomeRoom, HomeSupplyLevel } from '../types';
import { generateHomeProfile } from '../utils/assetGen';
import { trackEvent } from '../utils/analytics';
import { dailySupply, homeEventTime, homeToday, recordedInventory } from '../utils/homeDaily';
import { recordHomeLifeEvent, replaceHome, restoreRemovedItem } from '../utils/homeOps';
import {
    ArrowLeft, Lightbulb, ArrowsClockwise, Sparkle, CaretDown, CaretUp, Warning, Timer, Plus,
} from '@phosphor-icons/react';

const CARD: React.CSSProperties = {
    background: 'rgba(255,255,255,0.72)',
    border: '1px solid rgba(255,255,255,0.85)',
    boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
    backdropFilter: 'blur(16px)',
    WebkitBackdropFilter: 'blur(16px)',
};

const LEVEL_META: Record<HomeSupplyLevel, { text: string; cls: string; bar: number }> = {
    plenty: { text: '充足', cls: 'bg-emerald-100 text-emerald-600', bar: 100 },
    ok: { text: '还够', cls: 'bg-sky-100 text-sky-600', bar: 60 },
    low: { text: '快没了', cls: 'bg-amber-100 text-amber-600', bar: 25 },
    out: { text: '用完了', cls: 'bg-rose-100 text-rose-600', bar: 4 },
};

const BAR_COLOR: Record<HomeSupplyLevel, string> = {
    plenty: 'bg-emerald-400', ok: 'bg-sky-400', low: 'bg-amber-400', out: 'bg-rose-400',
};

/** 距今天数：负=已过期 */
const SmartHomeApp: React.FC = () => {
    const { closeApp, openApp, setActiveCharacterId, characters, apiConfig, addToast } = useOS();
    const {requestConfirm,confirmDialog} = useConfirmDialog({portal:true});
    // 两级导航：selId=null → 角色列表页；有值 → 该角色的住所详情页
    const [selId, setSelId] = useState<string | null>(null);
    // 列表页角标用：每个角色是否已接入 + 住所名
    const [homeBriefs, setHomeBriefs] = useState<Record<string, string>>({});
    const [openRoomId, setOpenRoomId] = useState<string | null>(null);
    const [generating, setGenerating] = useState(false);
    const [confirmReroll, setConfirmReroll] = useState(false);
    const [editorOpen, setEditorOpen] = useState(false);
    const [editorAction, setEditorAction] = useState<HomeLifeEventType>('buy');
    const [editorName, setEditorName] = useState('');
    const [target, setTarget] = useState('');
    const [audit, setAudit] = useState<HomeSupplyLevel>();
    const [cycle, setCycle] = useState(0);
    const [editorRoom, setEditorRoom] = useState('');
    const [editorKind, setEditorKind] = useState<HomeItemKind>('durable');
    const [editorExpiry, setEditorExpiry] = useState('');
    const [savingEvent, setSavingEvent] = useState(false);
    const [eventDate, setEventDate] = useState('');
    const [proposal, setProposal] = useState<HomeReview>();
    const [showHistory,setShowHistory] = useState(false);
    const [dirty,setDirty] = useState(false);
    useModalOpenMarker(editorOpen || confirmReroll);
    const cancelEdit = async () => {
        if (savingEvent) return;
        if (!dirty || await requestConfirm({title:'放弃这次修改？', message:'尚未保存的内容会丢失。', confirmText:'放弃修改', variant:'danger'})) setEditorOpen(false);
    };

    const selChar = useMemo(() => characters.find(c => c.id === selId) || null, [characters, selId]);

    // 系统返回手势：先关弹窗，再退回角色列表页，最后才轮到关 App
    useBackGuard([
        [editorOpen, () => { void cancelEdit(); }],
        [confirmReroll, () => setConfirmReroll(false)],
        [!!selId, () => { if (!savingEvent) setSelId(null); }],
    ]);

    // 列表页：拉一遍所有角色的住所简讯（只取 homeName，轻量）
    useEffect(() => {
        if (selId) return;
        let cancelled = false;
        (async () => {
            const briefs: Record<string, string> = {};
            for (const c of characters) {
                try {
                    const p = await DB.getHomeProfile(c.id);
                    if (p) briefs[c.id] = p.homeName || '已接入';
                } catch { /* 单个失败不影响列表 */ }
            }
            if (!cancelled) setHomeBriefs(briefs);
        })();
        return () => { cancelled = true; };
    }, [selId, characters]);

    const {data:profile,loading,error,reload}=useCharacterRecord(selId,readHome);
    useEffect(() => { setOpenRoomId(null); setShowHistory(false); setConfirmReroll(false); setEditorOpen(false); }, [reload]);

    // 从聊天或别的页面切回来时重新读取，而不是拿挂载时的旧快照冒充最新状态。
    useEffect(() => {
        const onFocus = () => { if (!editorOpen && !confirmReroll && !savingEvent) void reload(); };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [reload,editorOpen,confirmReroll,savingEvent]);

    const handleGenerate = useCallback(async (isReroll: boolean) => {
        if (!selChar) return;
        setGenerating(true);
        setConfirmReroll(false);
        try {
            // 钱包里有住房 → 喂给生成器保持"租的房"跟"家里的样子"一致
            let walletHint: string | undefined;
            try {
                const wallet = await DB.getWalletProfile(selChar.id);
                const home = wallet?.properties.find(p => p.kind === 'home');
                if (home) walletHint = `${home.name}（${home.mode === 'renting' ? '租的' : home.mode === 'mortgaged' ? '还贷中' : '自有'}）`;
            } catch { /* 钱包没档案就自由发挥 */ }
            const next = await generateHomeProfile(selChar, apiConfig, walletHint, isReroll ? profile : null);
            if (isReroll && profile) {
                await replaceHome(profile, next);
            } else {
                const {receiveVoyageSouvenirs} = await import('../utils/voyage/souvenirs');
                await receiveVoyageSouvenirs(selChar.id,{newHome:next});
            }
            await reload();
            addToast(isReroll ? '已重新生成住所档案' : `${selChar.name}的家已统计完成`, 'success');
        } catch (e) {
            addToast(e instanceof Error ? e.message : '住所生成失败', 'error');
        } finally {
            setGenerating(false);
        }
    }, [selChar, apiConfig, profile, reload, addToast]);

    const homeDay = useLocalDateKey(residentTimeZone(selChar));
    const status = useMemo(() => profile && selChar ? homeToday(profile, selChar) : null, [profile, selChar, homeDay]);
    const openSource = async (messageId:number) => {
        if (!selId) return;
        try {
            const source = await DB.getMessageById(messageId);
            if (!source || !isHomeSource(source,selId)) {
                addToast('原消息已不可用','info');
                trackEvent('查看栖居来源失败');
                return;
            }
            appShortcutLaunch.request({appId:AppID.Chat,characterId:selId,returnToChat:{characterId:selId,messageId}});
            setActiveCharacterId(selId);
            openApp(AppID.Chat);
            trackEvent('查看栖居来源');
        } catch {
            addToast('原消息读取失败','error');
            trackEvent('查看栖居来源失败');
        }
    };
    const openEventEditor = (action: HomeLifeEventType = 'buy', name = '', room = '', item?: HomeReview) => {
        if (!status) return;
        setProposal(item);
        setEventDate(item ? voyageLocalDate(status.zone,new Date(item.at)) : status.today);
        setDirty(false);
        setEditorAction(action);
        setTarget(''); setAudit(undefined);
        setEditorName(name);
        setEditorRoom(room);
        setEditorKind('durable');
        setEditorExpiry('');
        setEditorOpen(true);
    };

    const handleManualEvent = useCallback(async () => {
        if (!selId || !status || !profile || !editorName.trim()) {
            addToast('先填写物品或补给名称', 'error');
            return;
        }
        if (editorAction === 'discard' && !await requestConfirm({
            title:'丢弃或清空「'+editorName.trim()+'」？', message:'房间物品将被移除，补给将标为用完。', confirmText:'确认丢弃', variant:'danger',
        })) return;
        setSavingEvent(true);
        try {
            const dateTime = homeEventTime(eventDate,status.zone);
            const now = proposal?.at ?? dateTime;
            const input = editorAction === 'buy'
                ? { type: 'buy' as const, name: editorName, roomName: editorRoom, kind: editorKind, expiryDate: editorKind === 'consumable' ? editorExpiry : '' }
                : editorAction === 'restock'
                    ? { type: 'restock' as const, name: editorName, roomName: editorRoom, expiryDate: editorExpiry }
                    : { type: editorAction, name: editorName };
            const result = await recordHomeLifeEvent(selId, input, {
                source:'manual', targetId:target || undefined, level:audit, cycleDays:audit ? cycle : undefined,
                occurredOn:eventDate, now, zone:status.zone, eventId:proposal?.id, messageId:proposal?.messageId, review:proposal,
            });
            if (!result) throw new Error('住所档案不存在，请重新读取');
            if (audit) trackEvent(result.changed ? '手动核对补给' : '手动核对补给失败');
            else trackEvent(result.changed ? '保存栖居记录' : '保存栖居记录失败');
            addToast(result.summary, result.changed ? 'success' : 'info');
            if (result.changed) {
                setEditorOpen(false);
                await reload();
            }
        } catch (error) {
            if (audit) trackEvent('手动核对补给失败');
            else trackEvent('保存栖居记录失败');
            addToast(error instanceof Error ? error.message : '这次修正没有保存，请再试一次', 'error');
        } finally {
            setSavingEvent(false);
        }
    }, [selId, status, profile, proposal, eventDate, requestConfirm, target, cycle, audit, editorAction, editorName, editorRoom, editorKind, editorExpiry, reload, addToast]);

    // 需要关注的事：过期/临期物品 + 见底补给（放顶部当"今日提醒"）
    const kept = confirmReroll && profile ? recordedInventory(profile) : null;
    const restore = async (id:string) => {
        setSavingEvent(true);
        try {
            const result = await restoreRemovedItem(selId!,id);
            if (result) addToast(result.summary,'success');
            await reload();
        } catch (e) { addToast((e as Error).message,'error'); }
        finally { setSavingEvent(false); }
    };
    const petLife = selChar?.home3D?.petLife;
    const sameName = (v: string) => v.replace(/\s/g,'').toLowerCase() === editorName.replace(/\s/g,'').toLowerCase();
    const candidates = profile && editorAction !== 'buy' ? [
        ...profile.rooms.flatMap(room => room.items.filter(i => sameName(i.name) && (!proposal || !i.id.startsWith('voyage/')) && (editorAction === 'discard' || i.kind === 'consumable' || i.expiryDate)).map(i => ({id:i.id, expiry:i.expiryDate, label:room.name+' '+(i.expiryDate ?? i.name)}))),
        ...profile.supplies.filter(s => sameName(s.name) && !editorExpiry && (!proposal || s.level !== 'out' || editorAction === 'restock')).map(s => ({id:s.id, expiry:undefined, label:'补给 '+s.name})),
    ] : [];

    const alerts = useMemo(() => {
        if (!profile || !status) return [];
        const out: { icon: React.ReactNode; text: string; tone: 'warn' | 'info' }[] = [];
        for (const room of profile.rooms) {
            for (const item of room.items) {
                if (!item.expiryDate) continue;
                const d = status!.daysUntil(item.expiryDate);
                if (d < 0) out.push({ icon: <Warning size={13} weight="fill" />, text: `${item.name} 已过期 ${Math.abs(d)} 天`, tone: 'warn' });
                else if (d <= 14) out.push({ icon: <Timer size={13} weight="fill" />, text: d === 0 ? item.name+' 今天到期' : `${item.name} 还有 ${d} 天到期`, tone: 'info' });
            }
        }
        for (const s of profile.supplies) {
            if (status.estimates.get(s.id)?.low) out.push({ icon: <Timer size={13} />, text: s.name + '预计偏少', tone: 'info' });
            if (s.level === 'out') out.push({ icon: <Warning size={13} weight="fill" />, text: `${s.name}用完了，该补货了`, tone: 'warn' });
        }
        return out;
    }, [profile, status]);

    const renderRoom = (room: HomeRoom) => {
        const open = openRoomId === room.id;
        return (
            <div key={room.id} className="rounded-2xl overflow-hidden" style={CARD}>
                <button aria-expanded={open} onClick={() => setOpenRoomId(open ? null : room.id)} className="w-full px-4 py-3.5 flex items-center gap-3 text-left active:scale-[0.995] transition-transform">
                    <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-100 flex items-center justify-center text-lg shrink-0">{room.icon || '🚪'}</div>
                    <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold text-slate-700 truncate">{room.name}</div>
                        <div className="text-[10px] text-slate-400 truncate mt-0.5">{room.note || `${room.items.length} 件物品`}</div>
                    </div>
                    <span className="text-[10px] text-slate-400 tabular-nums shrink-0">{room.items.length} 件</span>
                    {open ? <CaretUp size={14} className="text-slate-300 shrink-0" /> : <CaretDown size={14} className="text-slate-300 shrink-0" />}
                </button>
                {open && (
                    <div className="border-t border-slate-100 divide-y divide-slate-50">
                        {room.items.map(item => {
                            const d = item.expiryDate ? status!.daysUntil(item.expiryDate) : null;
                            return (
                                <div key={item.id} className="px-4 py-2.5 flex items-center gap-3">
                                    <span className="text-base shrink-0 w-6 text-center">{item.icon || '📦'}</span>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-xs font-bold text-slate-600 truncate">{item.name}</div>
                                        {item.note && <div className="text-[10px] text-slate-400 truncate mt-0.5">{item.note}</div>}
                                    </div>
                                    {d != null && (
                                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${d < 0 ? 'bg-rose-100 text-rose-500' : d <= 14 ? 'bg-amber-100 text-amber-600' : 'bg-slate-100 text-slate-500'}`}>
                                            {d < 0 ? `过期 ${Math.abs(d)} 天` : `${item.expiryDate} 到期`}
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                        {room.items.length === 0 && <div className="px-4 py-3 text-[11px] text-slate-300">空荡荡的</div>}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="h-full w-full flex flex-col relative overflow-hidden bg-[#f0f5f4] text-slate-700 font-sans [color-scheme:light] [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-teal-500 [&_button:disabled]:opacity-50 [&_button:hover]:brightness-95">
            {confirmDialog}
            {/* 背景辉光 */}
            <div className="absolute inset-x-0 top-0 h-[45%] pointer-events-none" style={{ background: 'radial-gradient(120% 70% at 50% 0%, rgba(255,255,255,0.9), rgba(94,234,212,0.14) 45%, transparent 72%)' }} />

            {/* Header：列表页返回=关App；详情页返回=回列表 */}
            <div className="border-b border-slate-200/60 sticky top-0 z-20 shrink-0 backdrop-blur-sm" style={{ paddingTop: 'var(--chrome-top)' }}>
                <div className="pt-1 pb-3 px-5 flex items-center gap-2.5">
                    <button disabled={savingEvent} onClick={() => selId ? setSelId(null) : closeApp()} className="p-2 -ml-2 rounded-full active:scale-90 transition-transform hover:bg-black/5" aria-label="返回">
                        <ArrowLeft size={22} className="text-teal-500" weight="bold" />
                    </button>
                    <div className="flex items-center gap-2 min-w-0">
                        {selId && selChar ? (
                            <>
                                <div className="w-6 h-6 rounded-lg overflow-hidden shrink-0">
                                    {selChar.avatar ? <img src={selChar.avatar} className="w-full h-full object-cover" alt="" /> : <div className="w-full h-full bg-slate-200 flex items-center justify-center text-[10px] font-bold">{selChar.name[0]}</div>}
                                </div>
                                <span className="text-sm font-bold tracking-wide truncate">{selChar.name} 的栖居</span>
                            </>
                        ) : (
                            <>
                                <Lightbulb size={18} className="text-teal-500" weight="fill" />
                                <span className="text-sm font-bold tracking-wide">栖居</span>
                            </>
                        )}
                    </div>
                    <div className="ml-auto flex items-center gap-0.5 shrink-0">
                        {selId && profile && (
                            <>
                                <button onClick={() => reload()} disabled={loading || generating} className="p-2 rounded-full active:scale-90 transition-transform hover:bg-black/5 disabled:opacity-40" aria-label="重新读取" title="重新读取最新档案">
                                    <ArrowsClockwise size={18} className={`text-teal-500 ${loading ? 'animate-spin' : ''}`} weight="bold" />
                                </button>
                                <button onClick={() => openEventEditor()} className="p-2 rounded-full active:scale-90 transition-transform hover:bg-black/5" aria-label="记录生活事件" title="手动修正物品或补给">
                                    <Plus size={19} className="text-teal-500" weight="bold" />
                                </button>
                                <button onClick={() => setConfirmReroll(true)} disabled={generating} className="px-2 py-1.5 rounded-lg text-[10px] font-bold text-slate-400 hover:bg-black/5 disabled:opacity-40">重置</button>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* 角色列表页 */}
            {!selId && (
                <div className="flex-1 overflow-y-auto no-scrollbar px-5 py-4 z-10">
                    <div className="grid grid-cols-2 gap-3">
                        {characters.map(c => {
                            const brief = homeBriefs[c.id];
                            return (
                                <button key={c.id} onClick={() => setSelId(c.id)} className="rounded-3xl p-4 text-left active:scale-[0.97] transition-transform" style={CARD}>
                                    <div className="w-12 h-12 rounded-2xl overflow-hidden border-2 border-white shadow-sm">
                                        {c.avatar ? <img src={c.avatar} className="w-full h-full object-cover" alt="" loading="lazy" /> : <div className="w-full h-full bg-slate-200 flex items-center justify-center text-base font-bold">{c.name[0]}</div>}
                                    </div>
                                    <div className="text-sm font-black text-slate-700 truncate mt-3">{c.name}</div>
                                    <div className={`text-[10px] truncate mt-1 ${brief ? 'text-teal-600' : 'text-slate-300'}`}>
                                        {brief ? `🏠 ${brief}` : '还没接入'}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                    {characters.length === 0 && <div className="text-center text-slate-300 text-xs py-16">还没有角色</div>}
                </div>
            )}

            {selId && (
            <div className="flex-1 overflow-y-auto no-scrollbar px-5 py-4 space-y-3 z-10">
                <div role="status" className="text-center text-sm">
                    {error && <button type="button" onClick={reload} className="my-8 rounded-xl bg-white/90 px-4 py-3 text-sm font-medium text-slate-700 shadow-sm hover:bg-white focus-visible:ring-2 focus-visible:ring-primary">{error}，重试</button>}
                </div>
                {loading && <div className="text-center text-slate-300 text-xs py-16">加载中…</div>}

                {/* 空档案引导 */}
                {!loading && !error && !profile && selChar && (
                    <div className="rounded-3xl p-8 text-center" style={CARD}>
                        <Sparkle size={32} className="text-teal-400 mx-auto" weight="fill" />
                        <div className="text-base font-black mt-4 text-slate-700">{selChar.name} 的家还没接入</div>
                        <button onClick={() => handleGenerate(false)} disabled={generating}
                            className="mt-6 px-6 py-3 rounded-2xl text-sm font-bold text-white bg-teal-500 hover:bg-teal-400 active:scale-95 transition-all disabled:opacity-50 shadow-[0_6px_20px_rgba(20,184,166,0.35)]">
                            {generating ? '生成中…' : '建立住所档案'}
                        </button>
                    </div>
                )}

                {!loading && profile && (
                    <>
                        {/* 住所 hero */}
                        <div className="rounded-3xl p-5" style={CARD}>
                            <div className="text-[10px] font-bold tracking-[0.25em] uppercase text-slate-400">{selChar?.name} 的家</div>
                            <div className="text-xl font-black text-slate-700 mt-1">{profile.homeName || '住所'}</div>
                            {profile.homeNote && <div className="text-[11px] text-slate-400 mt-1.5 leading-relaxed">{profile.homeNote}</div>}
                        </div>

                        <HomeChatReview key={profile.charId} profile={profile} refresh={reload} style={CARD} openSource={openSource}
                            review={item=>openEventEditor(item.action,item.name,'',item)} />

                        {/* 今日提醒 */}
                        {alerts.length > 0 && (
                            <div className="rounded-2xl p-4 space-y-2" style={CARD}>
                                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400">需要留意</div>
                                {alerts.map((a, i) => (
                                    <div key={i} className={`flex items-center gap-2 text-[11px] font-semibold ${a.tone === 'warn' ? 'text-rose-500' : 'text-amber-600'}`}>
                                        {a.icon}<span>{a.text}</span>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* 补给档位 */}
                        {profile.supplies.length > 0 && (
                            <div>
                                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 px-1 mb-2">补给情况</div>
                                <div className="rounded-2xl divide-y divide-slate-50" style={CARD}>
                                    {profile.supplies.map(s => {
                                        const estimate = status?.estimates.get(s.id);
                                        const meta = LEVEL_META[s.level];
                                        return (
                                            <div key={s.id} className="px-4 py-3">
                                                <div className="flex items-center gap-3">
                                                    <span className="text-base shrink-0 w-6 text-center">{s.icon || '📦'}</span>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="text-xs font-bold text-slate-600 truncate">{s.name}</div>
                                                        <div className="text-[10px] text-slate-500 truncate mt-0.5">{estimate ? `在家使用约 ${estimate.days} 天` : s.note}</div>
                                                    </div>
                                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${meta.cls}`}>{meta.text}</span>
                                                    <button className="rounded-xl bg-teal-50 px-2 py-1.5 font-bold text-[11px] text-teal-700 hover:bg-teal-100 active:scale-95" onClick={() => {
                                                        openEventEditor('restock', s.name);
                                                        setTarget(s.id); setAudit(s.level); setCycle(dailySupply(s));
                                                    }}>核对</button>
                                                </div>
                                                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2 ml-9">
                                                    <div className={`h-full rounded-full transition-all duration-700 ${BAR_COLOR[s.level]}`} style={{ width: `${meta.bar}%` }} />
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {/* 房间 */}
                        {!!petLife?.pets.length && <div className="space-y-2">
                                <div className="text-[10px] font-bold tracking-[0.2em] text-slate-500">家园里的伙伴</div>
                                <div style={CARD} className="rounded-2xl divide-y divide-slate-100">
                                    {petLife.pets.map(pet => {
                                        const last = petLife.events.filter(event => event.petId === pet.id).sort((a,b) => b.at-a.at)[0];
                                        return <div key={pet.id} className="px-4 py-3">
                                            <div className="text-xs font-bold text-slate-700">{pet.name}</div>
                                            {last && <div className="mt-1 text-[11px] text-slate-500">{last.text}</div>}
                                        </div>;
                                    })}
                                </div>
                            </div>}
                            {profile.rooms.length > 0 && (
                            <div>
                                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 px-1 mb-2">房间</div>
                                <div className="space-y-2">{profile.rooms.map(renderRoom)}</div>
                            </div>
                        )}

                        {profile.recentEvents && profile.recentEvents.length > 0 && (
                            <div className="rounded-2xl p-4" style={CARD}>
                                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-400 mb-2">最近更新</div>
                                <div className="space-y-2.5">
                                    {profile.recentEvents.slice(0, showHistory ? 20 : 3).map(event => (
                                        <div key={event.id} className="text-[11px] leading-relaxed">
                                            <div className="flex items-center gap-2 font-semibold text-slate-600">
                                                <span className="flex-1">{event.summary}</span>
                                                {(event.removed || event.previousSupply) && <button disabled={savingEvent || !!event.restoredAt} onClick={()=>restore(event.id)} className="rounded-xl bg-teal-50 px-3 py-2 text-teal-700 hover:bg-teal-100 focus-visible:ring-2 focus-visible:ring-teal-400 disabled:opacity-50">{event.restoredAt ? '已恢复' : event.previousSupply ? '撤销补给变动' : '恢复物品'}</button>}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 mt-1">
                                                <span>{event.source === 'chat' ? 'TA 的聊天记录' : event.source === 'voyage' ? '旅迹' : event.messageId ? (event.speaker ? (event.speaker === 'user' ? '我的补记' : 'TA 的补记') : '聊天补记') : '手动修正'}</span>
                                                <time>{event.occurredOn ?? new Date(event.timestamp).toLocaleString('zh-CN', { timeZone:status?.zone, month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit' })}</time>
                                                {event.messageId && <button className="rounded-lg text-teal-700 py-1 px-2 hover:bg-teal-50" onClick={()=>openSource(event.messageId!)}>查看原话</button>}
                                            </div>
                                        </div>
                                    ))}
                                    {profile.recentEvents.length > 3 && <button onClick={()=>setShowHistory(!showHistory)} className="w-full py-2 rounded-xl bg-slate-50 text-xs text-slate-600 hover:bg-teal-50 focus-visible:ring-2 focus-visible:ring-teal-400">{showHistory?'收起':'更多记录'}</button>}
                                </div>
                            </div>
                        )}


                    </>
                )}
            </div>
            )}

            {/* 手动记录生活事件：与聊天指令共用 homeOps，不走另一套猜测逻辑 */}
            {editorOpen && (
                <div className="absolute inset-0 z-50 flex items-center justify-center p-5 animate-fade-in" role="dialog" aria-modal="true" aria-label="记录生活事件">
                    <div className="absolute inset-0 bg-black/30" onClick={cancelEdit} />
                    <div onChange={()=>setDirty(true)} className="relative w-full max-h-[88%] overflow-y-auto no-scrollbar rounded-3xl p-5 bg-white shadow-2xl border border-slate-100">
                        <div className="text-sm font-black text-slate-700">{audit ? '核对补给' : proposal ? (proposal.speaker === 'user' ? '核对我的原话' : '核对 TA 的原话') : '记录生活变化'}</div>
                        <label className="block mt-3">
                            <span className="text-xs font-bold text-slate-500">发生日期</span>
                            <input type="date" required value={eventDate} readOnly={!!proposal} max={status?.today}
                                onChange={event=>setEventDate(event.target.value)} className="mt-1.5 w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 outline-none focus:border-teal-500 read-only:text-slate-500" />
                        </label>
                        <div className="block mt-4">
                            <span className="text-xs font-bold text-slate-500">{audit ? '实际余量' : '发生了什么'}</span>
                            {audit ? <div className="mt-2 space-y-3">
                                <div className="flex gap-1">
                                    {(Object.keys(LEVEL_META) as HomeSupplyLevel[]).map(level => <button key={level} aria-pressed={level===audit} onClick={() => { setAudit(level); setDirty(true); }} className={'rounded-xl flex-1 text-xs py-2 font-semibold hover:opacity-80 ' + (audit === level ? 'bg-teal-500 text-white' : 'bg-slate-100 text-slate-600')}>{LEVEL_META[level].text}</button>)}
                                </div>
                                <label className="block text-xs text-slate-600">一份通常用多久
                                    <select value={cycle} onChange={e => setCycle(Number(e.target.value))} className="mt-1.5 w-full rounded-xl bg-slate-50 border border-slate-200 p-2 text-slate-700 focus:border-teal-400">
                                        {[0,3,5,7,14,21,30,60,90].map(n => <option key={n} value={n}>{n ? n+' 天' : '不估算'}</option>)}
                                    </select>
                                </label>
                            </div> : <select aria-label="发生了什么" disabled={!!proposal} value={editorAction} onChange={event => { setEditorAction(event.target.value as HomeLifeEventType); setTarget(''); setEditorExpiry(''); }} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 outline-none focus:border-teal-300">
                                <option value="buy">购买了新物品</option>
                                <option value="restock">购买补给 / 重新补货</option>
                                <option value="consume">吃完 / 用完</option>
                                <option value="discard">丢弃 / 清空</option>
                            </select>}
                        </div>

                        <label className="block mt-3">
                            <span className="text-[10px] font-bold text-slate-400">物品或补给名称</span>
                            <input readOnly={!!audit || !!proposal?.name} value={editorName} onChange={event => { setEditorName(event.target.value); setTarget(''); }} list="home-life-targets" maxLength={40} placeholder="例如：牛奶、纸巾、咖啡机" className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 outline-none focus:border-teal-300" />
                            <datalist id="home-life-targets">
                                {Array.from(new Set([
                                    ...(profile?.rooms.flatMap(room => room.items.map(item => item.name)) || []),
                                    ...(profile?.supplies.map(supply => supply.name) || []),
                                ])).map(name => <option key={name} value={name} />)}
                            </datalist>
                        </label>

                        {!audit && (proposal || candidates.length > 1) && <div className="mt-3 flex flex-wrap gap-2">
                            {candidates.map((c,index) => <button key={c.id} aria-pressed={target===c.id} onClick={() => { setTarget(c.id); setDirty(true); }} className={'px-3 py-2 rounded-xl text-xs hover:opacity-80 focus-visible:ring-2 focus-visible:ring-teal-400 '+(target===c.id?'bg-teal-500 text-white':'bg-slate-100 text-slate-600')}>{candidates.length > 1 && (index+1)+' '}{c.label}</button>)}
                            {!candidates.length && <span className="text-xs text-slate-500">暂无匹配物品</span>}
                        </div>}
                        {!audit && (editorAction === 'buy' || editorAction === 'restock') && (
                            <label className="block mt-3">
                                <span className="text-[10px] font-bold text-slate-400">所在房间</span>
                                <input value={editorRoom} onChange={event => setEditorRoom(event.target.value)} maxLength={20} placeholder={editorAction === 'buy' ? '例如：厨房（留空归入其他）' : '留空默认厨房'} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 outline-none focus:border-teal-300" />
                            </label>
                        )}

                        {editorAction === 'buy' && (
                            <label className="block mt-3">
                                <span className="text-[10px] font-bold text-slate-400">物品类型</span>
                                <select value={editorKind} onChange={event => setEditorKind(event.target.value as HomeItemKind)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 outline-none focus:border-teal-300">
                                    <option value="durable">耐用品（家具、家电、摆件）</option>
                                    <option value="consumable">消耗品（食品、会用完的物品）</option>
                                </select>
                            </label>
                        )}

                        {!audit && (editorAction === 'restock' || (editorAction === 'buy' && editorKind === 'consumable')) && (
                            <label className="block mt-3">
                                <span className="text-[10px] font-bold text-slate-400">新保质期（可选）</span>
                                <input type="date" min={eventDate} value={editorExpiry} onChange={event => { setEditorExpiry(event.target.value); setTarget(''); }} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600 outline-none focus:border-teal-300" />
                                {editorAction === 'restock' && !editorExpiry && candidates.some(c=>c.expiry && (c.id === target || candidates.length===1)) && <span className="block text-[10px] text-amber-700 mt-1">不填将清除旧保质期</span>}
                            </label>
                        )}

                        <div className="flex gap-2 mt-5">
                            <button onClick={cancelEdit} disabled={savingEvent} className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-slate-100 text-slate-500 active:scale-95 transition-all disabled:opacity-50">取消</button>
                            <button onClick={handleManualEvent} disabled={savingEvent || !editorName.trim() || !eventDate || (!target && (!!proposal || candidates.length > 1))} className="flex-1 py-2.5 rounded-xl text-xs font-bold text-white bg-teal-500 hover:bg-teal-400 active:scale-95 transition-all disabled:opacity-50">
                                {savingEvent ? '保存中…' : proposal ? '确认补记' : '保存'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 重置确认：只有这里会覆盖整套档案 */}
            {confirmReroll && (
                <div className="absolute inset-0 z-50 flex items-center justify-center p-8 animate-fade-in" role="dialog" aria-modal="true" aria-label="重置住所档案">
                    <div className="absolute inset-0 bg-black/30" onClick={() => setConfirmReroll(false)} />
                    <div className="relative w-full max-h-full overflow-y-auto no-scrollbar rounded-3xl p-6 bg-white shadow-2xl border border-slate-100">
                        <div className="text-sm font-black text-slate-700">重置 {selChar?.name} 的住所档案？</div>
                        {kept && <div className="text-xs text-slate-600 mt-3 space-y-2">
                            <div>重新生成房间和未核对的物品、补给</div>
                            <div className="rounded-xl bg-teal-50 text-teal-800 p-3 max-h-48 overflow-y-auto no-scrollbar space-y-1">
                                <div className="font-semibold">保留生活记录和以下物品</div>
                                {kept.rooms.map(room=><div key={room.id}>{room.name}　{room.items.map(i=>i.name).join('、')}</div>)}
                                {!!kept.supplies.length && <div>补给　{kept.supplies.map(s=>s.name).join('、')}</div>}
                                {!kept.rooms.length && !kept.supplies.length && <div>暂无已记录物品</div>}
                            </div>
                        </div>}
                        <div className="flex gap-2 mt-5">
                            <button onClick={() => setConfirmReroll(false)} className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-slate-100 text-slate-500 active:scale-95 transition-all">算了</button>
                            <button onClick={() => handleGenerate(true)} disabled={generating} className="flex-1 py-2.5 rounded-xl text-xs font-bold text-white bg-teal-500 hover:bg-teal-400 active:scale-95 transition-all disabled:opacity-50">
                                {generating ? '生成中…' : '确认重置'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default SmartHomeApp;

const readHome=(id:string)=>DB.getHomeProfile(id);
