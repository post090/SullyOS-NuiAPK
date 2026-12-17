import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useOS } from '../context/OSContext';
import { useBackGuard } from '../hooks/useBackGuard';
import { DB } from '../utils/db';
import { CharacterProfile, TaskV2 } from '../types';
import Modal from '../components/os/Modal';
import BackButton from '../components/os/BackButton';
import Switch from '../components/os/Switch';
import OverflowRow from '../components/os/OverflowRow';
import { CharacterGroupFilterBar, filterCharactersByGroup, GROUP_FILTER_ALL } from '../components/character/CharacterGroupFilter';
import { markTaskDone, skipToday, archiveTaskManual, updateTaskSettings } from '../utils/taskSettlement';
import { syncTaskReminders } from '../utils/taskReminderScheduler';
import {
    computeCurrentStreak,
    computeBestStreak,
    computeThisWeekDoneCount,
    toLocalDateStr,
    fromLocalDateStr,
    taskReminderError,
    addDays,
} from '../utils/taskScheduler';
import {
    Plus, Timer as TimerIcon,
    DotsThree, CheckCircle, XCircle, SkipForward, Archive as ArchiveIcon,
    Bell, Coins, Fire, Trophy, Warning, Clock,
} from '@phosphor-icons/react';
import { trackEvent } from '../utils/analytics';
import TokenImg from '../components/os/TokenImg';
import { useConfirmDialog } from '../hooks/useConfirmDialog';


type ThemeMode = 'cyber' | 'soft' | 'minimal';

// --- 三套主题配置（扁平玻璃版）---
// 设计原则（用户钦定）：扁平现代 + 毛玻璃，不要立体 neumorphism。
//  - 高级感来源：白透明度阶梯（cyber 0.05→0.08）、半透明描边、backdrop-blur、顶部 radial 辉光
//  - glow 字段 = 背景顶部辉光层，给毛玻璃卡制造"可折射的光源"
//  - 注意：Modal 弹窗底是纯白，cyber 主题在弹窗内用深色 chip 保证对比（不能用白透明度）
const THEMES: Record<ThemeMode, {
    id: ThemeMode;
    bg: string;
    bgPattern?: { kind: 'grid' | 'dots'; opacity: number };
    glow: string;
    text: string;
    textSub: string;
    textMuted: string;
    accent: string;
    accentBg: string;
    border: string;
    card: string;
    cardActive: string;
    buttonPrimary: string;
    buttonGhost: string;
    buttonDanger: string;
    font: string;
    iconDone: string;
    iconMissed: string;
    iconSkipped: string;
    progressTrack: string;
    progressFill: string;
    streakColor: string;
    coinColor: string;
    tabContainer: string;
    tabActive: string;
    tabInactive: string;
    label: string;
    eventLabel: string;
    headerBorder: string;
}> = {
    cyber: {
        id: 'cyber',
        bg: 'bg-[#0f172a]',
        bgPattern: { kind: 'grid', opacity: 0.06 },
        glow: 'radial-gradient(120% 70% at 50% 0%, rgba(34,211,238,0.14), rgba(129,140,248,0.07) 45%, transparent 72%)',
        text: 'text-slate-100',
        textSub: 'text-slate-400',
        textMuted: 'text-slate-600',
        accent: 'text-cyan-400',
        accentBg: 'bg-cyan-400/10 border-cyan-400/25',
        border: 'border-white/[0.08]',
        card: 'bg-white/[0.05] backdrop-blur-xl border border-white/[0.09] rounded-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.07)]',
        cardActive: 'bg-white/[0.08] border-cyan-400/40 ring-1 ring-cyan-400/20',
        buttonPrimary: 'bg-cyan-500/90 hover:bg-cyan-400 text-slate-950 rounded-xl font-bold tracking-wide shadow-[0_4px_16px_rgba(34,211,238,0.22)]',
        buttonGhost: 'bg-slate-800/70 hover:bg-slate-700/70 text-slate-300 rounded-xl border border-white/[0.07]',
        buttonDanger: 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded-xl border border-rose-500/25',
        font: 'font-mono',
        iconDone: 'text-emerald-400',
        iconMissed: 'text-rose-400',
        iconSkipped: 'text-slate-500',
        progressTrack: 'bg-white/[0.07]',
        progressFill: 'bg-gradient-to-r from-cyan-500 to-cyan-400',
        streakColor: 'text-amber-400',
        coinColor: 'text-amber-300',
        tabContainer: 'bg-white/[0.05] backdrop-blur-md border border-white/[0.08] rounded-xl',
        tabActive: 'text-cyan-300 bg-cyan-400/15 rounded-lg shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]',
        tabInactive: 'text-slate-500',
        label: 'QUEST LOG',
        eventLabel: 'EVENTS',
        headerBorder: 'border-white/[0.06]',
    },
    soft: {
        id: 'soft',
        bg: 'bg-[#fff5f8]',
        bgPattern: { kind: 'dots', opacity: 0.18 },
        glow: 'radial-gradient(120% 70% at 50% 0%, rgba(244,114,182,0.16), rgba(251,207,232,0.10) 45%, transparent 72%)',
        text: 'text-slate-700',
        textSub: 'text-slate-500',
        textMuted: 'text-slate-400',
        accent: 'text-pink-500',
        accentBg: 'bg-pink-100/50 border-pink-200/70',
        border: 'border-pink-100/80',
        card: 'bg-white/60 backdrop-blur-xl rounded-[1.5rem] border border-white/70 shadow-[0_8px_24px_rgba(244,114,182,0.08)]',
        cardActive: 'bg-white/85 border-pink-200/80 ring-2 ring-pink-200/50',
        buttonPrimary: 'bg-pink-400 hover:bg-pink-500 text-white rounded-2xl font-bold shadow-[0_6px_18px_rgba(244,114,182,0.32)]',
        buttonGhost: 'bg-white/60 hover:bg-white/90 text-slate-600 rounded-2xl border border-pink-100/80',
        buttonDanger: 'bg-rose-50/80 hover:bg-rose-100 text-rose-500 rounded-2xl border border-rose-100/80',
        font: 'font-sans',
        iconDone: 'text-emerald-500',
        iconMissed: 'text-rose-500',
        iconSkipped: 'text-slate-400',
        progressTrack: 'bg-pink-200/40',
        progressFill: 'bg-gradient-to-r from-pink-400 to-rose-400',
        streakColor: 'text-amber-500',
        coinColor: 'text-amber-600',
        tabContainer: 'bg-white/45 backdrop-blur-md border border-white/60 rounded-full',
        tabActive: 'text-pink-600 bg-white shadow-sm rounded-full',
        tabInactive: 'text-slate-400',
        label: '任务日志',
        eventLabel: '纪念日',
        headerBorder: 'border-pink-100/70',
    },
    minimal: {
        id: 'minimal',
        bg: 'bg-[#f1f4f9]',
        glow: 'radial-gradient(120% 70% at 50% 0%, rgba(255,255,255,0.85), rgba(199,210,254,0.22) 45%, transparent 72%)',
        text: 'text-slate-700',
        textSub: 'text-slate-500',
        textMuted: 'text-slate-400',
        accent: 'text-indigo-500',
        accentBg: 'bg-indigo-50/80 border-indigo-200/60',
        border: 'border-slate-200/70',
        card: 'bg-white/70 backdrop-blur-xl rounded-2xl border border-white/80 shadow-[0_1px_3px_rgba(15,23,42,0.05)]',
        cardActive: 'bg-white/90 rounded-2xl border border-indigo-200/70 ring-2 ring-indigo-200/50',
        buttonPrimary: 'bg-indigo-500 hover:bg-indigo-600 text-white font-bold rounded-xl shadow-[0_4px_14px_rgba(99,102,241,0.25)]',
        buttonGhost: 'bg-white/70 hover:bg-white text-slate-500 font-medium rounded-xl border border-slate-200/70',
        buttonDanger: 'bg-rose-50/80 hover:bg-rose-100 text-rose-500 font-medium rounded-xl border border-rose-200/60',
        font: 'font-sans',
        iconDone: 'text-emerald-500',
        iconMissed: 'text-rose-400',
        iconSkipped: 'text-slate-400',
        progressTrack: 'bg-slate-200/60',
        progressFill: 'bg-gradient-to-r from-indigo-400 to-indigo-500',
        streakColor: 'text-amber-500',
        coinColor: 'text-amber-600',
        tabContainer: 'bg-slate-200/40 backdrop-blur-md border border-white/60 rounded-xl',
        tabActive: 'text-indigo-600 bg-white shadow-sm rounded-lg',
        tabInactive: 'text-slate-400',
        label: 'Focus',
        eventLabel: 'Memories',
        headerBorder: 'border-slate-200/60',
    },
};

