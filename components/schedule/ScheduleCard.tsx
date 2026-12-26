
import React, { useState, useRef, useEffect } from 'react';
import ScheduleItemDialog from './ScheduleItemDialog';
import { appShortcutLaunch } from '../../utils/appShortcutLaunch';
import { trackEvent } from '../../utils/analytics';
import { AppID, DailySchedule, ScheduleSlot, ScheduleRevision, CharacterProfile, OSTheme } from '../../types';
import { getCurrentScheduleSlotIndex, getScheduleWallClock } from '../../utils/scheduleTime';
import { useTickingNow } from '../../hooks/useTickingNow';
import { resolveCharTimeZone, tzShortLabel } from '../../utils/timezone';
import { useOS } from '../../context/OSContext';
import { resolveScheduleCardPalette, type ScheduleCardPalette } from '../../utils/scheduleAppearance';
import ScheduleAppearanceButton, { ScheduleCustomCssStyle } from './ScheduleAppearanceButton';
import TokenImg from '../os/TokenImg';
import ScheduleTheaterButton from './ScheduleTheaterButton';
import {getHomeScheduleRooms, homePositionLabel} from '../../utils/homeSchedule';

import { putImageBlob } from '../../utils/blobRef';
import { imageFailure } from '../../hooks/useImagePicker';
import { processImageToBlob } from '../../utils/file';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { tapArea } from '../chat/tapArea';

interface ScheduleCardProps {
    schedule: DailySchedule | null;
    emptyLabel?: string;
    character: CharacterProfile | null;
    contentColor?: string;
    compact?: boolean; // widget mode (no editing)
    onEdit?: (index: number, slot: ScheduleSlot) => void | Promise<void>;
    onDelete?: (index: number) => void | Promise<void>;
    onReroll?: () => void;
    onCoverImageChange?: (imageRef: string) => void | Promise<void>;
    onPlayTheater?: (index: number) => void; // 点某个「已过去/正在进行」时段的播放按钮 → 小剧场
    isGenerating?: boolean;
    /** 嵌在浅色面板里（小小窝「生活碎片」抽屉）：深色配色换成同色相的浅色，头像以圆形完整显示。别处不传，保持原样。 */
    lightSurface?: boolean;
}

// ⑦ 修订来源角标：事件驱动日程修订（utils/scheduleRevision.ts）的来源 icon
export const REVISION_SOURCE_ICON: Record<ScheduleRevision['source'], string> = {
    chat: '💬', group: '👥', call: '📞', date: '🌸', world: '🏠',
};
const REVISION_SOURCE_LABEL: Record<ScheduleRevision['source'], string> = {
    chat: '聊天', group: '群聊', call: '通话', date: '见面', world: '家园',
};

/** 某个时段命中的修订记录（modify/add 的 after 落在该时段） */
export const revisionsForSlot = (revisions: ScheduleRevision[] | undefined, startTime: string) =>
    (revisions || []).filter(r => r.changes.some(c => c.after?.startTime === startTime && (c.type === 'modify' || c.type === 'add')));
// 嵌入浅色面板时用的浅色配色：沿用系统主题色相，只把底换浅、字换深
const lightSurfacePalette = (hue: number): ScheduleCardPalette => ({
    preset: 'original',
    background: `linear-gradient(145deg, hsl(${hue}, 45%, 98%), hsl(${hue}, 35%, 94%))`,
    base: `hsl(${hue}, 35%, 94%)`,
    text: '#334155',
    accent: `hsl(${hue}, 55%, 45%)`,
    accentSoft: `hsla(${hue}, 60%, 55%, 0.14)`,
    line: 'rgba(51,65,85,0.12)',
    isOriginal: true,
});

const formatDate = (now: Date) => now.toLocaleDateString('zh-CN', {month:'short',day:'numeric',weekday:'short'});

