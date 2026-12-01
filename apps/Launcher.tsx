import React, { useMemo, useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react';
import { isPaperWallpaper, useOS } from '../context/OSContext';
import { INSTALLED_APPS, DOCK_APPS } from '../constants';
import { isDevDebugAvailable, subscribeDevDebugAvailability } from '../utils/devDebug';
import AppIcon from '../components/os/AppIcon';
import TokenImg from '../components/os/TokenImg';
import { useBlobRefUrl } from '../utils/blobRef';
import { DB } from '../utils/db';
import { isChatPreviewMessage, chatPreviewText } from '../utils/chatMessageVisibility';
import { CharacterProfile, Anniversary, AppID, DailySchedule, Task } from '../types';
import { runDailyCheck } from '../utils/taskSettlement';
import { runWalletDailySettlement } from '../utils/walletSettlement';
import { syncTaskReminders } from '../utils/taskReminderScheduler';
import { ScheduleHomeWidget, ScheduleFullscreenViewer } from '../components/schedule/ScheduleHomeWidget';
import { resolveScheduleCardPalette } from '../utils/scheduleAppearance';
import NowPlayingSquareWidget from '../components/os/NowPlayingSquareWidget';
import MobileGameHome from '../components/os/MobileGameHome';
import TamagotchiHome from '../components/os/TamagotchiHome';
import { getDailyScheduleForChar } from '../utils/dailySchedule';
import { useLocalDateKey } from '../hooks/useLocalDateKey';
import { resolveCharTimeZone } from '../utils/timezone';
import TimeContractCalendar from '../components/schedule/TimeContractCalendar';
import { resolveTimeContractTheme } from '../utils/timeContract';
import { trackEvent } from '../utils/analytics';
import { launcherOrderForSave } from '../utils/packageHiddenEntries';
import { resolveReducedGlassCardStyle, useReducedBlur } from '../utils/blurPolicy';

const CompanionHome = React.lazy(() => import('../components/os/CompanionHome'));
const HomelyHome = React.lazy(() => import('../components/os/HomelyHome'));

// --- Isolated Components to prevent full re-renders ---

// 1. Clock Component (Consumes virtualTime)
const DesktopClock = React.memo(() => {
    const { virtualTime, theme } = useOS();
    const contentColor = theme.contentColor || '#ffffff';
    const clockStyle = theme.desktopClockStyle || (theme.desktopVariant === 'nostalgia' ? 'bold' : 'serif');
    const serifClock = clockStyle === 'serif';
    const paper = theme.skin !== 'animalcrossing' && theme.skin !== 'mobilegame' && theme.skin !== 'tamagotchi' && isPaperWallpaper(theme.wallpaper);

    const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const now = new Date();
    const dayName = days[now.getDay()];
    const monthName = months[now.getMonth()];
    const dateNum = now.getDate().toString().padStart(2, '0');
    const yearNum = now.getFullYear();

    // 简单问候（基于虚拟时间）
    const greeting = virtualTime.hours < 5 ? 'Good Night'
        : virtualTime.hours < 12 ? 'Good Morning'
        : virtualTime.hours < 18 ? 'Good Afternoon'
        : 'Good Evening';

    const hh = virtualTime.hours.toString().padStart(2, '0');
    const mm = virtualTime.minutes.toString().padStart(2, '0');

    // 动森彩蛋：NookPhone 主屏时钟 —— 问候 + 大号时间(主角) + 星期·日期
    if (theme.skin === 'animalcrossing') {
        const weekdayTitle = dayName.charAt(0) + dayName.slice(1).toLowerCase();
        const monthTitle = monthName.charAt(0) + monthName.slice(1).toLowerCase();
        return (
            <div className="mt-7 mb-5 text-center animate-fade-in select-none">
                <div className="text-[13px] font-extrabold tracking-wide" style={{ color: '#8a7a5c' }}>
                    🍃 {greeting}, Resident
                </div>
                <div className="text-[3.5rem] font-extrabold leading-none mt-1.5 tracking-[2px]" style={{ color: '#8b7355' }}>
                    {hh}<span className="animate-pulse" style={{ color: '#cfcab2' }}>:</span>{mm}
                </div>
                <div className="text-[15px] font-bold mt-1.5" style={{ color: '#725C4E' }}>
                    {weekdayTitle} · {monthTitle} {Number(dateNum)}
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col mb-5 mt-5 relative animate-fade-in" style={{ color: contentColor }}>
            {/* 顶部装饰 — 状态胶囊 + 细线 */}
            <div className="flex items-center gap-2 mb-3 opacity-90">
                <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full"
                    style={{
                        background: paper ? 'rgba(224,221,215,0.30)' : 'rgba(255,255,255,0.28)',
                        border: paper ? '1px solid rgba(91,72,51,0.07)' : '1px solid rgba(255,255,255,0.18)',
                    }}>
                    <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: paper ? '#788369' : '#4ade80', boxShadow: paper ? 'none' : '0 0 6px #4ade80' }} />
                    <span className="text-[9px] font-bold tracking-[0.2em] uppercase">System Online</span>
                </div>
                <div className="h-[1px] flex-1 bg-gradient-to-r from-current to-transparent opacity-30" />
                <span className="text-[9px] tracking-[0.2em] uppercase opacity-60">{yearNum}</span>
            </div>

            {/* 问候 */}
            <div className="text-[11px] tracking-[0.25em] uppercase opacity-55 font-semibold mb-1">
                {greeting}
            </div>

            {/* 主时钟 */}
            <div className="flex items-end gap-4">
                <div className="relative">
                    <div className={`${paper ? 'text-[clamp(4.5rem,15vw,5.65rem)] font-semibold tracking-[-0.055em] drop-shadow-[0_2px_0_rgba(255,255,255,0.34)]' : 'text-[clamp(5rem,16vw,6.2rem)] font-black tracking-tighter drop-shadow-2xl'} leading-[0.84]`}
                        style={{ fontFamily: paper ? `'Iowan Old Style', 'Baskerville', 'Times New Roman', serif` : `'Space Grotesk', 'SF Pro Display', sans-serif`, fontFeatureSettings: '"tnum"' }}>
                        <span>{virtualTime.hours.toString().padStart(2, '0')}</span>
                        <span className="opacity-35 font-thin mx-0.5 animate-pulse">:</span>
                        <span>{virtualTime.minutes.toString().padStart(2, '0')}</span>
                    </div>
                    {/* 细光斑 */}
                    {!paper && <div className="absolute -top-2 -right-3 w-8 h-8 rounded-full pointer-events-none"
                        style={{ background: 'radial-gradient(circle, rgba(255,255,255,0.4), transparent 70%)' }} />}
                </div>

                <div className="flex flex-col justify-end pb-2.5 gap-0.5">
                    <div className="text-[10px] font-bold tracking-[0.22em] opacity-85">{dayName}</div>
                    <div className="flex items-baseline gap-1">
                        <div className="text-2xl font-black leading-none" style={{ fontFamily: `'Space Grotesk', sans-serif` }}>{dateNum}</div>
                        <div className="text-[10px] font-bold tracking-[0.2em] opacity-70">{monthName}</div>
                    </div>
                </div>
            </div>
        </div>
    );
});

