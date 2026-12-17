/**
 * 事件驱动的日程修订引擎。
 *
 * 生活里的事会打乱计划：一通长电话、一场见面、群里聊出的约定、家园里发生的事……
 * 本模块让角色在这些事件后「顺手改一改今天接下来的安排」，让日程从静态计划表
 * 变成会呼吸的生活痕迹。
 *
 * 两种生成模式（char.scheduleConfig.revisionMode，默认 off）：
 *   - merged：单聊场景搭情绪评估的车——评估 prompt 末尾追加修订输出段，
 *     applyEmotionEvalRaw 落地时顺带解析，零额外 API 调用（本地 / instant 两路都覆盖）。
 *   - standalone：单聊也走独立轻量调用。
 *   群聊/通话/见面/家园没有情绪评估可搭，两种模式下都走 reviseScheduleForEvent() 独立调用。
 *
 * 硬规则：只修订「当前时刻之后」的时段（过去的不改）；修订次数不设上限；
 * reason 要求 LLM 用角色第一人称+性格口吻写。
 */
import { resolveAuxiliaryApi } from './apiSlots';
import type { APIConfig, CharacterProfile, DailySchedule, ScheduleRevision, ScheduleSlot } from '../types';
import { DB } from './db';
import { getDailyScheduleForChar } from './dailySchedule';
import { activeVoyageAt } from './voyage/lifeClock';
import { reviseVoyageStop, VoyageNeedsPlanning } from './voyage/life';
import { wallClockToTimestamp } from './timezone';
import { isScheduleFeatureOn } from './scheduleFeature';
import { planKey } from './scheduleVersion';
import { getScheduleWallClock } from './scheduleTime';
import { extractCompleteContent, safeFetchJson } from './safeApi';
import { MIN_FIXED_OUTPUT_TOKENS } from './outputLimit';
import { buildHomeSchedulePrompt, getHomeScheduleRooms, resolveHomeSchedulePlace, type HomeScheduleRoom } from './homeSchedule';

export type RevisionSource = ScheduleRevision['source'];

/** 修订落库后广播（日程 modal / 桌面小组件监听刷新） */
export const SCHEDULE_REVISED_EVENT = 'schedule-revised';

// ── 开关与工具 ──────────────────────────────────────────────

export function revisionModeOf(char: CharacterProfile): 'off' | 'merged' | 'standalone' {
    const m = char.scheduleConfig?.revisionMode;
    return m === 'merged' || m === 'standalone' ? m : 'off';
}

/** 修订功能是否可用：模式开了 + 日程功能本身开着 */
export function isRevisionEnabled(char: CharacterProfile): boolean {
    return revisionModeOf(char) !== 'off' && isScheduleFeatureOn(char);
}

export function revisionApiOf(config: APIConfig) {
    return resolveAuxiliaryApi(config.emotionApi, config);
}

/** 群聊防轰炸：同一角色 10 分钟内只修一次。返回 true = 本次可以修（并占用配额）。 */
export function claimGroupRevisionSlot(charId: string): boolean {
    const KEY = `sully_sched_rev_group_${charId}`;
    try {
        const last = parseInt(localStorage.getItem(KEY) || '0', 10);
        if (Date.now() - last < 10 * 60 * 1000) return false;
        localStorage.setItem(KEY, String(Date.now()));
        return true;
    } catch { return true; }
}