const formatClock = (now: Date): string =>
    `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

export const ScheduleCardView: React.FC<ScheduleCardProps & {theme:OSTheme;previewNow?:Date;openVoyage?:()=>void}> = ({
    theme,previewNow,openVoyage,
    schedule,
    emptyLabel = '暂无日程',
    character,
    contentColor: inheritedContentColor = '#ffffff',
    compact = false,
    onEdit,
    onDelete,
    onReroll,
    onCoverImageChange,
    onPlayTheater,
    isGenerating = false,
    lightSurface = false,
}) => {
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [selection, setSelection] = useState<{ slot: ScheduleSlot; edit: boolean } | null>(null);
    const [openRevKey, setOpenRevKey] = useState<string | null>(null);
    const [showRevLog, setShowRevLog] = useState(false);
    const coverInputRef = useRef<HTMLInputElement>(null);
    const [coverUploadError, setCoverUploadError] = useState('');

    const longPressTimerRef = useRef<number | null>(null);
    const longPressTriggeredRef = useRef(false);
    const LONG_PRESS_MS = 500;
    useEffect(() => () => cancelLongPress(),[schedule]);

    const startLongPress = (slot: ScheduleSlot) => {
        longPressTriggeredRef.current = false;
        if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = window.setTimeout(() => {
            longPressTriggeredRef.current = true;
            setSelection({slot,edit:false});
        }, LONG_PRESS_MS);
    };

    const cancelLongPress = () => {
        if (longPressTimerRef.current) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };

    const tickingNow = useTickingNow(previewNow);
    const wallClock = getScheduleWallClock(character, tickingNow);
    const currentIdx = schedule ? getCurrentScheduleSlotIndex(schedule.slots, character, tickingNow) : -1;
    // 角色设了自己的时区时，上面那个钟走的是 ta 那边的时间——标出地名，
    // 免得用户拿它当自己的手机时间读。
    const charTzName = (() => {
        const tz = resolveCharTimeZone(character);
        return tz ? tzShortLabel(tz) : '';
    })();
    const charAvatar = character?.avatar;
    const charName = character?.name || '角色';
    const coverImage = schedule?.coverImage;
    const homeRooms = character?.home3D?.rooms.length ? character.home3D.rooms : getHomeScheduleRooms(character);


    const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || !onCoverImageChange) return;
        e.target.value = '';
        setCoverUploadError('');
        try {
            // Store original pixels once; each day's schedule keeps a durable token.
            await onCoverImageChange(await putImageBlob(await processImageToBlob(file, { skipCompression: true })));
        } catch (error) {
            setCoverUploadError(imageFailure('日程头图', error, file));
        }
    };

    const chosenPalette = resolveScheduleCardPalette(
        theme.scheduleCardAppearance,
        theme.hue || 260,
        inheritedContentColor,
    );
    const isDarkChosenPalette = (() => {
        if (chosenPalette.preset === 'cream' || chosenPalette.preset === 'sakura' || chosenPalette.preset === 'mint') return false;
        if (chosenPalette.preset === 'original' || chosenPalette.preset === 'twilight' || chosenPalette.preset === 'midnight') return true;
        const m = /^#([0-9a-f]{6})$/i.exec(chosenPalette.text.trim());
        if (!m) return true;
        const v = Number.parseInt(m[1], 16);
        return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) > 140;
    })();
    // 用户本来就选了浅色配色时照用；深色配色嵌进浅色面板太突兀，换成浅色版
    const useLightSurface = lightSurface && isDarkChosenPalette;
    const palette = useLightSurface ? lightSurfacePalette(theme.hue || 260) : chosenPalette;
    const contentColor = palette.text;
    const accentHsl = palette.accent;
    const accentBg = palette.accentSoft;
    const cardBg = palette.base;
    const scheduleVars = {
        '--schedule-bg': palette.background,
        '--schedule-text': palette.text,
        '--schedule-accent': palette.accent,
        '--schedule-accent-soft': palette.accentSoft,
        '--schedule-base': palette.base,
        '--schedule-line': palette.line,
    } as React.CSSProperties;

    // 只有时光契约的固定约定、或时段删光了的，也算还没有今天的日程
    const generated = !!schedule?.generatedAt && schedule.slots.length > 0;

    return (
        <div
            className="sully-schedule-root sully-schedule-card relative rounded-3xl overflow-hidden shadow-2xl [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-current [&_button:disabled]:opacity-50 [&_input:focus-visible]:ring-2 [&_input:focus-visible]:ring-current"
            style={{
                ...scheduleVars,
                background: palette.background,
                color: contentColor,
                border: `1px solid ${palette.line}`,
                // 圆角照样裁切，但不算滚动容器，长按菜单才能吸附到外层滚动区；不支持的旧系统沿用 overflow-hidden
                overflow: 'clip',
            }}
        >

            {/* Header */}
            <div className="sully-schedule-header relative px-5 pt-5 pb-3 flex items-start justify-between">
                <div>
                    <div className="flex items-center gap-2 mb-1">
                        <span className="text-[10px] font-bold tracking-[0.2em] uppercase opacity-50">{schedule?.voyage ? '旅迹' : '今日'}</span>
                        <div className="h-px flex-1 opacity-20" style={{ background: contentColor }}></div>
                    </div>
                    <h2 className="text-2xl font-black tracking-tight" style={{ color: accentHsl }}>{schedule?.voyage ? '行程' : '日程'}</h2>
                    {/* 时段行写的是「这件事几点开始」，这里补一个真正的当前时间，
                        否则只能拿 NOW 那行的数字当钟读 */}
                    <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span className="text-lg font-black font-mono leading-none tabular-nums" style={{ color: accentHsl }}>
                            {formatClock(wallClock)}
                        </span>
                        <span className="text-[10px] font-bold opacity-40">
                            {charTzName ? `${charName}当地` : '现在'}
                        </span>
                    </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1.5">
                        <span
                            className="text-[10px] font-bold px-2 py-0.5 rounded-full border"
                            style={{ background: accentBg, borderColor: palette.line }}
                        >
                            {formatDate(wallClock)}
                        </span>
                        {/* 浅色嵌入时卡片不跟随所选配色，在这里换配色看不到效果；入口留在聊天和桌面的日程卡上 */}
                        {!previewNow&&!useLightSurface&&<ScheduleAppearanceButton compact />}
                    </div>
                    {charTzName && (
                        <span className="text-[11px] font-bold opacity-65 tracking-wide">
                            {charTzName}
                        </span>
                    )}
                    {schedule?.voyage && openVoyage && <button onClick={openVoyage} className="rounded-full text-xs font-semibold px-3 py-1.5 border hover:opacity-80 active:scale-95" style={{background:accentBg,borderColor:palette.line}}>查看行程册</button>}
                    {!schedule?.voyage && !compact && onReroll && !!schedule?.slots.length && (
                        <button
                            onClick={async () => {
                                if (schedule?.generatedAt && schedule.slots.length) {
                                    const confirmed = await requestConfirm({
                                        title: '重新生成今日日程？',
                                        message: '今日已生成的安排将被替换，固定约定保留。',
                                        confirmText: '重新生成',
                                        variant: 'warning',
                                    });
                                    if (!confirmed) return;
                                }
                                onReroll();
                            }}
                            disabled={isGenerating || !!selection}
                            className="text-[10px] font-bold px-2 py-0.5 rounded-full border transition-all active:scale-95 disabled:opacity-30"
                            style={{ background: accentBg, borderColor: palette.line }}
                        >
                            {tapArea('-ml-[17px] -mr-[69px] w-[86px] min-w-[86px]', 'h-[37px] -mt-[15px] -mb-[22px]')}{isGenerating ? '生成中…' : schedule.generatedAt ? '↻ 重新生成' : '生成今日日程'}
                        </button>
                    )}
                </div>
            </div>

            {coverUploadError && <p role="alert" className="px-4 py-2 text-xs text-red-500">{coverUploadError}</p>}
            {/* Content: Character Image Banner on top, Schedule List below */}
            <div className="flex flex-col">
                {/* Character Image Banner */}
                <div className="sully-schedule-cover relative w-full h-32 overflow-hidden flex-shrink-0">
                    {lightSurface && !coverImage && charAvatar ? (
                        // 没设看板图、拿头像顶上时，横幅会把头像裁得只剩一角；嵌入时改成完整的圆形头像
                        <div className="absolute inset-0 z-[15] flex items-center justify-center">
                            <TokenImg value={charAvatar} alt="" className="w-20 h-20 rounded-full object-cover border-2 shadow-sm" style={{ borderColor: palette.line }} />
                        </div>
                    ) : (coverImage || charAvatar) ? (
                        <TokenImg
                            value={coverImage || charAvatar}
                            alt=""
                            className="absolute inset-0 w-full h-full object-cover opacity-70"
                            style={{ objectPosition: 'center 30%' }}
                        />
                    ) : (
                        <div className="absolute inset-0 opacity-10" style={{ background: `linear-gradient(135deg, ${accentHsl}, transparent)` }}></div>
                    )}

                    {/* Bottom gradient for blending into schedule */}
                    <div className="absolute inset-0 z-10" style={{ background: `linear-gradient(to bottom, transparent 30%, ${cardBg})` }}></div>

                    {/* Character name label */}
                    <div className="absolute bottom-2 right-3 z-20">
                        <span className="text-[10px] font-bold opacity-50 tracking-widest uppercase">
                            {charName}
                        </span>
                    </div>

                    {/* Cover image upload (non-compact) */}
                    {!compact && !schedule?.voyage && !!schedule?.generatedAt && onCoverImageChange && (
                        <button
                            onClick={() => coverInputRef.current?.click()}
                            className="absolute top-2 right-2 z-20 w-6 h-6 rounded-full bg-black/40 flex items-center justify-center text-white/60 hover:text-white/90 transition-colors text-[10px]"
                            aria-label="更换看板图" title="更换看板图"
                        >
                            ✎{tapArea('-ml-6 -mr-4 w-10 min-w-10')}
                        </button>
                    )}
                    <input ref={coverInputRef} type="file" accept="image/*" className="hidden" onChange={handleCoverUpload} />
                </div>

                {/* Schedule List */}
                <div className="sully-schedule-list px-5 pb-5 pt-1 space-y-1 min-w-0">
                    {isGenerating && !schedule ? (
                        <div className="py-12 text-center">
                            <div className="inline-block w-6 h-6 border-2 rounded-full animate-spin mb-3" style={{ borderColor: palette.line, borderTopColor: accentHsl }}></div>
                            <p className="text-xs opacity-40">正在生成日程...</p>
                        </div>
                    ) : schedule && schedule.slots.length > 0 ? (
                        schedule.slots.map((slot, idx) => {
                            const isCurrent = idx === currentIdx;
                            const isPast = currentIdx >= 0 && idx < currentIdx;
                            const isFuture = !isPast && !isCurrent; // 还没到的时段：按钮灰着，点了给提示
                            // ⑦ 该时段命中的修订（被事件改过/新增的时段打角标）
                            const slotRevs = revisionsForSlot(schedule.revisions, slot.startTime);

                            const editable = !compact && !!onEdit && !slot.contractSourceId && !schedule.voyage && !selection && !isGenerating;
                            const pressHandlers = editable ? {
                                onPointerDown: (e: React.PointerEvent) => {
                                    // 只对主指针（鼠标左键 / 触屏首指）起反应，忽略右键
                                    if (e.button !== undefined && e.button !== 0) return;
                                    startLongPress(slot);
                                },
                                onPointerUp: () => cancelLongPress(),
                                onPointerLeave: () => cancelLongPress(),
                                onPointerCancel: () => cancelLongPress(),
                                onClick: () => {
                                    // 长按已触发时不再执行 tap-to-edit，避免抬手时误进入编辑
                                    if (longPressTriggeredRef.current) {
                                        longPressTriggeredRef.current = false;
                                        return;
                                    }
                                    setSelection({slot,edit:true});
                                },
                                // 屏蔽原生长按右键菜单，避免与自定义长按冲突
                                onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
                            } : {};
                            return (
                                <React.Fragment key={idx}>
                                <div
                                    className={`sully-schedule-item ${isCurrent ? 'sully-schedule-item-current' : ''} relative flex items-start gap-3 py-2 px-3 rounded-xl transition-all ${
                                        isCurrent ? 'border border-white/20' : 'border border-transparent'
                                    } ${editable ? 'cursor-pointer hover:bg-white/5 select-none' : ''}`}
                                    style={isCurrent ? { background: accentBg, borderColor: palette.line } : {}}
                                    {...pressHandlers}
                                >
                                    {/* Time */}
                                    <div className="flex flex-col items-center w-12 flex-shrink-0">
                                        <span className={`sully-schedule-time text-xs font-mono font-bold ${isPast ? 'opacity-30' : isCurrent ? 'opacity-100' : 'opacity-60'}`}>
                                            {slot.startTime}
                                        </span>
                                        {isCurrent && (
                                            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-full mt-0.5 animate-pulse" style={{ background: accentHsl, color: cardBg }}>
                                                此刻
                                            </span>
                                        )}
                                    </div>

                                    {/* Timeline dot + line */}
                                    <div className="sully-schedule-timeline flex flex-col items-center pt-1.5 flex-shrink-0">
                                        <div
                                            className={`w-2.5 h-2.5 rounded-full border-2 ${isPast ? 'opacity-30' : ''}`}
                                            style={{
                                                borderColor: isCurrent ? accentHsl : palette.line,
                                                background: isCurrent ? accentHsl : (isPast ? palette.line : 'transparent'),
                                            }}
                                        />
                                        {idx < schedule.slots.length - 1 && (
                                            <div className={`w-px flex-1 min-h-[16px] ${isPast ? 'opacity-15' : 'opacity-20'}`} style={{ background: contentColor }}></div>
                                        )}
                                    </div>

                                    {/* Content */}
                                    <div className={`flex-1 min-w-0 ${isPast ? 'opacity-30' : ''}`}>
                                        <div className="flex items-center gap-1.5">
                                            {slot.emoji && <span className="text-sm flex-shrink-0">{slot.emoji}</span>}
                                            <span className="sully-schedule-activity text-sm font-bold">{slot.activity}</span>
                                            {/* ⑦ 修订角标：点开展开改动前后对比 + 原因气泡 */}
                                            {slotRevs.length > 0 && (
                                                <button
                                                    className="flex-shrink-0 text-[11px] font-bold px-1 py-0.5 rounded-md border border-white/20 active:scale-90 transition-all"
                                                    style={{
                                                        background: openRevKey === slot.startTime ? accentHsl : 'rgba(255,255,255,0.08)',
                                                        color: openRevKey === slot.startTime ? cardBg : contentColor,
                                                    }}
                                                    title="被事件修订过，点击看改动"
                                                    onPointerDown={(e) => { e.stopPropagation(); cancelLongPress(); }}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        longPressTriggeredRef.current = false;
                                                        setOpenRevKey(k => (k === slot.startTime ? null : slot.startTime));
                                                    }}
                                                >
                                                    ↷{REVISION_SOURCE_ICON[slotRevs[slotRevs.length - 1].source]}
                                                </button>
                                            )}
                                            {/* ⑧ 日程完成度：过去的时段没被事件动过 = 按计划完成 ✓ */}
                                            {isPast && slotRevs.length === 0 && (
                                                <span className="flex-shrink-0 text-[11px] opacity-60" title="按计划完成">✓</span>
                                            )}
                                        </div>
                                        {slot.contractSourceId && <p className="text-[11px] opacity-70 mt-1">时光契约</p>}
                                        {slot.homePosition && <p className="text-[11px] opacity-60 mt-1">{homePositionLabel(slot, character)}</p>}
                                        {slot.description && (
                                            <p className="sully-schedule-description text-[11px] opacity-50 mt-0.5 leading-tight">{slot.description}</p>
                                        )}
                                    </div>

                                    {/* 小剧场播放按钮：全程都在，已过去/正在进行的可点（▶ 生成 / ↻ 重看）；
                                        还没到的时段灰着，点了冒个「还没到这个时间哦」的小提示。 */}
                                    {editable && <button aria-label={'编辑或删除 '+slot.startTime+' '+slot.activity} aria-haspopup="dialog"
                                        className="shrink-0 rounded-xl px-2 py-1 font-bold hover:bg-white/10 active:scale-95"
                                        onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation(); setSelection({slot,edit:false});}}>⋯</button>}
                                    {!schedule.voyage && !compact && !slot.contractSourceId && onPlayTheater && (
                                        <ScheduleTheaterButton slot={slot} future={isFuture} onPress={cancelLongPress}
                                            onPlay={() => { longPressTriggeredRef.current = false; onPlayTheater(idx); }} />
                                    )}
                                </div>
                                {/* ⑦ 修订展开卡片：改动前划线灰 → 改动后高亮，配角色第一人称原因气泡 */}
                                {openRevKey === slot.startTime && slotRevs.length > 0 && (
                                    <div className="ml-[60px] mr-3 mb-1 p-2.5 rounded-xl border border-white/15 space-y-2" style={{ background: 'rgba(255,255,255,0.05)' }}>
                                        {slotRevs.map(rev => {
                                            const hits = rev.changes.filter(c => c.after?.startTime === slot.startTime);
                                            return (
                                                <div key={rev.id}>
                                                    <div className="flex items-center gap-1 mb-1">
                                                        <span className="text-[10px]">{REVISION_SOURCE_ICON[rev.source]}</span>
                                                        <span className="text-[11px] opacity-50">
                                                            {REVISION_SOURCE_LABEL[rev.source]}{rev.sourceLabel ? `　${rev.sourceLabel}` : ''}　{new Date(rev.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                                                        </span>
                                                    </div>
                                                    {hits.map((c, ci) => (
                                                        <div key={ci} className="text-[11px] leading-tight">
                                                            {c.before && (
                                                                <p className="line-through opacity-40">{c.before.startTime} {c.before.emoji || ''}{c.before.activity}{c.before.description ? `（${c.before.description}）` : ''}</p>
                                                            )}
                                                            {c.before && c.after && <p className="opacity-30 text-[11px] pl-1">↓</p>}
                                                            {c.after && (
                                                                <p className="font-bold" style={{ color: c.type === 'add' ? '#86efac' : accentHsl }}>
                                                                    {c.type === 'add' ? '+ ' : ''}{c.after.startTime} {c.after.emoji || ''}{c.after.activity}{c.after.description ? `（${c.after.description}）` : ''}
                                                                </p>
                                                            )}
                                                        </div>
                                                    ))}
                                                    <p className="mt-1.5 text-[10px] leading-snug px-2 py-1.5 rounded-lg rounded-tl-sm opacity-80 inline-block" style={{ background: 'rgba(255,255,255,0.08)' }}>
                                                        「{rev.reason}」
                                                    </p>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                                </React.Fragment>
                            );
                        })
                    ) : (
                        <div className="py-12 text-center">
                            <p className="text-xs opacity-60">{emptyLabel}</p>
                            {onReroll && !schedule?.voyage && (
                                <button disabled={isGenerating} onClick={onReroll} className="mt-2 rounded-full border px-4 py-2 text-xs font-bold hover:opacity-80 active:scale-95 focus-visible:ring-2 focus-visible:ring-current disabled:opacity-50 transition" style={{ color: accentHsl }}>
                                    生成今日日程
                                </button>
                            )}
                        </div>
                    )}

                    {/* ⑦ 今日变动折叠区：按时间倒序列出当天所有修订（含被删时段） */}
                    {schedule && (schedule.revisions?.length || 0) > 0 && (
                        <div className="pt-2">
                            <button
                                className="flex items-center gap-1.5 pl-3 text-[10px] font-bold opacity-50 hover:opacity-80 transition-opacity"
                                onClick={() => setShowRevLog(v => !v)}
                            >
                                <span>↷ 今日变动 {schedule.revisions!.length}</span>
                                <span className="text-[11px]">{showRevLog ? '▲' : '▼'}</span>
                            </button>
                            {showRevLog && (
                                <div className="mt-1.5 space-y-1.5">
                                    {[...schedule.revisions!].reverse().map(rev => (
                                        <div key={rev.id} className="px-3 py-2 rounded-xl border border-white/10" style={{ background: 'rgba(255,255,255,0.04)' }}>
                                            <div className="flex items-center gap-1.5 mb-0.5">
                                                <span className="text-[10px]">{REVISION_SOURCE_ICON[rev.source]}</span>
                                                <span className="text-[11px] font-bold opacity-60">{REVISION_SOURCE_LABEL[rev.source]}{rev.sourceLabel ? `　${rev.sourceLabel}` : ''}</span>
                                                <span className="text-[11px] opacity-65 ml-auto">{new Date(rev.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                                            </div>
                                            <p className="text-[10px] opacity-70 leading-snug mb-1">「{rev.reason}」</p>
                                            {rev.changes.map((c, ci) => (
                                                <div key={ci} className="text-[10px] leading-tight flex items-center gap-1 flex-wrap">
                                                    {c.type === 'remove' ? (
                                                        <span className="line-through opacity-40">{c.before!.startTime} {c.before!.activity}</span>
                                                    ) : c.type === 'add' ? (
                                                        <span className="font-bold" style={{ color: '#86efac' }}>+ {c.after!.startTime} {c.after!.activity}</span>
                                                    ) : (
                                                        <>
                                                            <span className="line-through opacity-40">{c.before!.startTime} {c.before!.activity}</span>
                                                            <span className="opacity-40">→</span>
                                                            <span className="font-bold" style={{ color: accentHsl }}>{c.after!.startTime} {c.after!.activity}</span>
                                                        </>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

            </div>
            {selection && schedule && !schedule.voyage && onEdit && <ScheduleItemDialog
                {...selection} schedule={schedule} rooms={homeRooms} onEdit={onEdit} onDelete={onDelete} onClose={() => setSelection(null)}
            />}

            {/* Decorative elements */}
            <div className="absolute top-3 left-3 opacity-10 pointer-events-none">
                <svg width="20" height="20" viewBox="0 0 20 20" fill={contentColor}>
                    <path d="M10 0l2.5 7.5H20l-6 4.5 2.5 7.5L10 15l-6.5 4.5L6 12 0 7.5h7.5z"/>
                </svg>
            </div>
            <div className="absolute bottom-2 left-5 opacity-5 pointer-events-none text-[11px] font-mono tracking-widest">
                DESIGN: NOI
            </div>
            {confirmDialog}
        </div>
    );
};

const ScheduleCard: React.FC<ScheduleCardProps> = props => {
    const {theme,openApp} = useOS();
    const schedule = props.schedule;
    const openVoyage = () => {
        if (!schedule?.voyage) return;
        appShortcutLaunch.request({appId:AppID.Voyage, characterId:schedule.charId, resourceId:schedule.voyage.letterId});
        openApp(AppID.Voyage);
        trackEvent('从日程打开行程册');
    };
    return <><ScheduleCustomCssStyle/><ScheduleCardView {...props} theme={theme} openVoyage={openVoyage}/></>;
};
export default ScheduleCard;
