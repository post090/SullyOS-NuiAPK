import { APIConfig, CharacterProfile, TaskV2, TaskHistoryEntry, UserProfile } from '../types';
import { createTaskOnce, readTask, saveTaskEvents, writeTask, type TaskEvent, type TaskProposal } from './taskSettlementStore';
import { DB } from './db';
import { SESSION_SPACE_ID } from './userSpaces';
import { ContextBuilder } from './context';
import { injectMemoryPalace } from './memoryPalace/pipeline';
import { extractContent, safeResponseJson } from './safeApi';
import { MIN_FIXED_OUTPUT_TOKENS } from './outputLimit';
import { resilientFetch } from './resilientFetch';
import {
    addDays, fromLocalDateStr, isScheduledDay, toLocalDateStr, taskReminderError,
    settleDecision,
    archiveDecision,
    applySettlement,
    markDone as markDonePure,
    markSkipped as markSkippedPure,
    archiveTask,
    computeCurrentStreak,
    computeSettlementAmount,
} from './taskScheduler';
import { notifyRoleEvent } from './runtime/roleEventNotification';
import {
    buildTaskPrompt,
    pickSceneForMissedEntry,
    pickSceneForComplete,
    TaskPromptContext,
} from './taskPrompts';

/** 结算结果 —— 上层用于 toast / UI 更新。 */
export interface SettlementResult {
    taskId: string;
    /** 应用后的最新任务（已落库） */
    updatedTask: TaskV2;
    /** 这次结算 / 归档产生的新 history 条目（含 LLM 台词） */
    newEntries: TaskHistoryEntry[];
    /** 这次产生的虚拟币流水（正为奖、负为扣），上层可选地累加 toast */
    coinDelta: number;
    /** 这次有没有归档 */
    archived: boolean;
    archiveReason?: 'completed' | 'expired' | 'manual';
}