// The official time-contract app uses a different task model. Keep the
// recurring schedules, balances and check-in history of existing plans.
const LegacyScheduleTasks: React.FC<{ onBack: () => void }> = ({ onBack }) => {
    const { characters, apiConfig, addToast, userProfile, characterGroups } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog();
    const [tasks, setTasks] = useState<TaskV2[]>([]);

    const pendingWrites = useRef(new Map<string | null, string>());
    const [writing, setWriting] = useState(() => new Map<string | null, string>());
    const creating = writing.has(null);
    const [currentThemeMode, setCurrentThemeMode] = useState<ThemeMode>('cyber');
    const [detailTaskId, setDetailTaskId] = useState<string | null>(null);

    // 新建任务表单状态
    const [showTaskModal, setShowTaskModal] = useState(false);

    // 系统返回手势：先关新建/编辑弹窗，再关任务详情页，最后才关 App
    useBackGuard([
        [showTaskModal, () => setShowTaskModal(false)],
        [!!detailTaskId, () => setDetailTaskId(null)],
        [true, onBack],
    ]);
    const [form, setForm] = useState<{
        title: string;
        type: 'recurring' | 'oneshot';
        frequency: 'daily' | 'weekly' | 'monthly' | 'custom';
        customDays: number[];
        monthlyDay: number;
        targetCount: number;
        deadline: string;
        supervisorId: string;
        reminderEnabled: boolean;
        reminderTime: string;
        rewardCoins: string;
        penaltyCoins: string;
    }>({
        title: '',
        type: 'recurring',
        frequency: 'daily',
        customDays: [1, 3, 5],
        monthlyDay: 1,
        targetCount: 7,
        deadline: '',
        supervisorId: '',
        reminderEnabled: true,
        reminderTime: '20:00',
        rewardCoins: '10',
        penaltyCoins: '3',
    });
    const [supervisorGroupId, setSupervisorGroupId] = useState<string>(GROUP_FILTER_ALL);
    const supervisorId = form.supervisorId || characters[0]?.id || '';
    const reminderLabel = form.type === 'oneshot' ? '截止日提醒' : '计划日提醒';
    const theme = THEMES[currentThemeMode];
    const now = useMemo(() => new Date(), [tasks]); // tasks 变化时刷新 now 让 streak 显示最新

    useEffect(() => {
        void loadData().catch(() => addToast('任务读取失败', 'error'));
        const saved = localStorage.getItem('schedule_app_theme');
        if (saved && THEMES[saved as ThemeMode]) {
            setCurrentThemeMode(saved as ThemeMode);
        }
    }, []);

    const refreshReminders = () => {
        void syncTaskReminders().catch(() => addToast('任务提醒更新失败，请重新打开任务页', 'error'));
    };

    const loadData = async () => {
        const t = await DB.getAllTaskV2();
        setTasks(t.sort((a, b) => b.createdAt - a.createdAt));
        refreshReminders();
    };

    const toggleTheme = () => {
        const modes: ThemeMode[] = ['cyber', 'soft', 'minimal'];
        const nextIndex = (modes.indexOf(currentThemeMode) + 1) % modes.length;
        const nextMode = modes[nextIndex];
        setCurrentThemeMode(nextMode);
        localStorage.setItem('schedule_app_theme', nextMode);
        trackEvent('切换日程界面主题', { theme: nextMode });
    };

    const runWrite = async (id: string | null, action: string, write: () => Promise<void>) => {
        if (pendingWrites.current.has(id)) return false;
        pendingWrites.current.set(id, action);
        setWriting(new Map(pendingWrites.current));
        try {
            await write();
            refreshReminders();
            return true;
        } catch (err) {
            addToast(`${action}失败${err instanceof Error ? '：' + err.message : ''}`, 'error');
            if (action === '打卡') refreshReminders();
            return false;
        } finally {
            pendingWrites.current.delete(id);
            setWriting(new Map(pendingWrites.current));
        }
    };

    // --- 任务操作 ---
    const handleAddTask = async () => {
        if (!form.title.trim()) {
            addToast('请填写任务标题', 'error');
            return;
        }
        if (form.type === 'oneshot' && !form.deadline) {
            addToast('一次性任务需要截止时间', 'error');
            return;
        }
        if (form.type === 'recurring' && form.frequency === 'weekly' && !form.customDays.length) {
            addToast('请至少选择一周中的一天', 'error');
            return;
        }
        const problem = taskReminderError(form);
        if (problem) {
            addToast(problem, 'error');
            return;
        }
        if (![form.rewardCoins, form.penaltyCoins].every(n => /^\d+$/.test(n) && Number.isFinite(Number(n)))) {
            addToast('奖惩金额请填写非负整数', 'error');
            return;
        }
        const newTask: TaskV2 = {
            id: `task-${crypto.randomUUID()}`,
            title: form.title.trim(),
            supervisorId,
            type: form.type,
            frequency: form.type === 'recurring' ? form.frequency : undefined,
            targetCount: form.frequency === 'weekly' ? form.targetCount : undefined,
            customDays: form.type === 'recurring' && (form.frequency === 'weekly' || form.frequency === 'custom') ? form.customDays : undefined,
            monthlyDay: form.type === 'recurring' && form.frequency === 'monthly' ? form.monthlyDay : undefined,
            deadline: form.type === 'oneshot' ? form.deadline : undefined,
            history: [],
            rewardCoins: Number(form.rewardCoins),
            penaltyCoins: Number(form.penaltyCoins),
            reminderEnabled: form.reminderEnabled,
            reminderTime: form.reminderEnabled ? form.reminderTime : undefined,
            archived: false,
            createdAt: Date.now(),
        };
        await runWrite(null, '创建契约', async () => {
            await DB.saveTaskV2(newTask);
            setTasks(prev => [newTask, ...prev]);
            setShowTaskModal(false);
            resetForm();
            addToast('已创建契约', 'success');
        });
    };

    const resetForm = () => {
        setForm({
            title: '', type: 'recurring', frequency: 'daily',
            customDays: [1, 3, 5], monthlyDay: 1, targetCount: 7, deadline: '',
            supervisorId: '', reminderEnabled: true, reminderTime: '20:00',
            rewardCoins: '10', penaltyCoins: '3',
        });
    };

    const handleCheckin = (task: TaskV2) => runWrite(task.id, '打卡', async () => {
        const result = await markTaskDone(task, characters, userProfile, apiConfig);
        setTasks(prev => prev.map(t => t.id === task.id ? result.updatedTask : t));
        if (!result.newEntries.length) {
            addToast('任务已处理', 'info');
            return;
        }
        const supervisor = characters.find(c => c.id === task.supervisorId);
        const newStreak = computeCurrentStreak(result.updatedTask, new Date());
        if (result.newEntries[0]?.reaction) {
            addToast(`${supervisor?.name || '监督人'}：${result.newEntries[0].reaction}`, 'success');
        } else {
            addToast(task.type === 'recurring' ? `已完成，连胜 ${newStreak} 天` : '已完成', 'success');
        }
        if (result.coinDelta) addToast(`流通币 ${result.coinDelta > 0 ? '+' : ''}${result.coinDelta}`, 'success');
    });

    const handleSkip = (task: TaskV2) => runWrite(task.id, '请假', async () => {
        const updated = await skipToday(task);
        setTasks(prev => prev.map(t => t.id === task.id ? updated : t));
        const skipped = updated.history.some(h => h.date === toLocalDateStr(new Date()) && h.status === 'skipped');
        addToast(skipped ? '已请假跳过今天' : '任务已处理', 'info');
        setDetailTaskId(id => id === task.id ? null : id);
    });

    const handleArchive = (task: TaskV2) => runWrite(task.id, '归档', async () => {
        const updated = await archiveTaskManual(task);
        setTasks(prev => prev.map(t => t.id === task.id ? updated : t));
        addToast('已归档', 'info');
        setDetailTaskId(id => id === task.id ? null : id);
    });

    const handleUpdateTask = (task: TaskV2, patch: Partial<TaskV2>) => runWrite(task.id, '更新契约', async () => {
        const updated = await updateTaskSettings(task, patch);
        setTasks(prev => prev.map(t => t.id === task.id ? updated : t));
        addToast('契约已更新', 'success');
    });

    const handleDelete = async (id: string) => {
        const task = tasks.find(t => t.id === id);
        const confirmed = await requestConfirm({
            title: '删除任务？',
            message: task ? `确定删除任务「${task.title}」吗？` : '确定删除这条任务吗？',
            confirmText: '删除',
            variant: 'danger',
        });
        if (!confirmed) return;
        await runWrite(id, '删除任务', async () => {
            await DB.deleteTaskV2(id);
            setTasks(prev => prev.filter(t => t.id !== id));
        });
    };

    // 顶部统计：今日完成 / 总数
    const todayStats = useMemo(() => {
        const todayStr = toLocalDateStr(new Date());
        const active = tasks.filter(t => !t.archived);
        const doneToday = active.filter(t => t.history.some(h => h.date === todayStr && h.status === 'done')).length;
        return { doneToday, total: active.length };
    }, [tasks]);

    // 本周流通币结算
    const weekCoins = useMemo(() => {
        const today = new Date();
        const dow = today.getDay() === 0 ? 6 : today.getDay() - 1;
        const monday = addDays(new Date(today.getFullYear(), today.getMonth(), today.getDate()), -dow);
        let sum = 0;
        for (const t of tasks) {
            for (const h of t.history) {
                const d = fromLocalDateStr(h.date);
                if (d < monday) continue;
                if (h.status === 'done') sum += t.rewardCoins;
                else if (h.status === 'missed') {
                    // 简化：用 penaltyCoins 不算倍数（精确倍数在结算时已扣过）
                    sum -= t.penaltyCoins;
                }
            }
        }
        return sum;
    }, [tasks]);

    // 最长连胜
    const bestStreak = useMemo(() => {
        return tasks.reduce((max, t) => Math.max(max, computeBestStreak(t)), 0);
    }, [tasks]);

    const detailTask = useMemo(() => tasks.find(t => t.id === detailTaskId) || null, [tasks, detailTaskId]);

    // --- 渲染 ---
    return (
        <div data-statusbar-tone={currentThemeMode === 'cyber' ? 'light' : undefined} className={`h-full w-full flex flex-col ${theme.font} ${theme.bg} ${theme.text} relative overflow-hidden transition-colors duration-500 [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-current [&_button:disabled]:opacity-50 [&_button:disabled]:cursor-not-allowed [&_input:focus-visible]:ring-2 [&_input:focus-visible]:ring-current`}>
            {/* 主题背景：纹理 + 顶部辉光（扁平玻璃的"光源"，让毛玻璃卡有内容可折射） */}
            {theme.bgPattern?.kind === 'grid' && (
                <div className="absolute inset-0 pointer-events-none" style={{ opacity: theme.bgPattern.opacity, backgroundImage: 'linear-gradient(rgba(56,189,248,1) 1px, transparent 1px), linear-gradient(90deg, rgba(56,189,248,1) 1px, transparent 1px)', backgroundSize: '40px 40px' }} />
            )}
            {theme.bgPattern?.kind === 'dots' && (
                <div className="absolute inset-0 pointer-events-none" style={{ opacity: theme.bgPattern.opacity, backgroundImage: 'radial-gradient(#fbcfe8 2px, transparent 2px)', backgroundSize: '20px 20px' }} />
            )}
            <div className="absolute inset-x-0 top-0 h-[45%] pointer-events-none transition-opacity duration-500" style={{ background: theme.glow }} />

            {/* Header —— 对齐全站规范（参考彼方）：
                - 安全区用 --chrome-top（安全区 + SullyOS 状态栏），不再 safe-top + pt-12 双重让位
                - 标题紧跟返回箭头左对齐（gap 布局），动作按钮 ml-auto 靠右，不再 justify-between 把标题吊在正中 */}
            <div className={`border-b ${theme.headerBorder} backdrop-blur-sm sticky top-0 z-20 shrink-0 relative transition-colors duration-300`} style={{ paddingTop: 'var(--chrome-top)' }}>
                <div className="pt-1 pb-3 px-5 flex items-center gap-2.5">
                    <BackButton onClick={onBack} aria-label="返回时光契约" className={theme.accent} />
                    <div className="flex items-center gap-2">
                        <TimerIcon size={18} className={theme.accent} weight="fill" />
                        <span className={`text-sm font-bold tracking-wide ${currentThemeMode === 'cyber' ? 'uppercase' : ''}`}>任务与奖惩</span>
                    </div>
                    <div className="ml-auto flex gap-2">
                        <button onClick={toggleTheme} className={`px-2.5 h-8 flex items-center gap-1.5 rounded-full active:scale-90 transition-all ${currentThemeMode === 'minimal' ? 'bg-white/70 hover:bg-white border border-slate-200/70 shadow-sm' : currentThemeMode === 'soft' ? 'bg-white/70 hover:bg-white shadow-sm border border-pink-100/60' : 'bg-white/5 hover:bg-white/10 border border-white/10'}`} aria-label="切换主题">
                            <span className={`w-1.5 h-1.5 rounded-full ${theme.accent.replace('text-', 'bg-')}`} />
                            <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>{{ cyber: '深色', soft: '柔光', minimal: '浅色' }[currentThemeMode]}</span>
                        </button>
                        <button disabled={creating} onClick={() => { resetForm(); setSupervisorGroupId(GROUP_FILTER_ALL); setShowTaskModal(true); }} className={`p-2 rounded-full active:scale-90 transition-transform ${currentThemeMode === 'cyber' ? 'hover:bg-white/10' : 'hover:bg-black/5'}`} aria-label="新建">
                            <Plus size={22} className={theme.accent} weight="bold" />
                        </button>
                    </div>
                </div>
            </div>
            {Array.from(writing.values()).includes('打卡') && <div role="status" aria-live="polite" className={`relative z-20 shrink-0 mx-4 mt-3 px-4 py-3 flex items-center gap-3 ${theme.card}`}>
                <span aria-hidden className="h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin" />
                <span className="text-sm">正在生成完成评价…<small className="block mt-1 text-xs">正在使用 API 额度，请勿重复提交</small></span>
            </div>}

            <main className="relative z-10 flex-1 overflow-y-auto no-scrollbar space-y-4 px-5 pt-4 pb-[calc(1.25rem+var(--safe-bottom))]">
                {(
                    <>
                        {/* 顶部统计卡 */}
                        <div className={`${theme.card} p-5`}>
                            <div className="flex items-center justify-between mb-3">
                                <div>
                                    <div className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>今日进度</div>
                                    <div className={`text-2xl font-bold tabular-nums ${theme.text} mt-0.5`}>
                                        {todayStats.doneToday} <span className={theme.textSub}>/ {todayStats.total}</span>
                                    </div>
                                </div>
                                <div className="flex gap-4">
                                    <div className="text-right">
                                        <div className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>最长连胜</div>
                                        <div className={`text-xl font-bold tabular-nums flex items-center gap-1 ${theme.streakColor}`}>
                                            <Trophy size={16} weight="fill" />
                                            {bestStreak}
                                        </div>
                                    </div>
                                    <div className="text-right">
                                        <div className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>本周基础奖惩</div>
                                        <div className={`text-xl font-bold tabular-nums flex items-center gap-1 ${weekCoins >= 0 ? theme.coinColor : theme.iconMissed}`}>
                                            <Coins size={16} weight="fill" />
                                            {weekCoins >= 0 ? '+' : ''}{weekCoins}
                                        </div>
                                    </div>
                                </div>
                            </div>
                            {todayStats.total > 0 && (
                                <div className={`h-2 ${theme.progressTrack} rounded-full overflow-hidden`}>
                                    <div className={`h-full ${theme.progressFill} rounded-full transition-all duration-700 ease-out`} style={{ width: `${(todayStats.doneToday / todayStats.total) * 100}%` }} />
                                </div>
                            )}
                        </div>

                        {/* 进行中 */}
                        <div>
                            <div className={`text-[10px] font-bold uppercase tracking-[0.2em] ${theme.textSub} px-1 mb-2`}>进行中</div>
                            {tasks.filter(t => !t.archived).length === 0 && (
                                <div className={`${theme.card} text-center py-10`}>
                                    <div className={theme.textSub + ' text-sm'}>还没有进行中的契约</div>
                                    <button disabled={creating} onClick={() => { resetForm(); setSupervisorGroupId(GROUP_FILTER_ALL); setShowTaskModal(true); }} className={`mt-3 px-3 py-2 text-xs font-bold ${theme.buttonGhost}`}>+ 新建契约</button>
                                </div>
                            )}
                            <div className="space-y-3">
                                {tasks.filter(t => !t.archived).map(task => (
                                    <TaskCard
                                        key={task.id}
                                        task={task}
                                        theme={theme}
                                        themeMode={currentThemeMode}
                                        supervisor={characters.find(c => c.id === task.supervisorId)}
                                        isProcessing={writing.has(task.id)}
                                        now={now}
                                        onCheckin={() => handleCheckin(task)}
                                        onDetail={() => setDetailTaskId(task.id)}
                                    />
                                ))}
                            </div>
                        </div>

                        {/* 已归档 */}
                        {tasks.filter(t => t.archived).length > 0 && (
                            <div>
                                <div className={`text-[10px] font-bold uppercase tracking-[0.2em] ${theme.textSub} px-1 mb-2`}>已归档</div>
                                <div className="space-y-2">
                                    {tasks.filter(t => t.archived).map(task => (
                                        <ArchivedTaskRow
                                            key={task.id}
                                            task={task}
                                            theme={theme}
                                            isProcessing={writing.has(task.id)}
                                            supervisor={characters.find(c => c.id === task.supervisorId)}
                                            onDetail={() => setDetailTaskId(task.id)}
                                            onDelete={() => handleDelete(task.id)}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}

                    </>
                )}

            </main>

            {/* 新建任务 Modal */}
            <Modal
                isOpen={showTaskModal}
                title="新建任务"
                onClose={() => setShowTaskModal(false)}
                footerClassName="pt-2"
                footer={<button disabled={creating} onClick={handleAddTask} className={`w-full py-3 transition-all ${theme.buttonPrimary}`}>{creating ? '保存中…' : '保存契约'}</button>}
            >
                <fieldset disabled={creating} aria-busy={creating} className={`min-w-0 space-y-5 disabled:opacity-70 ${currentThemeMode === 'cyber' ? 'rounded-2xl bg-slate-900 p-3' : ''}`}>
                    {/* 标题 */}
                    <div>
                        <label htmlFor="task-title" className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>契约标题</label>
                        <input id="task-title" required value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="例如：每天背 30 个单词" className={`w-full px-4 py-3 text-sm focus:outline-none ${currentThemeMode === 'minimal' ? 'bg-slate-100/80 text-slate-700 rounded-xl border border-slate-200/60' : currentThemeMode === 'soft' ? 'bg-pink-50 text-slate-700 border border-pink-100 rounded-xl' : 'bg-slate-800 text-white [color-scheme:dark] placeholder:text-slate-400 rounded-xl border-none'}`} />
                    </div>

                    {/* 类型 */}
                    <div>
                        <label className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>类型</label>
                        <div className="flex gap-2">
                            <button aria-pressed={form.type === 'recurring'} onClick={() => setForm({ ...form, type: 'recurring' })} className={`flex-1 py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${form.type === 'recurring' ? (currentThemeMode === 'minimal' ? 'bg-indigo-500 text-white shadow-sm' : currentThemeMode === 'soft' ? 'bg-pink-400 text-white shadow-md' : 'bg-cyan-500 text-slate-950') : theme.buttonGhost}`}>
                                <TimerIcon size={14} weight="fill" /> 重复契约
                            </button>
                            <button aria-pressed={form.type === 'oneshot'} onClick={() => setForm({ ...form, type: 'oneshot' })} className={`flex-1 py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${form.type === 'oneshot' ? (currentThemeMode === 'minimal' ? 'bg-indigo-500 text-white shadow-sm' : currentThemeMode === 'soft' ? 'bg-pink-400 text-white shadow-md' : 'bg-cyan-500 text-slate-950') : theme.buttonGhost}`}>
                                <TargetIcon /> 一次性
                            </button>
                        </div>
                    </div>

                    {/* 重复任务配置 */}
                    {form.type === 'recurring' && (
                        <div className="space-y-3">
                            <div>
                                <label className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>频率</label>
                                <div className="flex gap-2">
                                    {(['daily', 'weekly', 'monthly'] as const).map(f => (
                                        <button aria-pressed={form.frequency === f} key={f} onClick={() => setForm({ ...form, frequency: f })} className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${form.frequency === f ? (currentThemeMode === 'minimal' ? 'bg-indigo-100/80 text-indigo-600' : currentThemeMode === 'soft' ? 'bg-pink-100 text-pink-600' : 'bg-cyan-900/40 text-cyan-400') : theme.buttonGhost}`}>
                                            {f === 'daily' ? '每天' : f === 'weekly' ? '每周' : '每月'}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {form.frequency === 'weekly' && (
                                <div>
                                    <label className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>每周哪几天</label>
                                    <div className="flex gap-1.5 mb-2">
                                        <button onClick={() => setForm({ ...form, customDays: [1, 2, 3, 4, 5] })} className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${theme.buttonGhost}`}>工作日</button>
                                        <button onClick={() => setForm({ ...form, customDays: [0, 6] })} className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${theme.buttonGhost}`}>周末</button>
                                        <button onClick={() => setForm({ ...form, customDays: [0, 1, 2, 3, 4, 5, 6] })} className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${theme.buttonGhost}`}>全选</button>
                                    </div>
                                    <div className="flex gap-1.5">
                                        {[['一', 1], ['二', 2], ['三', 3], ['四', 4], ['五', 5], ['六', 6], ['日', 0]].map(([label, dow]) => {
                                            const active = form.customDays.includes(dow as number);
                                            return (
                                                <button aria-pressed={active} aria-label={`周${label}`} key={dow} onClick={() => setForm({ ...form, customDays: active ? form.customDays.filter(d => d !== dow) : [...form.customDays, dow as number].sort() })} className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${active ? (currentThemeMode === 'minimal' ? 'bg-indigo-500 text-white' : currentThemeMode === 'soft' ? 'bg-pink-400 text-white' : 'bg-cyan-500 text-slate-950') : theme.buttonGhost}`}>
                                                    {label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                            {form.frequency === 'monthly' && (
                                <div>
                                    <label className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>每月几号</label>
                                    <p className={`text-[10px] ${theme.textSub} mb-2 leading-relaxed`}>选某号；2 月或小月没 30/31 号时自动跳过该月。</p>
                                    <div className="grid grid-cols-7 gap-1.5">
                                        {Array.from({ length: 31 }, (_, i) => i + 1).map(d => {
                                            const active = form.monthlyDay === d;
                                            return (
                                                <button aria-pressed={active} aria-label={`${d} 号`} key={d} onClick={() => setForm({ ...form, monthlyDay: d })} className={`aspect-square rounded-lg text-xs font-bold transition-all ${active ? (currentThemeMode === 'minimal' ? 'bg-indigo-500 text-white' : currentThemeMode === 'soft' ? 'bg-pink-400 text-white' : 'bg-cyan-500 text-slate-950') : theme.buttonGhost}`}>
                                                    {d}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* 一次性任务配置 */}
                    {form.type === 'oneshot' && (
                        <div>
                            <label htmlFor="task-deadline" className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>截止时间</label>
                            <input id="task-deadline" type="datetime-local" required value={form.deadline} onChange={e => setForm({ ...form, deadline: e.target.value })} className={`min-w-0 max-w-full w-full px-4 py-3 text-sm focus:outline-none ${currentThemeMode === 'minimal' ? 'bg-slate-100/80 text-slate-700 rounded-xl border border-slate-200/60' : currentThemeMode === 'soft' ? 'bg-pink-50 text-slate-700 border border-pink-100 rounded-xl' : 'bg-slate-800 text-white [color-scheme:dark] placeholder:text-slate-400 rounded-xl border-none'}`} />
                        </div>
                    )}

                    {/* 监督人 */}
                    <div>
                        <label className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>监督人</label>
                        <CharacterGroupFilterBar dark={currentThemeMode === 'cyber'} characters={characters} groups={characterGroups} value={supervisorGroupId} onChange={setSupervisorGroupId} className="mb-2" />
                        <OverflowRow className="flex gap-3 overflow-x-auto no-scrollbar p-1">
                            {filterCharactersByGroup(characters, characterGroups, supervisorGroupId).map(c => (
                                <button aria-pressed={supervisorId === c.id} key={c.id} onClick={() => setForm({ ...form, supervisorId: c.id })} className={`flex flex-col items-center gap-2 p-2 rounded-lg border transition-all shrink-0 w-[68px] ${supervisorId === c.id ? (currentThemeMode === 'minimal' ? 'bg-indigo-50/70 border-indigo-300' : currentThemeMode === 'cyber' ? 'border-cyan-500 bg-cyan-50' : 'border-pink-400 bg-pink-50') : (currentThemeMode === 'cyber' ? 'border-slate-200 bg-white' : 'border-transparent opacity-50')}`}>
                                    <TokenImg alt="" value={c.avatar} className="w-10 h-10 rounded-md object-cover" />
                                    <span className="text-[10px] font-bold max-w-full truncate text-slate-700">{c.name}</span>
                                </button>
                            ))}
                        </OverflowRow>
                        {!characters.length && <span className={`text-xs ${theme.textSub}`}>暂无监督人</span>}
                    </div>

                    {/* 提醒 */}
                    <div className={`p-3 rounded-xl ${currentThemeMode === 'minimal' ? 'bg-slate-100/70' : currentThemeMode === 'soft' ? 'bg-pink-50/60' : 'bg-slate-800'}`}>
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <Bell size={16} className={theme.accent} weight="fill" />
                                <span className={`text-sm font-bold ${theme.text}`}>{reminderLabel}</span>
                            </div>
                            <Switch aria-label={reminderLabel} checked={form.reminderEnabled} onChange={reminderEnabled => setForm({ ...form, reminderEnabled })} />
                        </div>
                        {form.reminderEnabled && (
                            <div className="mt-3 flex items-center gap-2">
                                <Clock size={14} className={theme.textSub} />
                                <input type="time" required aria-label="提醒时间" value={form.reminderTime} onChange={e => setForm({ ...form, reminderTime: e.target.value })} className={`min-w-0 px-3 py-1.5 text-sm rounded-lg focus:outline-none ${currentThemeMode === 'minimal' ? 'bg-slate-100/80 border border-slate-200/60' : currentThemeMode === 'soft' ? 'bg-white border border-pink-100' : 'bg-slate-900 text-slate-100 border border-slate-700 [color-scheme:dark]'}`} />
                            </div>
                        )}
                        {form.reminderEnabled && <p className={`mt-2 text-[10px] ${theme.textSub}`}>通知已授权时，仅安排今天尚未到点的提醒</p>}
                    </div>

                    {/* 奖惩 */}
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor="task-reward" className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>完成奖励</label>
                            <div className={`flex items-center gap-2 px-3 py-2.5 rounded-xl ${currentThemeMode === 'minimal' ? 'bg-slate-100/80 border border-slate-200/60' : currentThemeMode === 'soft' ? 'bg-pink-50 border border-pink-100' : 'bg-slate-800'}`}>
                                <Coins size={16} className={theme.coinColor} weight="fill" />
                                <span className={theme.textSub}>+</span>
                                <input id="task-reward" type="text" inputMode="numeric" value={form.rewardCoins} onChange={e => setForm({ ...form, rewardCoins: e.target.value })} className={`min-w-0 flex-1 bg-transparent text-sm focus:outline-none ${theme.text} w-full`} />
                            </div>
                        </div>
                        <div>
                            <label htmlFor="task-penalty" className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} block mb-2`}>漏做惩罚</label>
                            <div className={`flex items-center gap-2 px-3 py-2.5 rounded-xl ${currentThemeMode === 'minimal' ? 'bg-slate-100/80 border border-slate-200/60' : currentThemeMode === 'soft' ? 'bg-pink-50 border border-pink-100' : 'bg-slate-800'}`}>
                                <Coins size={16} className={theme.iconMissed} weight="fill" />
                                <span className={theme.textSub}>-</span>
                                <input id="task-penalty" type="text" inputMode="numeric" value={form.penaltyCoins} onChange={e => setForm({ ...form, penaltyCoins: e.target.value })} className={`min-w-0 flex-1 bg-transparent text-sm focus:outline-none ${theme.text} w-full`} />
                            </div>
                        </div>
                    </div>
                    <div className={`text-[10px] ${theme.textSub} leading-relaxed`}>连续漏做最多罚 3 倍，奖惩自动计入存钱罐。</div>
                </fieldset>
            </Modal>

            {/* 任务详情 Modal */}
            <Modal
                isOpen={!!detailTask}
                title="契约详情"
                onClose={() => setDetailTaskId(null)}
            >
                {detailTask && (
                    <TaskDetail
                        task={detailTask}
                        theme={theme}
                        themeMode={currentThemeMode}
                        supervisor={characters.find(c => c.id === detailTask.supervisorId)}
                        now={now}
                        isProcessing={writing.has(detailTask.id)}
                        onSkip={() => handleSkip(detailTask)}
                        onArchive={() => handleArchive(detailTask)}
                        onUpdate={patch => handleUpdateTask(detailTask, patch)}
                    />
                )}
            </Modal>

            {confirmDialog}
        </div>
    );
};

// --- 内联图标：Target（Phosphor 没有合适的，自己画一个） ---
const TargetIcon: React.FC<{ size?: number; className?: string }> = ({ size = 14, className }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={className}>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="5" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    </svg>
);

function taskFrequency(task: TaskV2) {
    if (task.frequency === 'daily') return '每天';
    if (task.frequency === 'monthly') return task.monthlyDay ? `每月 ${task.monthlyDay} 号` : '未选择日期';
    const days = task.customDays;
    if (days?.length) {
        return [1, 2, 3, 4, 5, 6, 0].filter(d => days.includes(d)).map(d => '周' + '日一二三四五六'[d]).join('、');
    }
    return task.frequency === 'weekly' ? '每天' : '未选择日期';
}

function taskReminder(task: TaskV2) {
    if (task.archived) return '已归档，不提醒';
    if (!task.reminderEnabled) return '提醒已关闭';
    const problem = taskReminderError(task);
    if (problem) return problem;
    return `${task.type === 'oneshot' ? '截止日' : '计划日'} ${task.reminderTime} 提醒`;
}

// --- 任务卡 ---
const TaskCard: React.FC<{
    task: TaskV2;
    theme: typeof THEMES[ThemeMode];
    themeMode: ThemeMode;
    supervisor?: CharacterProfile;
    isProcessing: boolean;
    now: Date;
    onCheckin: () => void;
    onDetail: () => void;
}> = ({ task, theme, themeMode, supervisor, isProcessing, now, onCheckin, onDetail }) => {
    const todayStr = toLocalDateStr(now);
    const todayEntry = task.history.find(h => h.date === todayStr);
    const isDoneToday = todayEntry?.status === 'done';
    const isSkippedToday = todayEntry?.status === 'skipped';

    const streak = task.type === 'recurring' ? computeCurrentStreak(task, now) : 0;
    const weekDone = task.type === 'recurring' ? computeThisWeekDoneCount(task, now) : 0;
    const weekTarget = task.type === 'recurring'
        ? (task.frequency === 'weekly' ? (task.customDays?.length || 7)
            : task.frequency === 'custom' ? (task.customDays?.length || 0)
            : task.frequency === 'monthly' ? 1
            : (task.targetCount || 7))
        : 0;

    const progress = weekTarget > 0 ? Math.min(100, (weekDone / weekTarget) * 100) : 0;
    const deadline = task.deadline ? new Date(task.deadline) : null;
    const overdue = deadline && deadline < now;
    const statusText = isDoneToday ? '今日已完成' : isSkippedToday ? '今日请假' : '今日未打卡';

    return (
        <div className={`${theme.card} p-4 transition-all ${themeMode === 'cyber' ? 'hover:bg-white/[0.07] hover:border-white/[0.14]' : themeMode === 'soft' ? 'hover:shadow-md hover:shadow-pink-100/60' : 'hover:bg-white/90'}`}>
            <div className="flex items-start gap-3">
                {/* 头像：监督人有图就带主题化描边；没监督人给主题化占位而不是灰方块 */}
                <div className="relative shrink-0">
                    {supervisor?.avatar ? (
                        <TokenImg value={supervisor.avatar} className={`w-12 h-12 rounded-xl object-cover ${themeMode === 'cyber' ? 'ring-1 ring-slate-600/60' : themeMode === 'soft' ? 'ring-2 ring-white shadow-sm' : 'ring-2 ring-white/90 shadow-sm'}`} alt="" />
                    ) : (
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${themeMode === 'cyber' ? 'bg-gradient-to-br from-slate-700 to-slate-800 text-cyan-400/70' : themeMode === 'soft' ? 'bg-gradient-to-br from-pink-100 to-rose-100 text-pink-400' : 'bg-gradient-to-br from-slate-200 to-slate-300 text-indigo-400'}`}>
                            <TimerIcon size={20} weight="fill" />
                        </div>
                    )}
                    {isDoneToday && (
                        <span className={`absolute -bottom-1 -right-1 rounded-full ${themeMode === 'cyber' ? 'bg-[#0f172a]' : 'bg-white'} p-[1px] leading-none`}>
                            <CheckCircle size={14} weight="fill" className={theme.iconDone} />
                        </span>
                    )}
                </div>

                {/* 主体 */}
                <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <div className={`text-sm font-bold ${theme.text} truncate`}>{task.title}</div>
                            <div className={`flex flex-wrap gap-x-2 mt-0.5 text-[10px] ${theme.textSub}`}>
                                <span className="truncate">{supervisor ? `监督人 ${supervisor.name}` : '未指定监督人'}</span>
                                {task.type === 'recurring' && <span>{taskFrequency(task)}</span>}
                                <span>{taskReminder(task)}</span>
                            </div>
                        </div>
                        <button disabled={isProcessing} onClick={onDetail} className={`p-1.5 rounded-lg ${theme.textSub} shrink-0 hover:bg-slate-400/20`} aria-label={`查看${task.title}详情`}>
                            <DotsThree size={18} weight="bold" />
                        </button>
                    </div>

                    {/* 进度条 + 状态 */}
                    {task.type === 'recurring' && (
                        <div className="mt-2.5">
                            <div className="flex items-center justify-between mb-1">
                                <span className={`text-[10px] tabular-nums ${theme.textSub}`}>{weekDone} / {weekTarget} 本周</span>
                                <span className={`text-[10px] font-bold ${isDoneToday ? theme.iconDone : isSkippedToday ? theme.iconSkipped : theme.textSub}`}>{statusText}</span>
                            </div>
                            <div className={`h-2 ${theme.progressTrack} rounded-full overflow-hidden`}>
                                <div className={`h-full ${theme.progressFill} rounded-full transition-all duration-700 ease-out`} style={{ width: `${progress}%` }} />
                            </div>
                        </div>
                    )}
                    {task.type === 'oneshot' && (
                        <div className="mt-2.5 flex items-center gap-2">
                            {overdue ? (
                                <Warning size={14} className={theme.iconMissed} weight="fill" />
                            ) : (
                                <Clock size={14} className={theme.textSub} />
                            )}
                            <span className={`text-[10px] ${overdue ? theme.iconMissed : theme.textSub} font-bold`}>
                                {deadline ? `${overdue ? '已超期' : '截止'} ${deadline.toLocaleString()}` : '未设置截止时间'}
                            </span>
                            {isSkippedToday && <span className={`text-[10px] ${theme.textSub}`}>今日请假</span>}
                        </div>
                    )}

                    {/* 信息行：连胜 / 奖惩做成小 chip，奖惩用底色区分正负 */}
                    <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[10px]">
                        {task.type === 'recurring' && (
                            <div className={`flex items-center gap-1 px-2 py-1 rounded-lg ${theme.streakColor} ${themeMode === 'cyber' ? 'bg-white/5' : themeMode === 'soft' ? 'bg-amber-50' : 'bg-black/[0.03]'}`}>
                                <Fire size={12} weight="fill" />
                                <span className="font-bold tabular-nums">{streak}</span>
                                <span className={theme.textSub}>连胜</span>
                            </div>
                        )}
                        <div className={`flex items-center gap-1 px-2 py-1 rounded-lg ${theme.coinColor} ${themeMode === 'cyber' ? 'bg-white/5' : themeMode === 'soft' ? 'bg-amber-50' : 'bg-black/[0.03]'}`}>
                            <Coins size={12} weight="fill" />
                            <span className="font-bold tabular-nums">+{task.rewardCoins}</span>
                        </div>
                        <div className={`flex items-center gap-1 px-2 py-1 rounded-lg ${theme.iconMissed} ${themeMode === 'cyber' ? 'bg-rose-500/10' : themeMode === 'soft' ? 'bg-rose-50' : 'bg-rose-500/[0.06]'}`}>
                            <Coins size={12} weight="fill" />
                            <span className="font-bold tabular-nums">-{task.penaltyCoins}</span>
                        </div>
                    </div>

                    {/* 操作按钮 */}
                    <div className="flex gap-2 mt-3">
                        <button
                            onClick={onCheckin}
                            disabled={isDoneToday || isProcessing}
                            className={`flex-1 py-2.5 text-xs font-bold transition-all active:scale-[0.98] flex items-center justify-center gap-1.5 ${isDoneToday ? theme.buttonGhost : theme.buttonPrimary}`}
                        >
                            {isProcessing ? (
                                <span className="animate-pulse">处理中…</span>
                            ) : isDoneToday ? (
                                <><CheckCircle size={14} weight="fill" /> 已完成</>
                            ) : (
                                <><CheckCircle size={14} weight="bold" /> {task.type === 'recurring' ? '打卡' : '完成'}</>
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

// --- 已归档任务行 ---
const ArchivedTaskRow: React.FC<{
    task: TaskV2;
    theme: typeof THEMES[ThemeMode];
    isProcessing: boolean;
    supervisor?: CharacterProfile;
    onDetail: () => void;
    onDelete: () => void;
}> = ({ task, theme, isProcessing, supervisor, onDetail, onDelete }) => {
    const bestStreak = computeBestStreak(task);
    return (
        <div className={`${theme.card} p-3 flex items-center gap-3`}>
            <button disabled={isProcessing} onClick={onDetail} className="flex items-center gap-3 flex-1 min-w-0 rounded-lg text-left hover:bg-slate-400/10">
                {task.archiveReason === 'completed' ? (
                    <CheckCircle size={16} className={theme.iconDone} weight="fill" />
                ) : task.archiveReason === 'expired' ? (
                    <XCircle size={16} className={theme.iconMissed} weight="fill" />
                ) : (
                    <ArchiveIcon size={16} className={theme.textSub} />
                )}
                <div className="min-w-0">
                    <div className={`text-xs font-bold truncate ${theme.text}`}>{task.title}</div>
                    <div className={`flex flex-wrap gap-x-2 text-[10px] ${theme.textSub}`}>
                        <span className="truncate">{supervisor?.name || '未指定监督人'}</span>
                        {task.type === 'recurring' && bestStreak > 0 && <span>最佳连胜 {bestStreak} 天</span>}
                        {task.archiveReason === 'completed' && <span>已完成</span>}
                        {task.archiveReason === 'expired' && <span>超期失效</span>}
                        {task.archiveReason === 'manual' && <span>手动归档</span>}
                    </div>
                </div>
            </button>
            <button disabled={isProcessing} onClick={onDelete} className={`shrink-0 p-2 ${theme.buttonDanger}`} aria-label={`删除${task.title}`}>
                <XCircle size={14} />
            </button>
        </div>
    );
};

// --- 任务详情 ---
const TaskDetail: React.FC<{
    task: TaskV2;
    theme: typeof THEMES[ThemeMode];
    themeMode: ThemeMode;
    supervisor?: CharacterProfile;
    now: Date;
    onSkip: () => void;
    onArchive: () => void;
    isProcessing: boolean;
    onUpdate: (patch: Partial<TaskV2>) => Promise<boolean>;
}> = ({ task, theme, themeMode, supervisor, now, isProcessing, onSkip, onArchive, onUpdate }) => {
    const streak = computeCurrentStreak(task, now);
    const best = computeBestStreak(task);
    const recent30 = useMemo(() => {
        // 显示最近 30 天的日历热力图
        const days: { date: string; status?: string }[] = [];
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        for (let i = 29; i >= 0; i--) {
            const d = addDays(today, -i);
            const ds = toLocalDateStr(d);
            const entry = task.history.find(h => h.date === ds);
            days.push({ date: ds, status: entry?.status });
        }
        return days;
    }, [task, now]);

    const recentSettlements = useMemo(() => {
        return [...task.history].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
    }, [task]);

    // 行内编辑截止时间 / 提醒开关 + 提醒时间
    const [editingDeadline, setEditingDeadline] = useState(false);
    const [draftDeadline, setDraftDeadline] = useState(task.deadline || '');
    const [editingReminder, setEditingReminder] = useState(false);
    const [draftReminderEnabled, setDraftReminderEnabled] = useState(task.reminderEnabled);
    const [draftReminderTime, setDraftReminderTime] = useState(task.reminderTime || '20:00');

    const todayStatus = task.history.find(h => h.date === toLocalDateStr(now))?.status;
    const reminderLabel = task.type === 'oneshot' ? '截止日提醒' : '计划日提醒';
    const timeInput = `min-w-0 max-w-full px-2 py-1.5 text-xs rounded-lg focus:outline-none ${themeMode === 'minimal' ? 'bg-slate-100/80 border border-slate-200/60' : themeMode === 'soft' ? 'bg-white border border-pink-100' : 'bg-slate-900 text-slate-100 border border-slate-700 [color-scheme:dark]'}`;

    return (
        <fieldset disabled={isProcessing} aria-busy={isProcessing} className={`min-w-0 space-y-5 disabled:opacity-70 ${themeMode === 'cyber' ? 'rounded-2xl bg-slate-900 p-3' : ''}`}>
            {/* 头部 */}
            <div>
                <div className={`break-words text-base font-bold ${theme.text}`}>{task.title}</div>
                <div className={`flex flex-wrap gap-x-2 text-[10px] ${theme.textSub} mt-1`}>
                    <span className="truncate">{supervisor ? `监督人 ${supervisor.name}` : '未指定监督人'}</span>
                    <span>创建于 {new Date(task.createdAt).toLocaleDateString()}</span>
                </div>
            </div>

            {/* 频率 + 截止时间 + 提醒时间（行内可编辑） */}
            <div className={`space-y-3 p-3 rounded-xl ${themeMode === 'minimal' ? 'bg-slate-100/70' : themeMode === 'soft' ? 'bg-pink-50/60' : 'bg-slate-800'}`}>
                {/* 频率 */}
                {task.type === 'recurring' && (
                    <div className="flex items-center justify-between">
                        <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>频率</span>
                        <span className={`text-xs ${theme.text}`}>{taskFrequency(task)}</span>
                    </div>
                )}

                {/* 截止时间（oneshot 可编辑） */}
                {task.type === 'oneshot' && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>截止时间</span>
                        {!editingDeadline ? (
                            <button disabled={editingReminder} onClick={() => { setDraftDeadline(task.deadline || ''); setEditingDeadline(true); }}
                                className={`rounded-lg px-3 py-1.5 text-xs ${theme.buttonGhost}`}>
                                <span className="sr-only">修改截止时间</span>
                                {task.deadline ? new Date(task.deadline).toLocaleString() : '设置截止时间'}
                            </button>
                        ) : (
                            <div className="flex w-full flex-wrap items-center justify-end gap-2">
                                <input type="datetime-local" aria-label="截止时间" required value={draftDeadline} onChange={e => setDraftDeadline(e.target.value)} className={`w-full ${timeInput}`} />
                                <button disabled={!draftDeadline} onClick={async () => {
                                    if (await onUpdate({ deadline: draftDeadline })) setEditingDeadline(false);
                                }} className={`px-3 py-2 text-xs font-bold ${theme.buttonPrimary}`}>{isProcessing ? '保存中…' : '保存'}</button>
                                <button onClick={() => setEditingDeadline(false)} className={`px-3 py-2 text-xs font-bold ${theme.buttonGhost}`}>取消</button>
                            </div>
                        )}
                    </div>
                )}

                {/* 提醒（可编辑） */}
                <div>
                    {!editingReminder ? (
                        <div className="flex items-center justify-between">
                            <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>系统提醒</span>
                            {task.archived ? <span className={`text-xs ${theme.textSub}`}>{taskReminder(task)}</span> : (
                                <button disabled={editingDeadline} onClick={() => {
                                    setDraftReminderEnabled(task.reminderEnabled);
                                    setDraftReminderTime(task.reminderTime || '20:00');
                                    setEditingReminder(true);
                                }} className={`rounded-lg px-3 py-1.5 text-xs ${theme.buttonGhost}`}>
                                    <span className="sr-only">修改提醒</span>{taskReminder(task)}
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>{reminderLabel}</span>
                                <Switch aria-label={reminderLabel} checked={draftReminderEnabled} onChange={setDraftReminderEnabled} />
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                {draftReminderEnabled && <input type="time" aria-label="提醒时间" required value={draftReminderTime} onChange={e => setDraftReminderTime(e.target.value)} className={timeInput} />}
                                <button disabled={draftReminderEnabled && !draftReminderTime} onClick={async () => {
                                    if (await onUpdate({ reminderEnabled: draftReminderEnabled, reminderTime: draftReminderEnabled ? draftReminderTime : undefined })) setEditingReminder(false);
                                }} className={`px-3 py-2 text-xs font-bold ${theme.buttonPrimary}`}>{isProcessing ? '保存中…' : '保存'}</button>
                                <button onClick={() => setEditingReminder(false)} className={`px-3 py-2 text-xs font-bold ${theme.buttonGhost}`}>取消</button>
                            </div>
                        </div>
                    )}
                </div>

                {/* 奖惩（只读展示） */}
                <div className="flex items-center justify-between">
                    <span className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub}`}>奖惩</span>
                    <div className={`flex min-w-0 flex-wrap justify-end gap-x-2 break-all text-xs ${theme.text}`}>
                        <span>完成 +{task.rewardCoins}</span>
                        <span>漏做 -{task.penaltyCoins}</span>
                    </div>
                </div>
            </div>

            {/* 连胜 */}
            {task.type === 'recurring' && (
                <div className={`flex items-center justify-around p-4 rounded-xl ${themeMode === 'minimal' ? 'bg-slate-100/70' : themeMode === 'soft' ? 'bg-pink-50/60' : 'bg-slate-800'}`}>
                    <div className="text-center">
                        <div className={`flex items-center gap-1 justify-center ${theme.streakColor}`}>
                            <Fire size={18} weight="fill" />
                            <span className="text-2xl font-bold tabular-nums">{streak}</span>
                        </div>
                        <div className={`text-[10px] ${theme.textSub} mt-1`}>当前连胜</div>
                    </div>
                    <div className={`w-px h-10 ${themeMode === 'minimal' ? 'bg-slate-200' : 'bg-slate-700'}`} />
                    <div className="text-center">
                        <div className={`flex items-center gap-1 justify-center ${theme.streakColor}`}>
                            <Trophy size={18} weight="fill" />
                            <span className="text-2xl font-bold tabular-nums">{best}</span>
                        </div>
                        <div className={`text-[10px] ${theme.textSub} mt-1`}>最佳连胜</div>
                    </div>
                </div>
            )}

            {/* 30 天热力图 */}
            <div>
                <div className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} mb-2`}>最近 30 天</div>
                <div className="grid grid-cols-10 gap-1.5">
                    {recent30.map(d => {
                        const isDone = d.status === 'done';
                        const isMissed = d.status === 'missed';
                        const isSkipped = d.status === 'skipped';
                        const description = `${d.date} ${isDone ? '完成' : isMissed ? '漏做' : isSkipped ? '请假' : '未记录'}`;
                        return (
                            <div
                                key={d.date}
                                role="img" aria-label={description} title={description}
                                className={`aspect-square rounded-[4px] transition-transform hover:scale-125 ${isDone ? (themeMode === 'cyber' ? 'bg-cyan-500 shadow-[0_0_6px_rgba(34,211,238,0.5)]' : themeMode === 'soft' ? 'bg-pink-400 shadow-sm shadow-pink-200' : 'bg-indigo-500') : isMissed ? (themeMode === 'cyber' ? 'bg-rose-500/60' : themeMode === 'soft' ? 'bg-rose-300' : 'bg-rose-300') : isSkipped ? (themeMode === 'cyber' ? 'bg-slate-600' : themeMode === 'soft' ? 'bg-slate-200' : 'bg-slate-300') : (themeMode === 'cyber' ? 'bg-slate-800/80' : themeMode === 'soft' ? 'bg-pink-50' : 'bg-[#e2e8f0]')}`}
                            />
                        );
                    })}
                </div>
                <div className={`flex gap-3 mt-2 text-[10px] ${theme.textSub}`}>
                    <span className="flex items-center gap-1"><span className={`w-2 h-2 rounded-sm ${themeMode === 'cyber' ? 'bg-cyan-500' : themeMode === 'soft' ? 'bg-pink-400' : 'bg-indigo-500'}`} /> 完成</span>
                    <span className="flex items-center gap-1"><span className={`w-2 h-2 rounded-sm ${themeMode === 'cyber' ? 'bg-rose-500/60' : 'bg-rose-300'}`} /> 漏做</span>
                    <span className="flex items-center gap-1"><span className={`w-2 h-2 rounded-sm ${themeMode === 'cyber' ? 'bg-slate-600' : 'bg-slate-300'}`} /> 请假</span>
                </div>
            </div>

            {/* 结算记录 */}
            <div>
                <div className={`text-[10px] font-bold uppercase tracking-widest ${theme.textSub} mb-2`}>结算记录</div>
                <div className="space-y-2 max-h-48 overflow-y-auto no-scrollbar">
                    {recentSettlements.length === 0 && <div className={`text-xs ${theme.textSub} py-2`}>还没有记录</div>}
                    {recentSettlements.map(h => (
                        <div key={h.date} className={`flex items-center gap-2 py-1.5 px-2 rounded-lg ${themeMode === 'minimal' ? '' : 'bg-black/5'}`}>
                            {h.status === 'done' ? <CheckCircle size={14} className={theme.iconDone} weight="fill" /> :
                             h.status === 'missed' ? <XCircle size={14} className={theme.iconMissed} weight="fill" /> :
                             <SkipForward size={14} className={theme.iconSkipped} weight="fill" />}
                            <span className={`text-[10px] ${theme.textSub} font-mono`}>{h.date}</span>
                            <span className={`text-[10px] font-bold ${h.status === 'done' ? theme.coinColor : h.status === 'missed' ? theme.iconMissed : theme.textSub}`}>
                                {h.status === 'done' ? `+${task.rewardCoins}` : h.status === 'missed' ? `-${task.penaltyCoins}` : '0'}
                            </span>
                            {h.reaction && (
                                <span className={`text-[10px] ${theme.text} truncate flex-1`}>"{h.reaction}"</span>
                            )}
                        </div>
                    ))}
                </div>
            </div>

            {/* 操作 */}
            {!task.archived && (
                <div className="flex gap-2 pt-2">
                    <button disabled={editingDeadline || editingReminder || todayStatus === 'done' || todayStatus === 'skipped'} onClick={onSkip} className={`flex-1 py-2.5 text-xs font-bold ${theme.buttonGhost} flex items-center justify-center gap-1.5`}>
                        <SkipForward size={14} weight="bold" /> {todayStatus === 'done' ? '今日已完成' : todayStatus === 'skipped' ? '今日已请假' : '今天请假'}
                    </button>
                    <button disabled={editingDeadline || editingReminder} onClick={onArchive} className={`flex-1 py-2.5 text-xs font-bold ${theme.buttonDanger} flex items-center justify-center gap-1.5`}>
                        <ArchiveIcon size={14} weight="bold" /> 归档契约
                    </button>
                </div>
            )}
        </fieldset>
    );
};

export default LegacyScheduleTasks;