// 2. Character Widget (Consumes Character Data & Messages)
const CharacterWidget = React.memo(({ 
    char, 
    unreadCount, 
    lastMessage, 
    onClick, 
    contentColor,
    paper = false,
}: { 
    char: CharacterProfile | null, 
    unreadCount: number, 
    lastMessage: string, 
    onClick: () => void,
    contentColor: string,
    paper?: boolean,
}) => {
    const { theme } = useOS();
    const reducedBlur = useReducedBlur();
    const acnh = theme.skin === 'animalcrossing'; // 动森彩蛋：会"说话"的村民卡
    // 卡片底的虚化头像画在 CSS background-image 上，吃不到 TokenImg 的解析，这里自己解析一次。
    const avatarUrl = useBlobRefUrl(char?.avatar);

    // 动森：村民头像 + AC 对话气泡（显示最近消息，点开聊天）
    if (acnh) {
        return (
            <div className="mb-4 animate-fade-in" onClick={onClick}>
                <div className="flex items-end gap-2.5 cursor-pointer active:scale-[0.98] transition-transform">
                    {/* 村民头像（圆角方块 + 白边） */}
                    <div className="relative w-[60px] h-[60px] shrink-0 rounded-[26%] overflow-hidden bg-[#e8e2d6]"
                        style={{ border: '3px solid #ffffff', boxShadow: '0 4px 10px -2px rgba(61,52,40,0.28)' }}>
                        {char?.avatar
                            ? <TokenImg value={char.avatar} className="w-full h-full object-cover" alt="char" loading="lazy" />
                            : <div className="w-full h-full flex items-center justify-center text-2xl">🍃</div>}
                        {unreadCount > 0 && (
                            <div className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-[#fc736d] rounded-full flex items-center justify-center text-[10px] font-bold text-white"
                                style={{ border: '2px solid #fff' }}>
                                {unreadCount > 9 ? '9+' : unreadCount}
                            </div>
                        )}
                    </div>
                    {/* AC 对话气泡 */}
                    <div className="relative flex-1 min-w-0 mb-1">
                        <div className="absolute -left-1.5 bottom-3 w-3 h-3 rotate-45"
                            style={{ background: '#FFFBF2', borderLeft: '2px solid #ece0c8', borderBottom: '2px solid #ece0c8' }} />
                        <div className="relative rounded-2xl px-3.5 py-2.5"
                            style={{ background: '#FFFBF2', border: '2px solid #ece0c8', boxShadow: '0 4px 12px -5px rgba(120,90,40,0.25)' }}>
                            <div className="flex items-center gap-1.5 mb-0.5">
                                <span className="text-[13px] font-extrabold truncate" style={{ color: '#725d42' }}>{char?.name || 'Resident'}</span>
                                <span className="text-[11px] leading-none">{unreadCount > 0 ? '💬' : '🍃'}</span>
                            </div>
                            <div className="text-[11px] leading-snug line-clamp-2" style={{ color: '#9f8b68' }}>{lastMessage}</div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="mb-3 group animate-fade-in">
             <div
                className="relative h-24 w-full overflow-hidden rounded-3xl cursor-pointer transition-transform duration-300 active:scale-[0.98]"
                onClick={onClick}
                style={paper ? {
                    background: 'rgba(224,221,215,0.40)',
                    border: '1px solid rgba(91,72,51,0.07)',
                    boxShadow: '0 5px 16px rgba(91,72,51,0.055)',
                } : acnh ? {
                    background: 'rgb(247,243,223)',
                    border: '2px solid #e8e2d6',
                    boxShadow: '0 8px 24px 0 rgba(61,52,40,0.14)',
                } : reducedBlur ? resolveReducedGlassCardStyle(contentColor) : {
                    background: 'rgba(255,255,255,0.08)',
                    backdropFilter: 'blur(24px) saturate(1.4)',
                    WebkitBackdropFilter: 'blur(24px) saturate(1.4)',
                    border: '1px solid rgba(255,255,255,0.12)',
                    boxShadow: '0 8px 32px rgba(0,0,0,0.15), inset 0 1px 0 rgba(255,255,255,0.08)',
                }}
             >
                 {/* 背景虚化角色头像（动森与无实时模糊模式下省略） */}
                 {!acnh && !paper && !reducedBlur && avatarUrl && (
                     <div className="absolute inset-0 opacity-25 pointer-events-none"
                         style={{
                             backgroundImage: `url(${avatarUrl})`,
                             backgroundSize: 'cover',
                             backgroundPosition: 'center',
                             filter: 'blur(30px) saturate(1.6)',
                             transform: 'scale(1.3)',
                         }} />
                 )}

                 <div className="relative flex items-center p-3 gap-3 h-full">
                     {/* 头像 */}
                     <div className={`w-[68px] h-[68px] shrink-0 rounded-2xl overflow-hidden relative ${paper ? 'bg-[#ded2c1]' : 'bg-slate-800'}`}
                         style={{
                             border: paper ? '1px solid rgba(91,72,51,0.14)' : acnh ? '2px solid #e8e2d6' : '1.5px solid rgba(255,255,255,0.25)',
                             boxShadow: paper ? '0 5px 14px rgba(91,72,51,0.13)' : acnh ? '0 4px 12px -4px rgba(61,52,40,0.25)' : '0 4px 14px rgba(0,0,0,0.25)',
                         }}>
                         {char ? (
                             <TokenImg value={char.avatar} className="w-full h-full object-cover" alt="char" loading="lazy" />
                         ) : <div className="w-full h-full bg-white/10 animate-pulse" />}
                         {unreadCount > 0 ? (
                            <div className="absolute bottom-0.5 right-0.5 min-w-[16px] h-[16px] px-1 bg-red-500 rounded-full border border-white/30 shadow-sm flex items-center justify-center text-[9px] font-bold text-white">
                                {unreadCount > 9 ? '9+' : unreadCount}
                            </div>
                         ) : (
                            <div className="absolute bottom-1 right-1 w-2.5 h-2.5 rounded-full border-2 border-white/60" style={{ background: paper ? '#788369' : '#4ade80', boxShadow: paper ? 'none' : '0 0 6px #4ade80' }}></div>
                         )}
                     </div>

                     {/* 文本 */}
                     <div className="flex-1 min-w-0 flex flex-col justify-center gap-1" style={{ color: contentColor }}>
                         <div className="flex items-center gap-1.5">
                             <h3 className={`text-[15px] font-bold tracking-wide truncate ${paper ? '' : 'drop-shadow-md'}`}>
                                 {char?.name || 'NO SIGNAL'}
                             </h3>
                             {unreadCount > 0 ? (
                                 <div className="px-1.5 py-px rounded-full text-[8px] font-bold uppercase tracking-[0.15em]"
                                     style={{ background: 'rgba(239,68,68,0.9)', color: 'white' }}>NEW</div>
                             ) : (
                                 <div className="px-1.5 py-px rounded-full text-[8px] font-bold uppercase tracking-[0.15em]"
                                     style={paper ? { background: 'rgba(120,131,105,0.16)', color: '#68725b' } : acnh ? { background: '#7cba4c', color: 'white' } : { background: 'rgba(255,255,255,0.18)' }}>Online</div>
                             )}
                         </div>
                         <div className="text-xs font-medium leading-relaxed opacity-85 flex items-start gap-1.5">
                            <span
                                aria-hidden="true"
                                className="shrink-0 mt-[0.42em] opacity-45"
                                style={{ width: 0, height: 0, borderTop: '3px solid transparent', borderBottom: '3px solid transparent', borderLeft: '4px solid currentColor' }}
                            />
                            <span className="line-clamp-2">{lastMessage}</span>
                         </div>
                     </div>
                 </div>
             </div>
        </div>
    );
});

// 3. Grid Page Component
const AppGridPage = React.memo(({
    apps,
    openApp,
    acnh = false,
    editing = false,
}: {
    apps: typeof INSTALLED_APPS,
    openApp: (id: AppID) => void,
    acnh?: boolean,
    editing?: boolean,
}) => {
    return (
        <div className={`grid place-items-center animate-fade-in relative ${acnh ? 'grid-cols-4 gap-y-6 gap-x-2' : 'grid-cols-4 gap-y-6 gap-x-2'}`}>
             {apps.map(app => (
                 <div
                    key={app.id}
                    data-launcher-item={app.id}
                    data-launcher-kind="app"
                    className={`relative transition-transform duration-200 active:scale-95 ${editing ? 'launcher-edit-item' : ''}`}
                 >
                     <AppIcon
                        app={app}
                        onClick={() => { if (!editing) openApp(app.id); }}
                        size="md"
                     />
                 </div>
             ))}
        </div>
    );
});

// 3b. Small 2x2 app grid for pinwheel cells
const AppQuadGrid = React.memo(({ apps, openApp, editing = false }: { apps: typeof INSTALLED_APPS, openApp: (id: AppID) => void, editing?: boolean }) => {
    return (
        <div className="w-full h-full grid grid-cols-2 grid-rows-2 place-items-center gap-x-2 gap-y-3">
            {apps.map(app => (
                <div key={app.id} data-launcher-item={app.id} data-launcher-kind="app" className={`relative transition-transform duration-200 active:scale-95 ${editing ? 'launcher-edit-item' : ''}`}>
                    <AppIcon app={app} onClick={() => { if (!editing) openApp(app.id); }} />
                </div>
            ))}
        </div>
    );
});

// 3c. Square image slot for pinwheel (bottom-right)
const DesktopSquareImage = React.memo(({ image, contentColor, onClick, acnh = false }: {
    image?: string,
    contentColor: string,
    onClick: () => void,
    acnh?: boolean,
}) => {
    const { theme } = useOS();
    const paper = theme.skin !== 'animalcrossing' && theme.skin !== 'mobilegame' && theme.skin !== 'tamagotchi' && isPaperWallpaper(theme.wallpaper);
    return (
        <div
            onClick={onClick}
            className="relative w-full h-full rounded-[1.75rem] overflow-hidden cursor-pointer animate-fade-in transition-transform active:scale-[0.98]"
            style={paper ? {
                background: image ? 'rgba(224,221,215,0.26)' : 'rgba(224,221,215,0.38)',
                border: '1px solid rgba(91,72,51,0.07)',
                boxShadow: '0 5px 16px rgba(91,72,51,0.055)',
                color: contentColor,
            } : acnh ? {
                background: image ? 'rgb(247,243,223)' : 'rgb(247,243,223)',
                border: '2px solid #e8e2d6',
                boxShadow: '0 6px 18px rgba(61,52,40,0.12)',
                color: contentColor,
            } : {
                background: image ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.28)',
                border: '1px solid rgba(255,255,255,0.18)',
                boxShadow: '0 8px 30px rgba(0,0,0,0.22), inset 0 1px 0 rgba(255,255,255,0.07)',
                color: contentColor,
            }}
        >
            {image ? (
                <TokenImg value={image} alt="" className="w-full h-full object-cover" loading="lazy" />
            ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center">
                    <div className="w-9 h-9 rounded-full flex items-center justify-center"
                        style={{ background: paper ? 'rgba(120,131,105,0.10)' : 'rgba(255,255,255,0.1)', border: paper ? '1px solid rgba(91,72,51,0.12)' : '1px solid rgba(255,255,255,0.16)' }}>
                        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.6} stroke="currentColor" className="w-4 h-4 opacity-70">
                            <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Zm10.5-11.25h.008v.008h-.008V8.25Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
                        </svg>
                    </div>
                    <div className="text-[8.5px] uppercase font-bold tracking-[0.22em] opacity-55">Add Image</div>
                    <div className="text-[8.5px] opacity-40 leading-tight">从 外观 · 启动器组件<br/>设置一张方图</div>
                </div>
            )}
        </div>
    );
});

const CALENDAR_WEEKDAYS = [
    { key: 'sun', label: 'S' },
    { key: 'mon', label: 'M' },
    { key: 'tue', label: 'T' },
    { key: 'wed', label: 'W' },
    { key: 'thu', label: 'T' },
    { key: 'fri', label: 'F' },
    { key: 'sat', label: 'S' },
] as const;