/** 单次调 LLM 生成一句话台词。失败返回空串不阻塞流程。 */
async function generateSupervisorReaction(
    char: CharacterProfile,
    user: UserProfile,
    apiConfig: APIConfig,
    ctx: TaskPromptContext,
): Promise<string> {
    if (!apiConfig.apiKey) return '';
    try {
        const supervisor = { ...char, memoryPalaceInjection: '', roomPlatesInjection: '' };
        await injectMemoryPalace(supervisor, undefined, ctx.task.title);
        const baseContext = await ContextBuilder.buildCoreContext(supervisor, user, undefined, undefined, undefined, { worldbookScene: 'apps.timeContract' });
        const userPrompt = buildTaskPrompt(ctx);
        const response = await resilientFetch(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiConfig.apiKey}` },
            body: JSON.stringify({
                model: apiConfig.model,
                messages: [
                    { role: 'system', content: baseContext },
                    { role: 'user', content: userPrompt },
                ],
                temperature: 0.9,
                max_tokens: MIN_FIXED_OUTPUT_TOKENS,
            }),
        }, { timeoutMs: 120_000, retries: 1 });
        if (!response.ok) return '';
        const data = await safeResponseJson(response, undefined, { fixedOutputLimit: true });
        let text = extractContent(data);
        if (!text) return '';
        // 去掉首尾引号 + 括号说明 + 舞台指示
        text = text.replace(/^["'"「『]+|["'"」』]+$/g, '');
        text = text.replace(/[（(][^）)]{0,40}[）)]/g, '').trim();
        // 过滤 prompt 指令泄漏：弱模型会把约束文本本身当输出回吐
        // （如"≤30字""一句话（≤30字）""不超过30字""30 characters"），塞进聊天会显示成乱码
        if (/(?:不超过|≤\s*\d|\d+\s*(?:字|characters?|chars?)|一句话|常用语言|不要有引号|舞台指示|输出要求|must use|one sentence|no quotes)/i.test(text)) {
            return '';
        }
        // 截断到 60 字（prompt 要求 30 字，留点宽容度）
        if (text.length > 60) text = text.slice(0, 60);
        return text;
    } catch (err) {
        console.warn('[TaskSettlement] LLM reaction failed:', err);
        return '';
    }
}

function unchanged(task: TaskV2): SettlementResult {
    return { taskId: task.id, updatedTask: task, newEntries: [], coinDelta: 0, archived: false };
}

function canMark(task: TaskV2, day: string, allowSkipped: boolean) {
    if (task.archived || (task.lastSettledDate && task.lastSettledDate > day)) return false;
    if (task.history.some(h => h.date > day)) return false;
    if (task.type === 'oneshot' && task.history.some(h => h.status !== 'skipped')) return false;
    const entry = task.history.find(h => h.date === day);
    if (entry) return allowSkipped && entry.status === 'skipped';
    return task.lastSettledDate !== day;
}

// 今天的手动操作不能把尚未结算的计划日划到水位之前。
function markToday(task: TaskV2, now: Date, mark: typeof markDonePure) {
    const updated = mark(task, now);
    if (settleDecision(task, now).length) updated.lastSettledDate = task.lastSettledDate;
    return updated;
}

function consecutiveMisses(task: TaskV2, day: string) {
    const history = new Map(task.history.map(h => [h.date, h.status]));
    let cursor = fromLocalDateStr(day);
    let count = 0;
    for (let i = 0; i < 30; i++, cursor = addDays(cursor, -1)) {
        const status = history.get(toLocalDateStr(cursor));
        if (status === 'missed') count++;
        else if (status === 'done' || (!status && isScheduledDay(task, cursor))) break;
    }
    return count;
}

const running = new Map<string, Promise<SettlementResult>>();

async function settle(...args: Parameters<typeof settleCurrent>): Promise<SettlementResult> {
    const [task, , , , now, action] = args;
    const key = JSON.stringify([SESSION_SPACE_ID, task.id, task.createdAt, toLocalDateStr(now), action]);
    const previous = running.get(key);
    if (previous) return unchanged((await previous).updatedTask);
    const run = async (): Promise<SettlementResult> => {
        if (typeof navigator !== 'undefined' && navigator.locks) {
            return await navigator.locks.request('sully-task:' + key, () => settleCurrent(...args));
        }
        return settleCurrent(...args);
    };
    const result = run();
    running.set(key, result);
    try { return await result; }
    finally { running.delete(key); }
}

async function settleCurrent(
    input: TaskV2,
    characters: CharacterProfile[],
    user: UserProfile,
    apiConfig: APIConfig,
    now: Date,
    mode: 'done' | 'automatic',
): Promise<SettlementResult> {
    const task = await readTask(input.id);
    if (task.archived || input.archived || task.supervisorId !== input.supervisorId || task.createdAt !== input.createdAt) {
        return unchanged(task);
    }
    const supervisor = characters.find(c => c.id === task.supervisorId);
    const today = toLocalDateStr(now);
    const events: TaskEvent[] = [];
    const newEntries: TaskHistoryEntry[] = [];
    let working = task;

    async function record(day: string, scene: TaskPromptContext['scene'], amount: number, label: string, streak: number, consecutiveMissed?: number) {
        const entry = working.history.find(h => h.date === day)!;
        newEntries.push(entry);
        const event: TaskEvent = {
            id: `task/${task.id}/${task.type === 'oneshot' ? 'once' : day}`,
            amount,
            note: `契约"${task.title}" - ${label}`,
        };
        events.push(event);
        if (!supervisor) return;
        const reaction = await generateSupervisorReaction(supervisor, user, apiConfig, {
            userName: user.name, task, supervisorName: supervisor.name, scene, streak, consecutiveMissed,
        });
        if (reaction) entry.reaction = reaction;
        const sceneLabel = sceneLabelByScene(scene);
        event.message = {
            charId: supervisor.id,
            content: `[系统: ${sceneLabel} | 契约"${task.title}" | 监督人 ${supervisor.name}: ${reaction}]`,
            metadata: {
                source: 'task-event', taskKind: scene, taskTitle: task.title,
                supervisorName: supervisor.name, supervisorAvatar: supervisor.avatar, userName: user.name,
                sceneLabel, reaction, coinDelta: amount,
            },
        };
    }

    if (mode === 'done') {
        // 已看到请假状态后可主动改为完成。旧窗口的打卡不能覆盖刚提交的请假。
        const sawSkip = input.history.some(h => h.date === today && h.status === 'skipped');
        if (!canMark(input, today, true) || !canMark(task, today, sawSkip)) return unchanged(task);
        working = markToday(task, now, markDonePure);
        const streak = computeCurrentStreak(working, now);
        const scene = task.type === 'oneshot' ? 'oneshot_complete' : pickSceneForComplete(streak);
        await record(today, scene, task.rewardCoins, '完成', streak);
        if (task.type === 'oneshot') working = archiveTask(working, 'completed');
    } else {
        const archive = archiveDecision(task, now);
        if (archive.shouldArchive) {
            if (archive.missedEntry && !task.history.some(h => h.status === 'missed')) {
                if (!supervisor) return unchanged(task);
                working = applySettlement(task, [archive.missedEntry]);
                await record(archive.missedEntry.date, 'oneshot_expired', -task.penaltyCoins, '超期失效', 0, 1);
            }
            working = archiveTask(working, 'expired');
        } else if (supervisor) {
            const missed = settleDecision(task, now);
            working = applySettlement(task, missed);
            for (const { date } of missed) {
                const entry = { date, status: 'missed' } as const;
                const count = consecutiveMisses(working, date);
                const scene = pickSceneForMissedEntry(task, entry, count, now);
                await record(date, scene, computeSettlementAmount(working, entry), `漏做 ${date}`, computeCurrentStreak(task, now), count);
            }
        }
    }

    if (working === task) return unchanged(task);
    const result = await writeTask(async tx => {
        const current = await readTask(task.id, tx);
        // 提醒编辑不改变奖惩，保留事务里读到的新设置。
        const { reminderTime, reminderEnabled, ...latest } = current;
        const { reminderTime: _time, reminderEnabled: _enabled, ...prepared } = task;
        if (JSON.stringify(latest) !== JSON.stringify(prepared)) return unchanged(current);
        working = { ...working, reminderTime, reminderEnabled };
        await saveTaskEvents(tx, working, events, now);
        return {
            taskId: task.id,
            updatedTask: working,
            newEntries,
            coinDelta: events.reduce((sum, event) => sum + event.amount, 0),
            archived: working.archived,
            archiveReason: working.archiveReason,
        };
    });
    if (supervisor && (result.newEntries.length || result.archived)) {
        void notifyRoleEvent({
            charName: supervisor.name, kind: 'task', name: task.title,
            tag: events[0]?.id ?? `task/${task.id}/archive`, route: `task:${task.id}`,
        }).catch(() => {});
    }
    return result;
}

export function runSettlementForTask(
    task: TaskV2, characters: CharacterProfile[], user: UserProfile, apiConfig: APIConfig, now = new Date(),
): Promise<SettlementResult> {
    return settle(task, characters, user, apiConfig, now, 'automatic');
}

export function markTaskDone(
    task: TaskV2, characters: CharacterProfile[], user: UserProfile, apiConfig: APIConfig, now = new Date(),
): Promise<SettlementResult> {
    return settle(task, characters, user, apiConfig, now, 'done');
}

export function skipToday(task: TaskV2, now = new Date()): Promise<TaskV2> {
    return writeTask(async tx => {
        const current = await readTask(task.id, tx);
        if (current.createdAt !== task.createdAt || current.supervisorId !== task.supervisorId) throw new Error('契约已变化，请重新打开');
        if (!canMark(current, toLocalDateStr(now), false)) return current;
        const updated = markToday(current, now, markSkippedPure);
        tx.objectStore('tasks_v2').put(updated);
        return updated;
    });
}

export function archiveTaskManual(task: TaskV2): Promise<TaskV2> {
    return writeTask(async tx => {
        const current = await readTask(task.id, tx);
        if (current.createdAt !== task.createdAt || current.supervisorId !== task.supervisorId) throw new Error('契约已变化，请重新打开');
        if (current.archived) return current;
        const updated = archiveTask(current, 'manual');
        tx.objectStore('tasks_v2').put(updated);
        return updated;
    });
}

export function updateTaskSettings(
    task: TaskV2,
    patch: Partial<Pick<TaskV2, 'deadline' | 'reminderEnabled' | 'reminderTime'>>,
): Promise<TaskV2> {
    return writeTask(async tx => {
        const current = await readTask(task.id, tx);
        if (current.archived || current.createdAt !== task.createdAt) throw new Error('契约已变化，请重新打开');
        const updated = { ...current };
        if ('deadline' in patch) updated.deadline = patch.deadline;
        if (patch.reminderEnabled !== undefined) {
            updated.reminderEnabled = patch.reminderEnabled;
            updated.reminderTime = patch.reminderTime;
        }
        const problem = taskReminderError(updated);
        if (problem) throw new Error(problem);
        tx.objectStore('tasks_v2').put(updated);
        return updated;
    });
}

export function createTask(
    task: TaskV2,
    userName: string,
    supervisorName?: string,
    supervisorAvatar?: string,
    proposal?: TaskProposal,
): Promise<TaskV2> {
    const typeText = task.type === 'oneshot'
        ? `一次性契约，截止 ${task.deadline || '未指定'}`
        : `频率 ${task.frequency || 'daily'}${task.reminderEnabled && task.reminderTime ? `，提醒 ${task.reminderTime}` : ''}`;
    return createTaskOnce(task, {
        id: `task/${task.id}/created`, amount: 0, note: '',
        message: {
            charId: task.supervisorId,
            content: `[系统: 新契约已建立 | "${task.title}" | 监督人 ${supervisorName || '？'} 监督 ${userName} | ${typeText} | 奖励 +${task.rewardCoins} / 漏做 -${task.penaltyCoins}]`,
            metadata: {
                source: 'task-event', taskKind: 'created', taskTitle: task.title,
                supervisorName: supervisorName || '', supervisorAvatar, userName,
                sceneLabel: '新契约已建立', reaction: '', coinDelta: 0, typeText,
                rewardCoins: task.rewardCoins, penaltyCoins: task.penaltyCoins,
            },
        },
    }, proposal);
}

/**
 * 按标题关键词模糊查找某角色监督的未归档任务。
 * - 完全相等优先
 * - 否则按 includes 子串匹配
 * - 多条匹配返回 null（调用方应让角色反问"是 X 还是 Y？"）
 * - 零匹配返回 null
 */
export async function findTaskByTitle(
    supervisorId: string,
    keyword: string,
): Promise<TaskV2 | null> {
    const all = await DB.getAllTaskV2();
    const candidates = all.filter(t => !t.archived && t.supervisorId === supervisorId);
    const k = keyword.trim();
    if (!k) return null;
    // 1. 完全相等
    const exact = candidates.find(t => t.title === k);
    if (exact) return exact;
    // 2. 子串包含
    const substring = candidates.filter(t => t.title.includes(k) || k.includes(t.title));
    if (substring.length === 1) return substring[0];
    return null;
}

/**
 * 跑全量任务的日检查（漏结算 + 超期归档）。
 * 由 Launcher 启动钩子 / ScheduleApp 进入时调。
 *
 * @returns 所有产生了变化的任务结果（无变化的任务不进数组）
 */
export async function runDailyCheck(
    characters: CharacterProfile[],
    user: UserProfile,
    apiConfig: APIConfig,
    now: Date = new Date(),
): Promise<SettlementResult[]> {
    const tasks = await DB.getAllTaskV2();
    const failures: unknown[] = [];
    const results: SettlementResult[] = [];
    for (const task of tasks) {
        if (task.archived) continue;
        try {
            const r = await runSettlementForTask(task, characters, user, apiConfig, now);
            if (r.newEntries.length || r.archived) results.push(r);
        } catch (error) {
            failures.push(error);
        }
    }
    if (failures.length) throw new AggregateError(failures, '部分契约未能结算');
    return results;
}

function sceneLabelByScene(scene: TaskPromptContext['scene']): string {
    switch (scene) {
        case 'complete': return '契约打卡完成';
        case 'milestone': return '契约连胜里程碑';
        case 'missed': return '契约漏做';
        case 'missed_streak': return '契约连续漏做';
        case 'reminder': return '契约到点提醒';
        case 'oneshot_expired': return '一次性契约超期失效';
        case 'oneshot_complete': return '一次性契约完成';
        default: return '契约';
    }
}