const nowHHMM = (char: CharacterProfile): string => {
    const d = getScheduleWallClock(char);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const fmtSlots = (slots: ScheduleSlot[]): string =>
    slots.map(s => `- ${s.startTime} ${s.emoji || ''} ${s.activity}${s.location ? `（${s.location}）` : ''}${s.description ? `（${s.description}）` : ''}${s.contractSourceId ? '（已确认约定，不可改动）' : ''}`).join('\n');


async function futureSchedule(char: CharacterProfile): Promise<DailySchedule | null> {
    const schedule = await getDailyScheduleForChar(char);
    if (!schedule?.generatedAt) return null;
    const now = nowHHMM(char);
    return schedule.slots.some(slot => !slot.contractSourceId && slot.startTime.padStart(5, '0') > now) ? schedule : null;
}

const revisionHomePrompt = (char: CharacterProfile): string => activeVoyageAt(char.id)
    ? '\n今天正在旅行。只可将将来的站点在预留弹性内顺延或跳过。若你确实想改日期、目的地、新地点或接驳，在 scheduleRevision（独立输出时在最外层）写 travelWish 给策划，changes 留空。等策划回信后由你确认，新安排生效前沿用原计划。'
    : buildHomeSchedulePrompt(getHomeScheduleRooms(char), 'changes 中每个 after');

// ── 修订载荷解析（merged 情绪 raw / standalone 独立 raw 共用） ──────

interface RevisionPayload {
    reason: string;
    travelWish?: string;
    changes: { type: 'modify' | 'add' | 'remove'; before?: ScheduleSlot; after?: ScheduleSlot }[];
}

const sanitizeSlot = (s: any, homeRooms?: readonly HomeScheduleRoom[]): ScheduleSlot | undefined => {
    if (!s || typeof s !== 'object' || typeof s.startTime !== 'string') return undefined;
    if (!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(s.startTime.trim())) return undefined;
    const out: ScheduleSlot = {
        startTime: s.startTime.trim().padStart(5, '0'),
        activity: (typeof s.activity === 'string' ? s.activity.trim() : '').slice(0, 20),
    };
    if (homeRooms && !out.activity) return undefined;
    if (typeof s.description === 'string' && s.description.trim()) out.description = s.description.trim().slice(0, 120);
    if (typeof s.emoji === 'string' && s.emoji.trim()) out.emoji = s.emoji.trim().slice(0, 4);
    if (typeof s.location === 'string' && s.location.trim()) out.location = s.location.trim().slice(0, 30);
    if (homeRooms?.length) {
        const place = resolveHomeSchedulePlace(homeRooms, s.homePosition, s.location);
        if (!place) return undefined;
        return { ...out, ...place };
    }
    return out;
};

/** 从任意对象里规整出修订载荷（changes 空 = 无有效修订 → null） */
function sanitizePayload(j: any, char: CharacterProfile): RevisionPayload | null {
    if (!j || typeof j !== 'object') return null;
    const rawChanges = Array.isArray(j.changes) ? j.changes : [];
    const homeRooms = activeVoyageAt(char.id) ? [] : getHomeScheduleRooms(char);
    const changes: RevisionPayload['changes'] = [];
    for (const c of rawChanges) {
        if (!c || typeof c !== 'object') continue;
        const type = c.type === 'add' || c.type === 'remove' || c.type === 'modify' ? c.type : null;
        if (!type) continue;
        const before = sanitizeSlot(c.before);
        const after = sanitizeSlot(c.after, homeRooms);
        if (type === 'modify' && before && after) changes.push({ type, before, after });
        else if (type === 'add' && after) changes.push({ type, after });
        else if (type === 'remove' && before) changes.push({ type, before });
        if (changes.length >= 5) break; // 单次修订最多 5 处，防模型大改
    }
    const travelWish = activeVoyageAt(char.id) && typeof j.travelWish === 'string' && j.travelWish.trim().length <= 600 && j.travelWish.trim();
    if (!travelWish && changes.length === 0) return null;
    const reason = (typeof j.reason === 'string' ? j.reason.trim() : '').slice(0, 120) || '临时有点变动';
    return { reason, changes, ...(travelWish && {travelWish}) };
}

// ── 应用落库（共用） ──────────────────────────────────────────

// 同角色修订串行化：群聊/通话/家园几乎同时触发时，避免读-改-写竞态互相覆盖
const revisionChains = new Map<string, Promise<boolean>>();

/**
 * 把修订载荷应用到今天的日程并落库。只动「当前时刻之后」的时段；
 * 应用成功（至少 1 处生效）返回 true，并广播 SCHEDULE_REVISED_EVENT。
 */
async function applyScheduleRevision(
    char: CharacterProfile, payload: RevisionPayload, expectedPlan: string,
    source: RevisionSource, sourceLabel?: string,
): Promise<boolean> {
    const prev = revisionChains.get(char.id);
    const run = (async () => {
        if (prev) await prev.catch(() => false); // 上一次错误由该次调用者处理
        return applyRevisionInner(char, payload, expectedPlan, source, sourceLabel);
    })();
    revisionChains.set(char.id, run);
    try {
        return await run;
    } finally {
        if (revisionChains.get(char.id) === run) revisionChains.delete(char.id);
    }
}

async function applyRevisionInner(
    char: CharacterProfile, payload: RevisionPayload, expectedPlan: string,
    source: RevisionSource, sourceLabel?: string,
): Promise<boolean> {
    const charId = char.id;
    const schedule = await futureSchedule(char);
    if (!schedule || planKey(schedule) !== expectedPlan) return false;
    const now = nowHHMM(char);
    if (schedule.voyage) {
        let letter = activeVoyageAt(char.id);
        if (!letter || letter.id !== schedule.voyage.letterId) return false;
        const {requestVoyageScheduleWish}=await import('./voyage/wishes');
        if (payload.travelWish) {
            await requestVoyageScheduleWish(letter,payload.travelWish,Date.now());
            return false;
        }
        let changed = false;
        for (const change of payload.changes) {
            const before = schedule.slots.find(slot => slot.voyageStopIndex !== undefined && slot.startTime === change.before?.startTime);
            if (!before || before.startTime <= now || change.type === 'add') continue;
            const after = change.after;
            if (change.type === 'modify' && (!after || after.activity !== before.activity || after.startTime === before.startTime)) continue;
            try {
                letter = await reviseVoyageStop(letter, before.voyageStopIndex!, change.type === 'remove' ? { skip: true } :
                    { scheduledAt: wallClockToTimestamp(schedule.date + 'T' + after!.startTime, schedule.voyage.timeZone) });
                changed = true;
            } catch (error) {
                if (error instanceof VoyageNeedsPlanning && after) await requestVoyageScheduleWish(letter,
                    '希望将'+schedule.date+'的「'+before.location+'」调到'+after.startTime+'，请核对接驳和之后的安排。',Date.now());
                else console.warn('[Voyage] 无法调整这一站', error instanceof Error ? error.message : '提交失败');
            }
        }
        return changed;
    }
    const slots = [...schedule.slots];
    const applied: RevisionPayload['changes'] = [];

    for (const c of payload.changes) {
        // 硬规则：过去的不改——涉及的时段（改前/改后）都必须在当前时刻之后
        if (c.before && c.before.startTime <= now) continue;
        if (c.after && c.after.startTime <= now) continue;
        const i = c.before ? slots.findIndex(s => s.startTime.padStart(5, '0') === c.before!.startTime) : -1;
        if (c.before && (i < 0 || slots[i].contractSourceId)) continue;
        if (c.after && slots.some((s, j) => j !== i && s.startTime.padStart(5, '0') === c.after!.startTime)) continue;
        if (c.type === 'modify' && c.after) {
            applied.push({ type: 'modify', before: slots[i], after: c.after });
            slots[i] = c.after;
        } else if (c.type === 'add' && c.after) {
            applied.push({ type: 'add', after: c.after });
            slots.push(c.after);
        } else if (c.type === 'remove') {
            applied.push({ type: 'remove', before: slots[i] });
            slots.splice(i, 1);
        }
    }
    if (applied.length === 0) return false;

    slots.sort((a, b) => a.startTime.padStart(5, '0').localeCompare(b.startTime.padStart(5, '0')));
    const revision: ScheduleRevision = {
        id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        at: Date.now(),
        source,
        sourceLabel,
        reason: payload.reason,
        changes: applied,
    };
    const updated: DailySchedule = {
        ...schedule,
        slots,
        revisions: [...(schedule.revisions || []), revision],
    };
    await DB.saveDailySchedule(updated, schedule);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(SCHEDULE_REVISED_EVENT, { detail: { charId, revisionId: revision.id, source } }));
    }
    return true;
}