// 4. Widget Page Component (Calendar + Events)
const WidgetsPage = React.memo(({ active, contentColor: inheritedContentColor, openApp, anniversaries, characters, acnh: acnhSkin = false, paper: paperSkin = false }: any) => {
    // 沿用日程卡片美化：选了非原版配色时，日历和 Upcoming Events 跟着换色，
    // 并覆盖动森/纸质皮肤（与 ScheduleHomeWidget 的 effectiveAcnh/effectivePaper 规则一致）。
    const { theme } = useOS();
    const schedulePalette = resolveScheduleCardPalette(theme.scheduleCardAppearance, theme.hue ?? 260, inheritedContentColor);
    const sk = schedulePalette.isOriginal ? null : schedulePalette;
    const acnh = acnhSkin && !sk;
    const paper = paperSkin && !sk;
    const contentColor = sk ? sk.text : inheritedContentColor;
    const skCard = sk ? { background: sk.background, border: `1px solid ${sk.line}`, boxShadow: '0 10px 28px rgba(0,0,0,0.18)' } : undefined;
    const skSoft = sk ? { background: sk.accentSoft, color: sk.accent } : undefined;
    // 动森：奶油卡片样式（替代暗色玻璃）
    const acCard = acnh ? { background: 'rgb(247,243,223)', border: '2px solid #e8e2d6', boxShadow: '0 6px 18px rgba(61,52,40,0.12)' } : undefined;
    const acDot = acnh ? '#6fba2c' : undefined;
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const monthName = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][currentMonth];
    
    const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
    const getFirstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();
    
    const totalDays = getDaysInMonth(currentYear, currentMonth);
    const startOffset = getFirstDayOfMonth(currentYear, currentMonth);
    
    const calendarDays = Array.from({ length: totalDays }, (_, i) => i + 1);
    const paddingDays = Array.from({ length: startOffset }, () => null);

    // --- 求职面试/笔试环节 → 日历事件源（琥珀点）；只取未过期，零侵入纪念日数据 ---
    const [jobEvents, setJobEvents] = useState<{ id: string; date: string; title: string; ts: number }[]>([]);
    useEffect(() => {
        if (!active) return;
        let alive = true;
        const toDateStr = (ts: number) => {
            const d = new Date(ts);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        };
        const load = async () => {
            try {
                const positions = await DB.getJobPositions();
                const floor = Date.now() - 3600 * 1000;
                const evs: { id: string; date: string; title: string; ts: number }[] = [];
                positions.forEach(p => {
                    (p.rounds || []).forEach(r => {
                        if (r.at && r.at > floor && (r.status === 'scheduled' || r.status === 'pending')) {
                            evs.push({ id: `${p.id}_${r.id}`, ts: r.at, date: toDateStr(r.at), title: `${r.kind === 'written' ? '笔试' : '面试'}·${p.code} ${p.title}` });
                        }
                    });
                    // interviewAt 兼容读：rounds 里已有同时刻环节则不重复
                    if (p.interviewAt && p.interviewAt > floor && !(p.rounds || []).some(r => r.at === p.interviewAt)) {
                        evs.push({ id: `${p.id}_iv`, ts: p.interviewAt, date: toDateStr(p.interviewAt), title: `面试·${p.code} ${p.title}` });
                    }
                });
                evs.sort((a, b) => a.ts - b.ts);
                if (alive) setJobEvents(evs);
            } catch { /* 表未建等场景静默 */ }
        };
        let timer: ReturnType<typeof setInterval>;
        const refresh = () => { if (!document.hidden) void load(); };
        const syncVisibility = () => {
            clearInterval(timer);
            if (document.hidden) return;
            refresh();
            timer = setInterval(refresh, 60_000);
        };
        syncVisibility();
        document.addEventListener('visibilitychange', syncVisibility);
        window.addEventListener('sully-job-updated', refresh);
        return () => {
            alive = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', syncVisibility);
            window.removeEventListener('sully-job-updated', refresh);
        };
    }, [active]);

    // --- Upcoming events: only today + future, soonest first (non-mutating), paginated ---
    const todayStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const upcomingEvents = useMemo(
        () => [
            ...[...(anniversaries as any[])].filter((a: any) => a.date >= todayStr).map((a: any) => ({ ...a, _kind: 'anni' })),
            ...jobEvents.filter(e => e.date >= todayStr).map(e => ({ ...e, _kind: 'job' })),
        ].sort((a: any, b: any) => a.date.localeCompare(b.date)),
        [anniversaries, jobEvents, todayStr]
    );
    const EVENTS_PER_PAGE = 4;
    const eventPageCount = Math.max(1, Math.ceil(upcomingEvents.length / EVENTS_PER_PAGE));
    const [eventPage, setEventPage] = useState(0);
    // Clamp the page if the list shrinks (e.g. an event passes / is removed)
    useEffect(() => {
        if (eventPage > eventPageCount - 1) setEventPage(eventPageCount - 1);
    }, [eventPageCount, eventPage]);
    const pagedEvents = upcomingEvents.slice(eventPage * EVENTS_PER_PAGE, eventPage * EVENTS_PER_PAGE + EVENTS_PER_PAGE);

    return (
        <div className="launcher-page w-full flex-shrink-0 snap-center snap-always flex flex-col px-6 pt-24 pb-8 space-y-6 h-full overflow-y-auto no-scrollbar">
              <div className={`rounded-3xl p-6 ${acnh ? 'shadow-sm' : paper || sk ? '' : 'bg-white/25 border border-white/25 shadow-xl'}`} style={sk ? skCard : paper ? { background: 'rgba(224,221,215,0.36)', border: '1px solid rgba(91,72,51,0.07)', boxShadow: '0 5px 16px rgba(91,72,51,0.05)' } : acCard}>
                  <div className="flex justify-between items-center mb-4" style={{ color: contentColor }}>
                      <h3 className="text-xl font-bold tracking-widest">{monthName} {currentYear}</h3>
                      <div onClick={() => openApp('schedule')} className={`p-2 rounded-full cursor-pointer transition-colors ${acnh ? 'bg-[#82D5BB]/30 hover:bg-[#82D5BB]/50' : paper ? 'bg-[#788369]/10 hover:bg-[#788369]/20' : sk ? '' : 'bg-white/20 hover:bg-white/40'}`} style={skSoft}>
                          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                      </div>
                  </div>
                  
                  <div className="grid grid-cols-7 gap-y-3 gap-x-1 text-center mb-2">
                      {CALENDAR_WEEKDAYS.map(day => <div key={day.key} className="text-[10px] font-bold opacity-40" style={{ color: contentColor }}>{day.label}</div>)}
                  </div>
                  
                  <div className="grid grid-cols-7 gap-y-2 gap-x-1 text-center">
                      {paddingDays.map((_, i) => <div key={`pad-${i}`} />)}
                      {calendarDays.map(day => {
                          const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                          const isToday = day === now.getDate();
                          const hasEvent = anniversaries.some((a: any) => a.date === dateStr);
                          const hasJobEvent = jobEvents.some(e => e.date === dateStr);
                          
                          return (
                              <div key={day} className="flex flex-col items-center justify-center h-8 relative">
                                  <div
                                    className={`w-8 h-8 flex items-center justify-center rounded-full text-sm font-medium ${isToday ? (acnh || sk ? 'text-white font-bold' : paper ? 'text-white font-bold' : 'bg-white text-black font-bold shadow-lg') : 'opacity-80'}`}
                                    style={isToday ? (sk ? { background: sk.accent, color: sk.base } : acnh ? { background: '#19c8b9' } : paper ? { background: '#788369', boxShadow: '0 4px 10px rgba(91,72,51,0.14)' } : {}) : { color: contentColor }}
                                  >
                                      {day}
                                  </div>
                                  {(hasEvent || hasJobEvent) && (
                                      <div className="absolute bottom-0 flex gap-0.5">
                                          {hasEvent && <div className="w-1.5 h-1.5 rounded-full shadow-sm border border-black/10" style={{ background: sk?.accent || acDot || (paper ? '#a66f52' : '#c084fc') }}></div>}
                                          {hasJobEvent && <div className="w-1.5 h-1.5 rounded-full shadow-sm border border-black/10" style={{ background: '#f59e0b' }}></div>}
                                      </div>
                                  )}
                              </div>
                          );
                      })}
                  </div>
              </div>

              <div className={`rounded-3xl p-5 flex flex-col flex-1 min-h-[200px] ${acnh ? 'shadow-sm' : paper || sk ? '' : 'bg-white/25 border border-white/25 shadow-xl'}`} style={sk ? skCard : paper ? { background: 'rgba(224,221,215,0.36)', border: '1px solid rgba(91,72,51,0.07)', boxShadow: '0 5px 16px rgba(91,72,51,0.05)' } : acCard}>
                  <div className="flex items-center justify-between mb-4">
                      <h3 className="text-xs font-bold opacity-60 uppercase tracking-widest flex items-center gap-2" style={{ color: contentColor }}>
                          <span className="w-2 h-2 rounded-full" style={{ background: sk?.accent || acDot || (paper ? '#a66f52' : '#c084fc') }}></span> Upcoming Events
                      </h3>
                      {eventPageCount > 1 && (
                          <div className="flex items-center gap-2 shrink-0" style={{ color: contentColor }}>
                              <button
                                  onClick={(e) => { e.stopPropagation(); setEventPage(p => Math.max(0, p - 1)); }}
                                  disabled={eventPage === 0}
                                  className={`w-6 h-6 rounded-full flex items-center justify-center disabled:opacity-25 transition-colors active:scale-90 ${paper ? 'bg-[#788369]/10 hover:bg-[#788369]/20' : sk ? '' : 'bg-white/15 hover:bg-white/30'}`}
                                  style={skSoft}
                                  aria-label="Previous events"
                              >
                                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" /></svg>
                              </button>
                              <span className="text-[10px] font-mono opacity-60 tabular-nums">{eventPage + 1}/{eventPageCount}</span>
                              <button
                                  onClick={(e) => { e.stopPropagation(); setEventPage(p => Math.min(eventPageCount - 1, p + 1)); }}
                                  disabled={eventPage >= eventPageCount - 1}
                                  className={`w-6 h-6 rounded-full flex items-center justify-center disabled:opacity-25 transition-colors active:scale-90 ${paper ? 'bg-[#788369]/10 hover:bg-[#788369]/20' : sk ? '' : 'bg-white/15 hover:bg-white/30'}`}
                                  style={skSoft}
                                  aria-label="Next events"
                              >
                                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
                              </button>
                          </div>
                      )}
                  </div>
                  <div className="space-y-3">
                      {upcomingEvents.length > 0 ? pagedEvents.map((ev: any) => ev._kind === 'job' ? (
                          <div key={ev.id} onClick={() => openApp(AppID.JobHunt)} className={`flex items-center gap-3 p-3 rounded-xl cursor-pointer active:scale-[0.98] transition-transform ${acnh ? 'bg-[#f7edd6] border border-[#e8d9b4]' : paper ? 'bg-[#f3ecdf]/70 border border-[#5b4833]/10' : sk ? '' : 'bg-amber-400/10 border border-amber-300/20'}`} style={sk ? { border: `1px solid ${sk.line}` } : undefined}>
                              <div className={`w-10 h-10 shrink-0 rounded-lg flex flex-col items-center justify-center ${acnh ? 'bg-[#e8b04b] text-white border border-[#d69f3c]' : paper ? 'bg-[#a66f52]/12 text-[#8c5d46] border border-[#a66f52]/15' : sk ? '' : 'bg-amber-500/20 text-amber-200 border border-amber-500/30'}`} style={sk ? { background: 'rgba(245,158,11,0.18)', color: '#d97706', border: '1px solid rgba(245,158,11,0.32)' } : undefined}>
                                  <span className="text-[9px] opacity-70">{ev.date.split('-')[1]}</span>
                                  <span className="text-sm font-bold leading-none">{ev.date.split('-')[2]}</span>
                              </div>
                              <div className="flex-1 min-w-0">
                                  <div className="text-sm font-bold truncate" style={{ color: contentColor }}>📋 {ev.title}</div>
                                  <div className="text-[10px] opacity-50 truncate" style={{ color: contentColor }}>{new Date(ev.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · 上岸计划</div>
                              </div>
                          </div>
                      ) : (
                          <div key={ev.id} className={`flex items-center gap-3 p-3 rounded-xl ${acnh ? 'bg-[#efe7d4] border border-[#e0d6c0]' : paper ? 'bg-[#f3ecdf]/70 border border-[#5b4833]/10' : sk ? '' : 'bg-white/5 border border-white/10'}`} style={sk ? { border: `1px solid ${sk.line}` } : undefined}>
                              <div className={`w-10 h-10 shrink-0 rounded-lg flex flex-col items-center justify-center ${acnh ? 'bg-[#82D5BB] text-white border border-[#6cc0a6]' : paper ? 'bg-[#a66f52]/12 text-[#8c5d46] border border-[#a66f52]/15' : sk ? '' : 'bg-purple-500/20 text-purple-200 border border-purple-500/30'}`} style={sk ? { background: sk.accentSoft, color: sk.accent, border: `1px solid ${sk.line}` } : undefined}>
                                  <span className="text-[9px] opacity-70">{ev.date.split('-')[1]}</span>
                                  <span className="text-sm font-bold leading-none">{ev.date.split('-')[2]}</span>
                              </div>
                              <div className="flex-1 min-w-0">
                                  <div className="text-sm font-bold truncate" style={{ color: contentColor }}>{ev.title}</div>
                                  <div className="text-[10px] opacity-50 truncate" style={{ color: contentColor }}>{characters.find((c: any) => c.id === ev.charId)?.name || 'Unknown'}</div>
                              </div>
                          </div>
                      )) : (
                          <div className="text-center opacity-30 text-xs py-8" style={{ color: contentColor }}>No upcoming events</div>
                      )}
                  </div>
              </div>
        </div>
    );
});

// --- Persist scroll page across remounts (e.g. returning from apps) ---
let _lastPageIndex = 0;

// 最近聊天面板的时间戳：今天显示 HH:MM，更早显示 月/日
 const formatChatTime = (ts: number) => {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
        return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
    }
    return `${d.getMonth() + 1}/${d.getDate()}`;
};

// --- Main Launcher ---

const Launcher: React.FC<{ staticPreview?: boolean }> = ({ staticPreview = false }) => {
  const { activeApp, openApp, characters, activeCharacterId, setActiveCharacterId, theme, updateTheme, lastMsgTimestamp, isDataLoaded, unreadMessages, apiConfig, addToast, userProfile } = useOS();
  const localDateKey = useLocalDateKey();

  // Local state for widget data to prevent context trashing
  const [widgetChar, setWidgetChar] = useState<CharacterProfile | null>(staticPreview ? characters[0] || null : null);
  const [lastMessage, setLastMessage] = useState<string>(staticPreview ? '今天也有想和你分享的小事。' : '');
  const [anniversaries, setAnniversaries] = useState<Anniversary[]>([]);
  const [calendarTasks, setCalendarTasks] = useState<Task[]>([]);
  const [scheduleData, setScheduleData] = useState<DailySchedule | null>(null);
  const [scheduleCharId, setScheduleCharId] = useState<string | null>(null);
  const [scheduleViewerOpen, setScheduleViewerOpen] = useState(false);
  // 最近聊天选择面板：点最新消息组件不再直进当前角色，先弹出按最近聊天排序的角色列表
  const [chatPickerOpen, setChatPickerOpen] = useState(false);
  const [recentChats, setRecentChats] = useState<Array<{ char: CharacterProfile; lastText: string; lastTs: number }>>([]);
  const [layoutEditing, setLayoutEditing] = useState(false);
  const layoutPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutPointer = useRef<{
      pointerId: number;
      key: string;
      kind: string;
      x: number;
      y: number;
      active: boolean;
      element: HTMLElement;
      ghost?: HTMLElement;
      grabOffsetX?: number;
      grabOffsetY?: number;
      lastTarget?: string;
      targetElement?: HTMLElement;
  } | null>(null);
  const suppressLayoutClickUntil = useRef(0);
  const layoutPageTurnTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutPageTurnDirection = useRef<-1 | 0 | 1>(0);

  const [activePageIndex, setActivePageIndex] = useState(_lastPageIndex);
  const activePageIndexRef = useRef(_lastPageIndex);
  const pageWidthRef = useRef(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Mouse Drag Logic refs
  const isDragging = useRef(false);
  const startX = useRef(0);
  const scrollLeftRef = useRef(0);
  const dragMoved = useRef(0);

  // 跨日结算闸门：同进程内只跑一次（避免和 ScheduleApp 内的兜底迁移 / 后续刷新重复触发）。
  // runDailyCheck 内部对单个任务是幂等的，但并发跑会重复写存钱罐流水 / 聊天 system 消息。
  const dailyCheckRanRef = useRef(false);

  // Pagination Logic
  // 跟随 DevDebug 可用性：prod 用户在设置页连点 5 下解锁后，CharCreatorDev 立刻出现；
  // 点「关闭」/ 刷新（prod 自动失效）也立刻消失。useMemo deps 没列 devDebugVisible
  // 会让它锁在 mount 时的初值。
  const [devDebugVisible, setDevDebugVisible] = useState(() => !staticPreview && isDevDebugAvailable());
  useEffect(() => subscribeDevDebugAvailability(setDevDebugVisible), []);
  const allAppsList = useMemo(() => {
    return INSTALLED_APPS.filter(app =>
      // 「捏脸·开发」仅在开发模式（右下角开发徽标可见或手动解锁时）显示
      app.id !== AppID.CharCreatorDev || devDebugVisible
    );
  }, [devDebugVisible]);

    const normalizeOrder = useCallback((saved: string[] | undefined, available: string[], exclude: string[] = []) => {
      const valid = new Set(available);
      const excludeSet = new Set(exclude);
      const savedKept = (saved || []).filter((id, index, all) => valid.has(id) && !excludeSet.has(id) && all.indexOf(id) === index);
      const missing = available.filter(id => !(saved || []).includes(id) && !excludeSet.has(id));
      // 钱包/智能家居/上岸计划钦定进第一页**末尾**：首页特批 11 席（原 8 个 + 这三个垫尾），
      // 插到第 8 位之后而非最前——保持神经链接开头、新 App 收尾，原第二页成员不动。
      // 用户手动拖过位置（已在 saved 里）则完全尊重，不再强插。
      const firstPageTailIds = new Set<string>([AppID.Wallet, AppID.SmartHome, AppID.JobHunt]);
      const tail = missing.filter(id => firstPageTailIds.has(id));
      const rest = missing.filter(id => !firstPageTailIds.has(id));
      const base = [...savedKept, ...rest];
      base.splice(Math.min(8, base.length), 0, ...tail);
      return base;
  }, []);

  const allAppIds = useMemo(() => allAppsList.map(app => app.id), [allAppsList]);
  // dock 初始化：用户自定义 + 默认 DOCK_APPS 补齐，最多 4 个
  const [launcherDockOrder, setLauncherDockOrder] = useState<string[]>(() => {
      const saved = theme.launcherDockOrder || [];
      const valid = new Set<string>(allAppIds);
      const kept = saved.filter((id, index, all) => valid.has(id) && all.indexOf(id) === index);
      const defaults = DOCK_APPS.filter(id => valid.has(id) && !kept.includes(id));
      return [...kept, ...defaults].slice(0, 4);
  });
  // grid 初始化：所有 app 减去 dock 成员
  const [launcherAppOrder, setLauncherAppOrder] = useState<string[]>(() => {
      const dockSet = new Set(launcherDockOrder);
      const gridAvailable = allAppIds.filter(id => !dockSet.has(id));
      return normalizeOrder(theme.launcherAppOrder, gridAvailable);
  });
  const [pinwheelOrder, setPinwheelOrder] = useState<Array<'music' | 'appsA' | 'appsB' | 'image'>>(() => {
      const available = ['music', 'appsA', 'appsB', 'image'] as const;
      const saved = theme.launcherPinwheelOrder || [];
      return [...saved.filter((id, index) => available.includes(id) && saved.indexOf(id) === index), ...available.filter(id => !saved.includes(id))];
  });
  const launcherAppOrderRef = useRef(launcherAppOrder);
  const launcherDockOrderRef = useRef(launcherDockOrder);
  const pinwheelOrderRef = useRef(pinwheelOrder);

  // appOrder 同步：theme 或 dockOrder 变化时重算（排除 dock 成员，互斥）
  useEffect(() => {
      setLauncherAppOrder(prev => {
          const next = normalizeOrder(prev.length ? prev : theme.launcherAppOrder, allAppIds, launcherDockOrder);
          launcherAppOrderRef.current = next;
          return next;
      });
  }, [allAppIds, normalizeOrder, theme.launcherAppOrder, launcherDockOrder]);
  useEffect(() => { launcherAppOrderRef.current = launcherAppOrder; }, [launcherAppOrder]);
  useEffect(() => { launcherDockOrderRef.current = launcherDockOrder; }, [launcherDockOrder]);
  useEffect(() => { pinwheelOrderRef.current = pinwheelOrder; }, [pinwheelOrder]);
  useEffect(() => {
      if (layoutEditing) return;
      // dock 同步：保留 theme 中有效的，补默认，最多 4 个
      const saved = theme.launcherDockOrder || [];
      const valid = new Set<string>(allAppIds);
      const kept = saved.filter((id, index, all) => valid.has(id) && all.indexOf(id) === index);
      const defaults = DOCK_APPS.filter(id => valid.has(id) && !kept.includes(id));
      const next = [...kept, ...defaults].slice(0, 4);
      launcherDockOrderRef.current = next;
      setLauncherDockOrder(next);
  }, [layoutEditing, theme.launcherDockOrder, allAppIds]);
  useEffect(() => {
      if (layoutEditing) return;
      const available = ['music', 'appsA', 'appsB', 'image'] as const;
      const saved = theme.launcherPinwheelOrder || [];
      const next = [...saved.filter((id, index) => available.includes(id) && saved.indexOf(id) === index), ...available.filter(id => !saved.includes(id))];
      pinwheelOrderRef.current = next;
      setPinwheelOrder(next);
  }, [layoutEditing, theme.launcherPinwheelOrder]);

  const gridApps = useMemo(() => {
      const byId = new Map(allAppsList.map(app => [app.id, app]));
      return launcherAppOrder.map(id => byId.get(id as AppID)).filter(Boolean) as typeof INSTALLED_APPS;
  }, [allAppsList, launcherAppOrder]);

  const dockAppsConfig = useMemo(() => {
      const byId = new Map(INSTALLED_APPS.map(app => [app.id, app]));
      return launcherDockOrder.map(id => byId.get(id as AppID)).filter(Boolean) as typeof INSTALLED_APPS;
  }, [launcherDockOrder]);

  // Split apps into pages of 8 (4 cols x 2 rows fit comfortably below widget)
  // Pages: 0 = clock+chat+music+grid (original), 1 = pinwheel, 2 = widget images + grid,
  //        3+ = plain grid. Pad to at least 3 slots so the pinwheel/widget pages always exist.
  const APPS_PER_PAGE = 8;
  // 首页特批 11 席：原 8 个 + 钱包 + 智能家居 + 上岸计划垫尾；后续页维持 8 个/页不变。
  const FIRST_PAGE_APPS = 11;
  const appPages = useMemo(() => {
      const pages: typeof INSTALLED_APPS[] = [];
      pages.push(gridApps.slice(0, FIRST_PAGE_APPS));
      for (let i = FIRST_PAGE_APPS; i < gridApps.length; i += APPS_PER_PAGE) {
          pages.push(gridApps.slice(i, i + APPS_PER_PAGE));
      }
      while (pages.length < 3) pages.push([]);
      return pages;
  }, [gridApps]);

  // Page 2 (pinwheel) uses appPages[1]: split into two 2x2 quads
  const page2Apps = appPages[1] || [];
  const page2QuadA = useMemo(() => page2Apps.slice(0, 4), [page2Apps]);
  const page2QuadB = useMemo(() => page2Apps.slice(4, 8), [page2Apps]);

  // 统一页数组：appPages + widgets 页
  type LogicalPage = { type: 'app'; apps: typeof INSTALLED_APPS; idx: number } | { type: 'widgets' };
  const allPages = useMemo<LogicalPage[]>(() => {
      const pages: LogicalPage[] = appPages.map((apps, idx) => ({ type: 'app' as const, apps, idx }));
      pages.push({ type: 'widgets' });
      return pages;
  }, [appPages]);

  // Total pages = App Pages + 1 Widget Page
  const totalPages = allPages.length;

  useEffect(() => { activePageIndexRef.current = activePageIndex; }, [activePageIndex]);

  useEffect(() => {
      let cancelled = false;
      const loadData = async () => {
          if (document.hidden) return;
          // SAFEGUARD: If characters array is empty, reset widget char
          if (!characters || characters.length === 0) {
              setWidgetChar(null);
              setLastMessage('No Character Connected');

              return;
          }

          const targetChar = characters.find(c => c.id === activeCharacterId) || characters[0];
          setWidgetChar(targetChar);

          try {
              const recent = await DB.getRecentMessagesWithCount(targetChar.id, 1, isChatPreviewMessage);
              if (cancelled) return;
              const last = recent.messages[0];
              if (last) {
                  setLastMessage(chatPreviewText(last));
              } else {
                  setLastMessage(targetChar.description || "System Ready.");
              }

          } catch (e) {
              console.error(e);
          }
      };
      
      if (!isDataLoaded || activeApp !== AppID.Launcher) return;
      void loadData();
      document.addEventListener('visibilitychange', loadData);
      return () => {
          cancelled = true;
          document.removeEventListener('visibilitychange', loadData);
      };
  }, [activeApp, activeCharacterId, lastMsgTimestamp, isDataLoaded, characters]);

  // 时光契约跨日结算：数据加载完成后只跑一次（ref 闸门保证不重复）。
  // 老 Task → TaskV2 迁移是幂等的，ScheduleApp 内也有兜底，但 Launcher 先跑一次更稳。
  // runDailyCheck 会调 LLM 生成监督人台词，后台跑不阻塞 UI；有变化才 toast。
  useEffect(() => {
      if (!isDataLoaded || dailyCheckRanRef.current) return;
      dailyCheckRanRef.current = true;
      if (!apiConfig?.apiKey || !userProfile) return;
      // 迁移不阻塞结算（迁移失败也能直接对 v2 数据跑 daily check）
      DB.migrateLegacyTasksToV2().catch(err => console.warn('[Launcher] migrate legacy tasks failed:', err));
      runDailyCheck(characters, userProfile, apiConfig).then(results => {
          if (results.length) {
              const totalCoins = results.reduce((s, r) => s + r.coinDelta, 0);
              const archived = results.filter(r => r.archived).length;
              let msg = `已结算 ${results.length} 份契约`;
              if (totalCoins !== 0) msg += `，流通币 ${totalCoins > 0 ? '+' : ''}${totalCoins}`;
              if (archived > 0) msg += `，归档 ${archived} 份`;
              addToast(msg, totalCoins >= 0 ? 'success' : 'error');
          }
          // 跨日结算跑完后重排本地通知（取消旧的、按今天的任务状态重新排今天的提醒）
          syncTaskReminders().catch(err => console.warn('[Launcher] syncTaskReminders failed:', err));
      }).catch(err => console.warn('[Launcher] daily check failed:', err));
  }, [isDataLoaded, apiConfig, userProfile, characters, addToast]);

  // 钱包固定收支结算：工资进账、房租/月供/贷款扣款（不依赖 LLM，独立于契约结算的闸门）。
  // 补结算窗口/串行队列都在 walletSettlement 里，这儿只负责触发一次。
  const walletSettleRanRef = useRef(false);
  useEffect(() => {
      if (!isDataLoaded || walletSettleRanRef.current) return;
      walletSettleRanRef.current = true;
      runWalletDailySettlement().then(n => {
          if (n > 0) addToast(`角色们的固定收支结算了 ${n} 笔（工资/房租/月供）`, 'info');
      }).catch(err => console.warn('[Launcher] wallet settlement failed:', err));
  }, [isDataLoaded, addToast]);

  // 打开最近聊天面板：每个角色取最后几条消息（含已入宫段）找最后一条可见消息，按时间倒序。
  // 角色数量级很小，逐个查 IndexedDB 索引的成本可忽略；先弹面板再异步填数据，不卡手。
  const openChatPicker = useCallback(() => {
      setChatPickerOpen(true);
      Promise.all((characters || []).map(async (c) => {
          const msgs = await DB.getRecentMessagesByCharId(c.id, 5, true);
          const visible = msgs.filter(m => m.role !== 'system');
          const last = visible[visible.length - 1];
          const clean = last ? (last.content.replace(/\[.*?\]/g, '').trim() || (last.type === 'image' ? '[图片]' : '[消息]')) : '';
          return { char: c, lastText: clean, lastTs: last?.timestamp || 0 };
      })).then(rows => {
          rows.sort((a, b) => b.lastTs - a.lastTs);
          setRecentChats(rows);
      }).catch(err => {
          console.warn('[Launcher] load recent chats failed:', err);
          setRecentChats((characters || []).map(c => ({ char: c, lastText: '', lastTs: 0 })));
      });
  }, [characters]);

  useEffect(() => {
      if (!isDataLoaded || staticPreview) return;
      let cancelled = false;
      const refresh = async () => {
          try {
              await DB.migrateLegacyTasksToV2();
              const [events, tasks] = await Promise.all([DB.getAllAnniversaries(), DB.getAllTaskV2()]);
              if (!cancelled) {
                  setAnniversaries(events);
                  setCalendarTasks(tasks.filter(task => !task.archived).map(task => ({
                      id: task.id, title: task.title, supervisorId: task.supervisorId, deadline: task.deadline,
                      isCompleted: false, createdAt: task.createdAt, tone: 'gentle',
                  })));
              }
          } catch (error) { console.warn('Time contract calendar could not load', error); }
      };
      void refresh();
      window.addEventListener('time-contract-changed', refresh);
      window.addEventListener('focus', refresh);
      return () => { cancelled = true; window.removeEventListener('time-contract-changed', refresh); window.removeEventListener('focus', refresh); };
  }, [isDataLoaded, staticPreview]);

  // Schedule widget data loading (shown below SpecialMoments icon)
  const scheduleChar = useMemo(() => {
      if (!characters || characters.length === 0) return null;
      if (scheduleCharId) return characters.find(c => c.id === scheduleCharId) || characters[0];
      return characters.find(c => c.id === activeCharacterId) || characters[0];
  }, [characters, scheduleCharId, activeCharacterId]);
  const scheduleDateKey = useLocalDateKey(resolveCharTimeZone(scheduleChar));

  useEffect(() => {
      if (!scheduleChar || !isDataLoaded) return;
      getDailyScheduleForChar(scheduleChar).then(s => setScheduleData(s)).catch(() => {});
  }, [scheduleChar, isDataLoaded, scheduleDateKey]);

  // ⑦ 日程被事件修订后（聊天/群聊/通话/见面/家园）桌面小组件即时刷新角标
  useEffect(() => {
      if (!scheduleChar) return;
      const onRevised = (e: Event) => {
          const detail = (e as CustomEvent).detail as { charId?: string } | undefined;
          if (detail?.charId && detail.charId !== scheduleChar.id) return;
          getDailyScheduleForChar(scheduleChar).then(s => setScheduleData(s)).catch(() => {});
      };
      window.addEventListener('schedule-revised', onRevised);
      return () => window.removeEventListener('schedule-revised', onRevised);
  }, [scheduleChar]);

  // Restore scroll position BEFORE paint to avoid visible flash/slide
  useLayoutEffect(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      let frame = 0;
      const alignPage = () => {
          if (!el.clientWidth || pageWidthRef.current === el.clientWidth) return;
          pageWidthRef.current = el.clientWidth;
          el.style.scrollBehavior = 'auto';
          el.scrollLeft = el.clientWidth * activePageIndexRef.current;
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => { el.style.scrollBehavior = 'smooth'; });
      };
      alignPage();
      const observer = new ResizeObserver(alignPage);
      observer.observe(el);
      return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleScroll = () => {
      if (scrollContainerRef.current) {
          const width = scrollContainerRef.current.clientWidth;
          if (!width || width !== pageWidthRef.current) return;
          const scrollLeft = scrollContainerRef.current.scrollLeft;
          const index = Math.round(scrollLeft / width);
          setActivePageIndex(index);
          activePageIndexRef.current = index;
          _lastPageIndex = index;
      }
  };

  // --- Mouse Drag Handlers ---
  const handleMouseDown = (e: React.MouseEvent) => {
      if (!scrollContainerRef.current || layoutEditing || e.button !== 0 || (e.nativeEvent as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities?.firesTouchEvents) return;
      isDragging.current = true;
      dragMoved.current = 0;
      startX.current = e.pageX - scrollContainerRef.current.offsetLeft;
      scrollLeftRef.current = scrollContainerRef.current.scrollLeft;
      
      // Disable snap and smooth scroll for direct control
      scrollContainerRef.current.style.scrollBehavior = 'auto';
      scrollContainerRef.current.style.scrollSnapType = 'none';
      scrollContainerRef.current.style.cursor = 'grabbing';
  };

  const handleMouseMove = (e: React.MouseEvent) => {
      if (layoutEditing || !isDragging.current || !scrollContainerRef.current) return;
      e.preventDefault();
      const x = e.pageX - scrollContainerRef.current.offsetLeft;
      const walk = (x - startX.current);
      scrollContainerRef.current.scrollLeft = scrollLeftRef.current - walk;
      
      dragMoved.current = Math.abs(x - (startX.current + scrollContainerRef.current.offsetLeft)); 
  };

  const handleMouseUp = () => {
      if (!isDragging.current || !scrollContainerRef.current) return;
      isDragging.current = false;
      
      // Restore styles
      scrollContainerRef.current.style.scrollBehavior = 'smooth';
      scrollContainerRef.current.style.scrollSnapType = 'x mandatory';
      scrollContainerRef.current.style.cursor = 'grab';
  };

  const handleMouseLeave = () => {
      if (isDragging.current) handleMouseUp();
  };

  const handleClickCapture = (e: React.MouseEvent) => {
      const clickedAfterDrag = e.detail > 0 && dragMoved.current > 5;
      dragMoved.current = 0;
      if (clickedAfterDrag || Date.now() < suppressLayoutClickUntil.current) {
          e.stopPropagation();
          e.preventDefault();
      }
  };

  const reorderByTarget = useCallback((kind: string, source: string, target: string) => {
      if (source === target) return;
      const reorder = <T extends string>(items: T[]) => {
          const from = items.indexOf(source as T);
          const to = items.indexOf(target as T);
          if (from < 0 || to < 0) return items;
          const next = [...items];
          const [moved] = next.splice(from, 1);
          next.splice(to, 0, moved);
          return next;
      };
      if (kind === 'app') {
          const next = reorder(launcherAppOrderRef.current);
          launcherAppOrderRef.current = next;
          setLauncherAppOrder(next);
      } else if (kind === 'dock') {
          const next = reorder(launcherDockOrderRef.current);
          launcherDockOrderRef.current = next;
          setLauncherDockOrder(next);
      } else if (kind === 'widget') {
          const next = reorder(pinwheelOrderRef.current) as Array<'music' | 'appsA' | 'appsB' | 'image'>;
          pinwheelOrderRef.current = next;
          setPinwheelOrder(next);
      }
  }, []);

  const clearLayoutPressTimer = useCallback(() => {
      if (layoutPressTimer.current) clearTimeout(layoutPressTimer.current);
      layoutPressTimer.current = null;
  }, []);

  const clearLayoutPageTurn = useCallback(() => {
      if (layoutPageTurnTimer.current) clearTimeout(layoutPageTurnTimer.current);
      layoutPageTurnTimer.current = null;
      layoutPageTurnDirection.current = 0;
  }, []);

  const activateLayoutDrag = useCallback((pointer: NonNullable<typeof layoutPointer.current>) => {
      if (pointer.ghost) return;
      const rect = pointer.element.getBoundingClientRect();
      const ghost = pointer.element.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-launcher-item');
      ghost.removeAttribute('data-launcher-kind');
      ghost.classList.remove('launcher-edit-item', 'launcher-drop-target');
      ghost.classList.add('launcher-drag-ghost');
      Object.assign(ghost.style, {
          position: 'fixed',
          left: `${rect.left}px`,
          top: `${rect.top}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
          margin: '0',
          pointerEvents: 'none',
          zIndex: '9999',
          transform: 'scale(1.055)',
          transformOrigin: 'center',
          transition: 'none',
      });
      document.body.appendChild(ghost);
      pointer.ghost = ghost;
      pointer.grabOffsetX = pointer.x - rect.left;
      pointer.grabOffsetY = pointer.y - rect.top;
      pointer.element.classList.add('launcher-dragging');
      pointer.element.style.pointerEvents = 'none';
  }, []);

  const queueLayoutPageTurn = useCallback((direction: -1 | 1) => {
      if (layoutPageTurnDirection.current === direction && layoutPageTurnTimer.current) return;
      clearLayoutPageTurn();
      layoutPageTurnDirection.current = direction;
      const turn = () => {
          const pointer = layoutPointer.current;
          const scroller = scrollContainerRef.current;
          if (!pointer?.active || pointer.kind !== 'app' || !scroller || layoutPageTurnDirection.current !== direction) {
              clearLayoutPageTurn();
              return;
          }
          const maxAppPage = Math.max(0, appPages.length - 1);
          const nextPage = Math.max(0, Math.min(maxAppPage, activePageIndexRef.current + direction));
          if (nextPage === activePageIndexRef.current) {
              clearLayoutPageTurn();
              return;
          }
          pointer.targetElement?.classList.remove('launcher-drop-target');
          pointer.targetElement = undefined;
          pointer.lastTarget = undefined;
          activePageIndexRef.current = nextPage;
          setActivePageIndex(nextPage);
          _lastPageIndex = nextPage;
          scroller.scrollTo({ left: scroller.clientWidth * nextPage, behavior: 'smooth' });
          layoutPageTurnTimer.current = setTimeout(turn, 760);
      };
      layoutPageTurnTimer.current = setTimeout(turn, 560);
  }, [appPages.length, clearLayoutPageTurn]);

  useEffect(() => () => {
      clearLayoutPressTimer();
      clearLayoutPageTurn();
      layoutPointer.current?.ghost?.remove();
  }, [clearLayoutPageTurn, clearLayoutPressTimer]);

  const handleLayoutPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('[data-launcher-control]')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // 上一次翻页拖动可能没有 click，新的按下不能继承它的拦截状态。
      dragMoved.current = 0;
      const launcherRoot = e.currentTarget;
      const item = (e.target as HTMLElement).closest<HTMLElement>('[data-launcher-item]');
      if (!item) return;
      const key = item.dataset.launcherItem;
      const kind = item.dataset.launcherKind;
      if (!key || !kind) return;
      clearLayoutPressTimer();
      layoutPointer.current = { pointerId: e.pointerId, key, kind, x: e.clientX, y: e.clientY, active: layoutEditing, element: item };
      if (layoutEditing) {
          activateLayoutDrag(layoutPointer.current);
          launcherRoot.setPointerCapture(e.pointerId);
          e.preventDefault();
          return;
      }
      layoutPressTimer.current = setTimeout(() => {
          if (!layoutPointer.current || layoutPointer.current.pointerId !== e.pointerId) return;
          layoutPointer.current.active = true;
          activateLayoutDrag(layoutPointer.current);
          launcherRoot.setPointerCapture(e.pointerId);
          handleMouseUp();
          suppressLayoutClickUntil.current = Date.now() + 700;
          setLayoutEditing(true);
          trackEvent('进入桌面整理模式');
      }, 520);
  };

  const handleLayoutPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const pointer = layoutPointer.current;
      if (!pointer || pointer.pointerId !== e.pointerId) return;
      if (!pointer.active) {
          if (Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) > 9) {
              clearLayoutPressTimer();
              layoutPointer.current = null;
          }
          return;
      }
      e.preventDefault();
      if (pointer.ghost) {
          pointer.ghost.style.left = `${e.clientX - (pointer.grabOffsetX || 0)}px`;
          pointer.ghost.style.top = `${e.clientY - (pointer.grabOffsetY || 0)}px`;
      }
      const rootRect = e.currentTarget.getBoundingClientRect();
      if (pointer.kind === 'app' && e.clientX <= rootRect.left + 72) queueLayoutPageTurn(-1);
      else if (pointer.kind === 'app' && e.clientX >= rootRect.right - 72) queueLayoutPageTurn(1);
      else clearLayoutPageTurn();
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-launcher-item]');
      const targetKey = target?.dataset.launcherItem;
      const targetKind = target?.dataset.launcherKind;
      const validTarget = !!targetKey && targetKind === pointer.kind && targetKey !== pointer.key;
      if (!validTarget) {
          pointer.targetElement?.classList.remove('launcher-drop-target');
          pointer.targetElement = undefined;
          pointer.lastTarget = undefined;
          return;
      }
      if (target === pointer.targetElement) return;
      pointer.targetElement?.classList.remove('launcher-drop-target');
      target?.classList.add('launcher-drop-target');
      pointer.targetElement = target;
      pointer.lastTarget = targetKey;
  };

  const finishLayoutPointer = (e?: React.PointerEvent<HTMLDivElement>) => {
      const pointer = layoutPointer.current;
      if (e && pointer && pointer.pointerId !== e.pointerId) return;
      clearLayoutPressTimer();
      clearLayoutPageTurn();
      if (pointer?.active) {
          suppressLayoutClickUntil.current = Date.now() + 500;
          pointer.element.style.pointerEvents = '';
          pointer.element.classList.remove('launcher-dragging');
          pointer.ghost?.remove();
          pointer.targetElement?.classList.remove('launcher-drop-target');
          if (pointer.lastTarget) reorderByTarget(pointer.kind, pointer.key, pointer.lastTarget);
          void updateTheme({
              // iOS 包桌面上看不到的 App 按存储里的原位置保留（docs/ios-package.md「数据往返无损」）
              launcherAppOrder: launcherOrderForSave(launcherAppOrderRef.current, theme.launcherAppOrder),
              launcherDockOrder: launcherDockOrderRef.current,
              launcherPinwheelOrder: pinwheelOrderRef.current,
          });
      }
      layoutPointer.current = null;
      const root = pointer?.element.closest('.launcher-desktop');
      if (pointer && root?.hasPointerCapture(pointer.pointerId)) root.releasePointerCapture(pointer.pointerId);
  };

  useEffect(() => {
      const reset = () => {
          finishLayoutPointer();
          handleMouseUp();
          dragMoved.current = 0;
          setLayoutEditing(false);
      };
      if (activeApp !== AppID.Launcher) reset();
      const onVisibility = () => { if (document.hidden) reset(); };
      window.addEventListener('blur', reset);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
          window.removeEventListener('blur', reset);
          document.removeEventListener('visibilitychange', onVisibility);
      };
  }, [activeApp]);
  const finishLayoutEditing = () => {
      finishLayoutPointer();
      setLayoutEditing(false);
  };

  const contentColor = theme.contentColor || '#ffffff';
  const acnh = theme.skin === 'animalcrossing'; // 动森彩蛋：Dock 换奶油木质底
  const paper = theme.skin !== 'animalcrossing' && theme.skin !== 'mobilegame' && theme.skin !== 'tamagotchi' && isPaperWallpaper(theme.wallpaper);
  // 最近聊天弹出列表沿用日程卡片美化；原版配色时保持原样（含动森奶油版）
  const pickerPalette = resolveScheduleCardPalette(theme.scheduleCardAppearance, theme.hue ?? 260, '#ffffff');
  const pk = pickerPalette.isOriginal ? null : pickerPalette;
  // 已迁移 App 外壳已收回到可见 viewport 底边，dock 仅需自留视觉间距，无需再 + safe-bottom
  // （否则会比 home 条上方多让 34px，dock 看起来悬空）。
  const launcherBottomInset = '1.25rem';
  
  const totalUnread = Object.values(unreadMessages).reduce((a, b) => a + b, 0);
  const widgetUnread = widgetChar && unreadMessages[widgetChar.id] ? unreadMessages[widgetChar.id] : 0;

  // 手游主题：整页换成二次元手游首页布局（独立组件自渲染），不走下面的默认/动森启动器。
  if (theme.skin === 'mobilegame') {
    return <MobileGameHome />;
  }

  // 电子宠物主题：桌面即养成机——角色真实小屋做舞台 + 四颗糖果实体键（独立组件自渲染）。
  if (theme.skin === 'tamagotchi') {
    return <TamagotchiHome />;
  }

  if (theme.skin === 'homely') {
    return <React.Suspense fallback={<div className="h-full w-full bg-[#dce3d5]" role="status">正在回家…</div>}><HomelyHome /></React.Suspense>;
  }

  if (theme.skin === 'companion') {
    return (
      <React.Suspense fallback={<div className="h-full w-full bg-[#100d1c]" />}>
        <CompanionHome />
      </React.Suspense>
    );
  }

  return (
    <div
      className={`launcher-desktop h-full w-full flex flex-col relative z-10 overflow-hidden font-sans select-none ${layoutEditing ? 'launcher-editing' : ''}`}
      onPointerDown={handleLayoutPointerDown}
      onPointerMove={handleLayoutPointerMove}
      onPointerUp={finishLayoutPointer}
      onPointerCancel={(e) => { finishLayoutPointer(e); handleMouseUp(); }}
      onLostPointerCapture={finishLayoutPointer}
      onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('[data-launcher-item]')) e.preventDefault();
      }}
    >
      <style>{`
        .launcher-pages { min-height: 0; }
        .launcher-page {
          padding-top: max(3rem, calc(var(--chrome-top, 24px) + 12px));
          padding-left: max(1.5rem, env(safe-area-inset-left));
          padding-right: max(1.5rem, env(safe-area-inset-right));
        }
        .launcher-pinwheel-content { flex: 1 1 0%; min-height: 0; justify-content: center; }
        .launcher-editing .launcher-page { padding-top: max(5rem, calc(var(--safe-top, 0px) + 4rem)); }
        .launcher-widget-remove {
          position: absolute; top: 0; right: 0; z-index: 30;
          min-width: 44px; min-height: 44px; border-radius: 999px;
          background: #fffdf8; color: #a93232; box-shadow: 0 2px 8px #0003;
          font-size: 12px; touch-action: manipulation;
        }
        @media (orientation: landscape) {
          .launcher-page {
            overflow-y: auto;
            overscroll-behavior-y: contain;
          }
          .launcher-page > * { flex-shrink: 0; width: 100%; max-width: 680px; margin-left: auto; margin-right: auto; }
          .launcher-pinwheel-content { flex: 0 0 auto; min-height: auto; justify-content: flex-start; margin-block: auto; }
          .launcher-page > .launcher-pinwheel-content { max-width: 480px; }
        }
        @media (orientation: landscape) and (min-width: 1000px) {
          .launcher-page > .launcher-pinwheel-content { max-width: 1100px; }
          .launcher-pinwheel-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        }
        .launcher-edit-item {
          touch-action: none;
          cursor: grab;
          transition: transform 180ms cubic-bezier(.2,.75,.25,1), opacity 150ms ease, filter 150ms ease;
          will-change: transform;
        }
        .launcher-dragging {
          cursor: grabbing;
          opacity: .18;
        }
        .launcher-drag-ghost {
          opacity: .96;
          filter: drop-shadow(0 12px 14px rgba(75,65,54,.18));
          cursor: grabbing;
        }
        .launcher-drop-target {
          transform: scale(.93);
          opacity: .52;
          outline: 1.5px dashed rgba(75,65,54,.36);
          outline-offset: 5px;
          border-radius: 1.35rem;
        }
      `}</style>

      {layoutEditing && (
          <div className="absolute top-[calc(var(--safe-top)+0.65rem)] left-4 right-4 z-50 flex items-center justify-between rounded-full px-3 py-2"
              style={{ background: 'rgba(75,65,54,0.88)', color: '#fffdf8', boxShadow: '0 8px 24px rgba(75,65,54,0.20)' }}>
              <span className="text-[10px] font-semibold tracking-wide">按住拖动，松手交换位置</span>
              <button onClick={finishLayoutEditing} className="ml-3 px-3 py-1 rounded-full text-[10px] font-bold bg-white/15 active:scale-95">完成</button>
          </div>
      )}
      
      {/* Visual Elements (Decorative Background - Static, low-cost gradients instead of blur) */}
      {/* 动森模式跳过；底部暖色光斑仅用于纸张壁纸，避免给其他壁纸染色。 */}
      {!acnh && (
      <div className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-20 -right-20 w-80 h-80 rounded-full" style={{ background: paper ? 'radial-gradient(circle, rgba(255,255,255,0.22) 0%, transparent 68%)' : 'radial-gradient(circle, rgba(255,255,255,0.05) 0%, transparent 70%)' }}></div>
          {paper && <div className="absolute -bottom-20 -left-20 w-80 h-80 rounded-full" style={{ background: 'radial-gradient(circle, rgba(123,104,78,0.06) 0%, transparent 68%)' }}></div>}
      </div>
      )}

      {/* Scrollable Content Layer */}
      {/* UPDATE: Added snap-always to children to ensure one-page-at-a-time scrolling on mobile swipe */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onClickCapture={handleClickCapture}
        className="launcher-pages flex-1 min-h-0 flex overflow-x-auto snap-x snap-mandatory no-scrollbar cursor-grab active:cursor-grabbing"
        style={{
            scrollBehavior: 'smooth',
            overscrollBehaviorX: 'contain',
            overscrollBehaviorY: 'none',
            touchAction: layoutEditing ? 'pan-y' : 'pan-x pan-y',
            willChange: 'scroll-position',
            contain: 'layout paint',
            transform: 'translateZ(0)',
            WebkitOverflowScrolling: 'touch',
        }}
      >
          {/* Render Pages */}
          {allPages.map((page, idx) => (
              <div
                key={idx}
                className={`w-full flex-shrink-0 snap-center snap-always h-full ${page.type === 'widgets' ? '' : 'flex flex-col px-6 pt-12 pb-8'}`}
                style={{ contentVisibility: 'auto', contain: 'layout paint', transform: 'translateZ(0)' }}
              >
                  {page.type === 'widgets' ? (
                      <WidgetsPage
                        active={activeApp === AppID.Launcher && activePageIndex === idx}
                        contentColor={contentColor}
                        openApp={openApp}
                        anniversaries={anniversaries}
                        characters={characters}
                        acnh={acnh}
                        paper={paper}
                      />
                  ) : page.idx === 0 ? (
                      // Page 1 (original): Clock + Chat + 4x2 App Grid
                      <>
                        <DesktopClock />
                        <CharacterWidget
                            char={widgetChar}
                            unreadCount={widgetUnread}
                            lastMessage={lastMessage}
                            onClick={openChatPicker}
                            contentColor={contentColor}
                            paper={paper}
                        />
                        <div className="flex-1">
                            <AppGridPage apps={page.apps} openApp={openApp} acnh={acnh} editing={layoutEditing} />
                        </div>
                      </>
                  ) : page.idx === 1 ? (
                      // Page 2: Schedule 4x2 widget on top + Pinwheel (Music / 2x2 icons / 2x2 icons / Image) below
                      <div className="launcher-pinwheel-content w-full flex flex-col gap-5">
                          {scheduleChar && (
                              <ScheduleHomeWidget
                                  schedule={scheduleData}
                                  character={scheduleChar}
                                  contentColor={contentColor}
                                  onOpen={() => { setScheduleViewerOpen(true); trackEvent('打开角色日程面板'); }}
                                  acnh={acnh}
                                  paper={paper}
                              />
                          )}
                          <div className="launcher-pinwheel-grid grid grid-cols-2 gap-x-3 gap-y-5 w-full">
                              {pinwheelOrder.filter(cell => cell === 'music' ? theme.launcherMusicVisible !== false : cell === 'image' ? theme.launcherImageVisible !== false : true).map(cell => (
                                  <div
                                      key={cell}
                                      data-launcher-item={cell}
                                      data-launcher-kind="widget"
                                      className={`relative aspect-square min-w-0 ${layoutEditing ? 'launcher-edit-item' : ''}`}
                                  >
                                      {layoutEditing && (cell === 'music' || cell === 'image') && (
                                          <button type="button" data-launcher-control className="launcher-widget-remove"
                                              aria-label={cell === 'music' ? '删除音乐组件' : '删除图片组件'}
                                              onClick={e => {
                                                  e.stopPropagation();
                                                  updateTheme(cell === 'music' ? { launcherMusicVisible: false } : { launcherImageVisible: false });
                                              }}>删除</button>
                                      )}
                                      {cell === 'music' ? (
                                          <NowPlayingSquareWidget contentColor={contentColor} />
                                      ) : cell === 'appsA' ? (
                                          <AppQuadGrid apps={page2QuadA} openApp={openApp} editing={layoutEditing} />
                                      ) : cell === 'appsB' ? (
                                          <AppQuadGrid apps={page2QuadB} openApp={openApp} editing={layoutEditing} />
                                      ) : (
                                          <DesktopSquareImage
                                              image={theme.launcherWidgets?.['dsq']}
                                              contentColor={contentColor}
                                              onClick={() => { if (!layoutEditing) openApp(AppID.Appearance); }}
                                              acnh={acnh}
                                          />
                                      )}
                                  </div>
                              ))}
                          </div>
                      </div>
                  ) : (
                      // Page 3+: Widget Images (idx===2 only) + Free Decorations + Apps
                      <div className="pt-10 flex-1 flex flex-col relative">
                          {page.idx === 2 && (() => {
                            const raw = theme.launcherWidgets || {};
                            const w = { ...raw };
                            const hasAny = w['tl'] || w['tr'] || w['wide'];
                            const hasTopRow = w['tl'] || w['tr'];
                            return (
                              <>
                                {hasAny && (
                                  <div className="mb-3 space-y-2 relative z-10">
                                    {hasTopRow && (
                                      <div className="flex gap-2">
                                        {['tl', 'tr'].map(key => w[key] ? (
                                          <div key={key} className="flex-1 aspect-square rounded-2xl overflow-hidden shadow-md border border-white/20">
                                            <TokenImg value={w[key]} className="w-full h-full object-cover" alt="" loading="lazy" />
                                          </div>
                                        ) : <div key={key} className="flex-1"></div>)}
                                      </div>
                                    )}
                                    {w['wide'] && (
                                      <div className="w-full h-32 rounded-2xl overflow-hidden shadow-md border border-white/20">
                                        <TokenImg value={w['wide']} className="w-full h-full object-cover" alt="" loading="lazy" />
                                      </div>
                                    )}
                                  </div>
                                )}
                                {/* Free-positioned Desktop Decorations (z-20 to float above widgets z-10) */}
                                {theme.desktopDecorations && theme.desktopDecorations.length > 0 && (
                                  <div className="absolute inset-0 pointer-events-none overflow-hidden z-20">
                                    {theme.desktopDecorations.map(deco => (
                                      <img
                                        key={deco.id}
                                        src={deco.content}
                                        alt=""
                                        loading="lazy"
                                        className="absolute w-16 h-16 object-contain select-none"
                                        style={{
                                          left: `${deco.x}%`,
                                          top: `${deco.y}%`,
                                          transform: `translate(-50%, -50%) scale(${deco.scale}) rotate(${deco.rotation}deg)${deco.flip ? ' scaleX(-1)' : ''}`,
                                          opacity: deco.opacity,
                                          zIndex: deco.zIndex,
                                          filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.15))',
                                        }}
                                      />
                                    ))}
                                  </div>
                                )}
                              </>
                            );
                          })()}

                          <AppGridPage
                                apps={page.apps}
                                openApp={openApp}
                                acnh={acnh}
                                editing={layoutEditing}
                          />
                          <div className="flex-1"></div>
                      </div>
                  )}
              </div>
          ))}

          {/* Final Page: Widgets */}
          <TimeContractCalendar
            contentColor={contentColor}
            openApp={openApp}
            anniversaries={anniversaries}
            tasks={calendarTasks}
            mode={resolveTimeContractTheme(theme.scheduleAppTheme)}
            characters={characters}
            acnh={acnh}
            paper={paper}
          />

      </div>

      {/* Page Indicators */}
      <div
          className="absolute left-0 w-full flex justify-center gap-1 pointer-events-none z-20"
          style={{ bottom: `calc(${launcherBottomInset} + 5.5rem)` }}
          aria-hidden="true"
      >
          {Array.from({ length: totalPages }).map((_, i) => (
              // 每个页码占固定 16px 槽位，只动画内部圆点。旧版直接动画 flex child 的宽度，
              // 快速划过多页时 WebKit 会一边改宽一边重算整行居中，几个过渡态就会挤成方块串。
              <div key={i} className="flex h-1.5 w-4 shrink-0 items-center justify-center">
                  <div
                    className={`h-1.5 rounded-full transform-gpu transition-[width,opacity] duration-300 ${activePageIndex === i ? 'w-4 opacity-100' : 'w-1.5 opacity-40'}`}
                    style={{ backgroundColor: contentColor }}
                  />
              </div>
          ))}
      </div>

      {/* Floating Dock - Updated Margin and Safe Area handling */}
      <div
           className="mt-auto flex justify-center w-full px-4 relative z-30"
           style={{ paddingBottom: launcherBottomInset }}
      >
           <div
             className={`rounded-[1.75rem] px-4 py-3 flex gap-3 sm:gap-6 items-center mx-auto max-w-full justify-between overflow-x-auto no-scrollbar transform-gpu ${acnh || paper ? '' : 'bg-white/30 border border-white/25 shadow-[0_8px_40px_rgba(0,0,0,0.22),inset_0_1px_0_rgba(255,255,255,0.08)]'}`}
             style={acnh ? { background: 'transparent' } : paper ? {
               background: 'rgba(224,221,215,0.42)',
               border: '1px solid rgba(91,72,51,0.07)',
               boxShadow: '0 6px 18px rgba(91,72,51,0.065)',
             } : undefined}
           >
               {dockAppsConfig.map(app => (
                   <div key={app.id} data-launcher-item={app.id} data-launcher-kind="dock" className={`relative ${layoutEditing ? 'launcher-edit-item' : ''}`}>
                        <AppIcon app={app} onClick={() => { if (!layoutEditing) openApp(app.id); }} variant="dock" size="md" />
                        {app.id === 'chat' && totalUnread > 0 && (
                            <div className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 rounded-full text-white text-[9px] flex items-center justify-center border-2 border-white/20 shadow-sm font-bold pointer-events-none animate-pop-in">
                                {totalUnread > 9 ? '9+' : totalUnread}
                            </div>
                        )}
                   </div>
               ))}
           </div>
      </div>

      <ScheduleFullscreenViewer
          open={scheduleViewerOpen}
          onClose={() => setScheduleViewerOpen(false)}
          characters={characters}
          activeCharId={scheduleChar?.id || null}
          onSwitchCharacter={(id) => setScheduleCharId(id)}
          schedule={scheduleData}
          activeCharacter={scheduleChar}
      />

      {/* 最近聊天面板：最新消息组件的二级菜单，挑一个最近聊过的角色直接进 ta 的聊天窗。
          默认皮肤：半屏底部抽屉 + 暗色毛玻璃（视觉语言与 ScheduleFullscreenViewer 同源：
          小字母标签 + 玻璃圆钮 + 玻璃行卡），点抽屉外空白关闭；动森皮肤保留奶油卡底部抽屉。 */}
      {chatPickerOpen && (!acnh || pk) && (
          <div className="absolute inset-0 z-50 flex flex-col justify-end animate-fade-in">
              <div className="absolute inset-0 bg-black/35" onClick={() => setChatPickerOpen(false)} />
              <div
                  className="relative flex flex-col max-h-[68%] rounded-t-[2rem] animate-slide-up overflow-hidden"
                  style={{
                      background: pk ? pk.background : 'rgba(10, 12, 22, 0.82)',
                      backdropFilter: 'blur(22px) saturate(1.2)',
                      WebkitBackdropFilter: 'blur(22px) saturate(1.2)',
                      borderTop: pk ? `1px solid ${pk.line}` : '1px solid rgba(255,255,255,0.14)',
                  }}
              >
                  {/* 抽屉把手 */}
                  <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mt-3 shrink-0" style={pk ? { background: pk.line } : undefined} />
                  {/* Header —— 小字母标签 + 粗黑标题 + 玻璃圆钮 */}
                  <div className="flex items-center justify-between px-5 pt-3 pb-3 shrink-0">
                      <div>
                          <div className="text-[10px] font-bold tracking-[0.25em] uppercase text-white/50" style={pk ? { color: pk.text, opacity: 0.55 } : undefined}>Recent Chats</div>
                          <div className="text-lg font-black tracking-tight" style={{ color: pk ? pk.accent : 'hsl(260, 70%, 72%)' }}>最近聊天</div>
                      </div>
                      <button
                          onClick={() => setChatPickerOpen(false)}
                          className="w-9 h-9 rounded-full flex items-center justify-center transition-transform active:scale-90 text-white"
                          style={pk ? { background: pk.accentSoft, border: `1px solid ${pk.line}`, color: pk.text } : { background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.18)' }}
                          aria-label="Close"
                      >
                          <svg viewBox="0 0 24 24" fill="none" strokeWidth={2.2} stroke="currentColor" className="w-4 h-4">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
                          </svg>
                      </button>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-4 pb-[calc(var(--safe-bottom,0px)+1.25rem)] space-y-1.5">
                  {(recentChats.length ? recentChats : (characters || []).map(c => ({ char: c, lastText: '', lastTs: 0 }))).map(({ char: c, lastText, lastTs }) => (
                      <button
                          key={c.id}
                          onClick={() => { setChatPickerOpen(false); setActiveCharacterId(c.id); openApp(AppID.Chat); }}
                          className="w-full flex items-center gap-3 p-2.5 rounded-2xl active:scale-[0.99] transition-all text-left"
                          style={pk ? { background: pk.accentSoft, border: `1px solid ${pk.line}` } : { background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.09)' }}
                      >
                          <div className="relative w-12 h-12 shrink-0 overflow-hidden rounded-2xl" style={pk ? { background: pk.base, border: `1px solid ${pk.line}` } : { background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)' }}>
                              <TokenImg value={c.avatar} className="w-full h-full object-cover" alt="" loading="lazy" />
                          </div>
                          <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                  <span className="text-sm font-bold truncate text-white/95" style={pk ? { color: pk.text } : undefined}>{c.name}</span>
                                  {c.id === activeCharacterId && (
                                      <span className="px-1.5 py-px rounded-full text-[8px] font-bold shrink-0" style={pk ? { background: pk.accent, color: pk.base } : { background: 'hsla(260, 70%, 65%, 0.28)', color: 'hsl(260, 80%, 82%)' }}>当前</span>
                                  )}
                              </div>
                              <p className="text-[11px] truncate mt-0.5 text-white/45" style={pk ? { color: pk.text, opacity: 0.6 } : undefined}>{lastText || '还没聊过天，去打个招呼？'}</p>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                              <span className="text-[10px] tabular-nums text-white/35" style={pk ? { color: pk.text, opacity: 0.45 } : undefined}>{formatChatTime(lastTs)}</span>
                              {(unreadMessages[c.id] || 0) > 0 && (
                                  <span className="min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[9px] font-bold text-white bg-red-500">
                                      {unreadMessages[c.id] > 99 ? '99+' : unreadMessages[c.id]}
                                  </span>
                              )}
                          </div>
                      </button>
                  ))}
                  <div className="text-[10px] text-center text-white/40 mt-4 tracking-widest" style={pk ? { color: pk.text, opacity: 0.5 } : undefined}>TAP OUTSIDE TO CLOSE · 点空白处关闭</div>
                  </div>
              </div>
          </div>
      )}
      {chatPickerOpen && acnh && !pk && (
          <div className="absolute inset-0 z-50 flex flex-col justify-end animate-fade-in">
              <div className="absolute inset-0 bg-black/35" onClick={() => setChatPickerOpen(false)} />
              <div className="relative rounded-t-[2rem] shadow-2xl max-h-[70%] flex flex-col animate-slide-up"
                  style={{ paddingBottom: 'calc(var(--safe-bottom, 0px) + 0.75rem)', background: 'rgb(247,243,223)', borderTop: '2px solid #e8e2d6' }}>
                  <div className="w-10 h-1 rounded-full mx-auto mt-3 shrink-0 bg-[#e0d6c0]" />
                  <div className="px-6 pt-3 pb-2 flex items-center justify-between shrink-0">
                      <h3 className="text-base font-bold text-[#725d42]">最近聊天 🍃</h3>
                      <span className="text-[9px] font-bold tracking-[0.22em] uppercase text-[#c4b394]">Recent Chats</span>
                  </div>
                  <div className="flex-1 overflow-y-auto no-scrollbar px-3 pb-2 space-y-0.5">
                      {(recentChats.length ? recentChats : (characters || []).map(c => ({ char: c, lastText: '', lastTs: 0 }))).map(({ char: c, lastText, lastTs }) => (
                          <button
                              key={c.id}
                              onClick={() => { setChatPickerOpen(false); setActiveCharacterId(c.id); openApp(AppID.Chat); }}
                              className="w-full flex items-center gap-3 p-2.5 rounded-2xl active:scale-[0.99] transition-all text-left hover:bg-[#efe7d4] active:bg-[#e8dfc9]"
                          >
                              <div className="relative w-12 h-12 shrink-0 overflow-hidden rounded-[26%] bg-[#e8e2d6]"
                                  style={{ border: '2px solid #ffffff', boxShadow: '0 2px 6px -1px rgba(61,52,40,0.22)' }}>
                                  <TokenImg value={c.avatar} className="w-full h-full object-cover" alt="" loading="lazy" />
                              </div>
                              <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2">
                                      <span className="text-sm font-bold truncate text-[#725d42]">{c.name}</span>
                                      {c.id === activeCharacterId && (
                                          <span className="px-1.5 py-px rounded-full text-[8px] font-bold shrink-0 bg-[#7cba4c] text-white">当前</span>
                                      )}
                                  </div>
                                  <p className="text-[11px] truncate mt-0.5 text-[#9f8b68]">{lastText || '还没聊过天，去打个招呼？'}</p>
                              </div>
                              <div className="flex flex-col items-end gap-1 shrink-0">
                                  <span className="text-[10px] tabular-nums text-[#b9a988]">{formatChatTime(lastTs)}</span>
                                  {(unreadMessages[c.id] || 0) > 0 && (
                                      <span className="min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[9px] font-bold text-white bg-[#fc736d]">
                                          {unreadMessages[c.id] > 99 ? '99+' : unreadMessages[c.id]}
                                      </span>
                                  )}
                              </div>
                          </button>
                      ))}
                  </div>
              </div>
          </div>
      )}

    </div>
  );
};

export default Launcher;