// ── merged 模式：搭情绪评估的车 ──────────────────────────────

/**
 * merged 模式给情绪评估 prompt 追加的输出段。日程功能关 / 模式不是 merged /
 * 今天没日程 / 今天已经没有未来时段 → 返回 ''（评估 prompt 保持原样）。
 */
export async function buildScheduleRevisionSection(char: CharacterProfile): Promise<string> {
    try {
        if (revisionModeOf(char) !== 'merged' || !isRevisionEnabled(char)) return '';
        const schedule = await futureSchedule(char);
        if (!schedule) return '';
        const now = nowHHMM(char);
        return `

## 顺带任务：日程修订（可选输出）
「${char.name}」今天的日程（现在是 ${now}，**只能调整之后的时段**）：
${fmtSlots(schedule.slots)}
如果刚才的对话对 ta 今天**之后**的安排有实际影响（约了什么/取消了什么/心情变了想换个安排……），在上面的 JSON 里**额外**加一个 scheduleRevision 字段：
"scheduleRevision": { "plan": "${planKey(schedule)}", "reason": "以${char.name}第一人称、贴合 ta 性格口吻的一句话原因", "changes": [ { "type": "modify", "before": { "startTime": "原时段的startTime" }, "after": { "startTime": "HH:MM", "activity": "2-6字", "description": "一句话", "emoji": "一个emoji" } } ] }
plan 原样照抄。changes 里 type 可选 modify / add / remove：modify 给 before.startTime + 完整 after；add 只给 after；remove 只给 before.startTime。改动要克制（1~3 处），别整天重排。**对话没有实际影响就不要输出这个字段**（绝大多数闲聊都不影响日程）。${revisionHomePrompt(char)}`;
    } catch { return ''; }
}

/** 评估只传完整解析的顶层字段。过期回执和没有对应日程的提案都不落库。 */
export async function applyMergedRevision(proposal: unknown, char: CharacterProfile): Promise<void> {
    if (revisionModeOf(char) !== 'merged' || !isRevisionEnabled(char)) return;
    if (!proposal || typeof proposal !== 'object' || !('plan' in proposal) || typeof proposal.plan !== 'string') return;
    const payload = sanitizePayload(proposal, char);
    if (payload) await applyScheduleRevision(char, payload, proposal.plan, 'chat');
}

// ── 独立轻量调用（standalone 单聊 + 群聊/通话/见面/家园） ──────────

/**
 * 事件驱动的独立修订调用：小 prompt（当前日程 + 事件摘要）→ 输出 revision JSON → 落库。
 * 低频、成本可控。开关没开 / 没日程 / 没未来时段时静默返回 false。
 */
export async function reviseScheduleForEvent(args: {
    char: CharacterProfile;
    api: { baseUrl: string; apiKey: string; model: string };
    source: RevisionSource;
    sourceLabel?: string;
    /** 事件摘要（通话时长+纪念句 / 群聊片段 / 家园 narrative 节选…） */
    eventSummary: string;
}): Promise<boolean> {
    const { char, api, source, sourceLabel, eventSummary } = args;
    try {
        // 修订模式是总阀门：选「关闭」时所有来源（含家园）都不改日程
        if (!isRevisionEnabled(char)) return false;
        if (!api?.baseUrl || !eventSummary.trim()) return false;
        const schedule = await futureSchedule(char);
        if (!schedule) return false;
        const now = nowHHMM(char);

        const prompt = `你是「${char.name}」本人在心里快速盘算日程。${char.description ? `\n\n## 你是谁\n${char.description.slice(0, 400)}` : ''}

## 你今天的日程（现在是 ${now}，只能调整之后的时段）
${fmtSlots(schedule.slots)}

## 刚发生的事${sourceLabel ? `（${sourceLabel}）` : ''}
${eventSummary.slice(0, 1200)}

这件事会不会让你调整今天**之后**的安排？严格输出一个 JSON 对象（不要输出 JSON 之外的文字）：
{ "revise": true, "reason": "第一人称、贴合你性格口吻的一句话原因（如：临时和你打了电话，把下午的画稿往后挪了）", "changes": [ { "type": "modify", "before": { "startTime": "原时段startTime" }, "after": { "startTime": "HH:MM", "activity": "2-6字", "description": "一句话", "emoji": "一个emoji" } } ] }
type 可选 modify / add / remove：modify 给 before.startTime + 完整 after；add 只给 after；remove 只给 before.startTime。
规则：只动 ${now} 之后的时段；改动克制（1~3 处）；大多数小事其实不影响日程——不影响就输出 { "revise": false }。${revisionHomePrompt(char)}`;

        const data = await safeFetchJson(`${api.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST', __sullyFixedOutputLimit: true,
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${api.apiKey || 'sk-none'}` },
            body: JSON.stringify({
                model: api.model,
                messages: [{ role: 'user', content: prompt }],
                temperature: 0.6,
                max_tokens: MIN_FIXED_OUTPUT_TOKENS,
            }),
        }, 1, 0, { appName: '日程', charId: char.id, charName: char.name, purpose: '日程修订' });

        const raw = extractCompleteContent(data, true);
        if (!raw) return false;
        // 抠出第一个 JSON 对象
        let j: any = null;
        const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
        const cands = [fence?.[1], raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)].filter(Boolean) as string[];
        for (const c of cands) {
            try { j = JSON.parse(c); break; } catch { /* next */ }
            try { j = JSON.parse(c.replace(/,\s*([}\]])/g, '$1')); break; } catch { /* next */ }
        }
        if (!j || j.revise === false) return false;
        const payload = sanitizePayload(j.scheduleRevision && typeof j.scheduleRevision === 'object' ? j.scheduleRevision : j, char);
        if (!payload) return false;
        return await applyScheduleRevision(char, payload, planKey(schedule), source, sourceLabel);
    } catch (e) {
        console.warn('📅 [ScheduleRev] 独立修订失败:', (e as any)?.message);
        return false;
    }
}
