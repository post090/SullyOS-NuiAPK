import {slotFromPreset} from './apiSlots';
import {presetMatchesConfig} from './apiPresetSwitch';
/**
 * API 站点视图层 —— 官方平铺预设 (os_api_presets) 之上的"纯派生"分组视图。
 *
 * 设计约束（用户明确要求）：
 *   - 底层数据永远是官方格式 ApiPreset[]，导出备份 / 导回官方版零障碍
 *   - 站名是预设的可选字段，旧版忽略。分组用的凭据组合只在内存中计算
 *   - 新界面主导：站点/模型的增删改都在站点视图完成，底层自动生成/删除官方预设
 *
 * 分组规则：baseUrl + apiKey 相同 → 同一站。
 * 站名推断：预设名去掉「（xxx）/(xxx)」尾缀后取组内最常见前缀（用户命名习惯本来就是「站名（模型）」）。
 */
import type { ApiPreset, APIConfig } from '../types';

// ─── 类型 ───────────────────────────────────────────────────

export interface StationModel {
    presetId: string;   // 对应官方预设 id
    model: string;      // 真实模型 id（发请求用）
    label: string;      // 展示名（从预设名提取的括号内容，或裸 model id）
    stream: boolean;
    temperature: number;
}

export interface Station {
    key: string;        // 稳定键 = baseUrl|apiKey
    name: string;       // 展示名（改名优先，否则自动推断）
    baseUrl: string;
    apiKey: string;
    models: StationModel[];
}

type StationMeta = Record<string, { name?: string }>;

const META_KEY = 'os_api_station_meta';

/** 旧站名表以地址和 Key 为索引。预设写入成功后，才移走找得到归属的旧条目。 */
export function restoreStationNames(presets: ApiPreset[]) {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return { presets };
    let meta: StationMeta;
    try {
        meta = JSON.parse(raw);
    } catch {
        return { presets };
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { presets };
    const remaining = { ...meta };
    const next = presets.map(preset => {
        const key = stationKey(preset.config.baseUrl, preset.config.apiKey);
        const name = meta[key]?.name;
        if (typeof name !== 'string' || !name.trim()) return preset;
        delete remaining[key];
        return preset.stationName ? preset : { ...preset, stationName: name.trim() };
    });
    return {
        presets: next,
        finish: () => {
            if (localStorage.getItem(META_KEY) !== raw) return;
            if (Object.keys(remaining).length) localStorage.setItem(META_KEY, JSON.stringify(remaining));
            else localStorage.removeItem(META_KEY);
        },
    };
}

// ─── 派生逻辑 ───────────────────────────────────────────────

export const stationKey = (baseUrl: string, apiKey: string): string =>
    `${(baseUrl || '').trim().replace(/\/+$/, '')}|${(apiKey || '').trim()}`;

// 「站名（别名）」→ { prefix: '站名', label: '别名' }；没有括号 → label 空
// 仅用于兼容旧备份（没有 ApiPreset.label 字段时从 name 解析）。
// 别名含括号时此正则会截断，新数据走 ApiPreset.label 字段不再依赖它。
const splitPresetName = (name: string): { prefix: string; label: string } => {
    const m = name.match(/^(.*?)[（(]([^（()）]+)[)）]\s*$/);
    if (m) return { prefix: m[1].trim(), label: m[2].trim() };
    return { prefix: name.trim(), label: '' };
};

// 组内取出现最多的前缀当站名；全都不一样就用第一个
const inferStationName = (presetNames: string[]): string => {
    const count = new Map<string, number>();
    for (const n of presetNames) {
        const { prefix } = splitPresetName(n);
        if (!prefix) continue;
        count.set(prefix, (count.get(prefix) || 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [prefix, c] of count) {
        if (c > bestCount) { best = prefix; bestCount = c; }
    }
    return best || presetNames[0] || '未命名站点';
};

/** 官方预设 → 站点视图。保持预设首次出现顺序。 */
export const deriveStations = (presets: ApiPreset[], meta?: StationMeta): Station[] => {
    const map = new Map<string, { presets: ApiPreset[] }>();
    for (const p of presets) {
        const key = stationKey(p.config.baseUrl, p.config.apiKey);
        if (!map.has(key)) map.set(key, { presets: [] });
        map.get(key)!.presets.push(p);
    }
    const stations: Station[] = [];
    for (const [key, { presets: group }] of map) {
        const names = group.map(p => p.name);
        const name = group.find(p => p.stationName)?.stationName || meta?.[key]?.name || inferStationName(names);
        stations.push({
            key,
            name,
            baseUrl: group[0].config.baseUrl,
            apiKey: group[0].config.apiKey,
            models: group.map(p => {
                // 新数据：p.label 字段直接存了别名，不再依赖 name 解析
                // 旧数据：从 name 的括号里解析（别名含括号会截断，但旧数据已那样了，保持现状）
                const parsedLabel = splitPresetName(p.name).label;
                const label = p.label ?? (parsedLabel || p.config.model);
                return {
                    presetId: p.id,
                    model: p.config.model,
                    label,
                    stream: p.config.stream === true,
                    temperature: typeof p.config.temperature === 'number' ? p.config.temperature : 0.85,
                };
            }),
        });
    }
    return stations;
};

/** 当前 apiConfig 命中的站（按 URL+KEY 匹配） */
export const findActiveStation = (stations: Station[], config: APIConfig): Station | undefined =>
    stations.find(s => s.key === stationKey(config.baseUrl, config.apiKey));

/** 新模型的官方预设命名：「站名（标签）」，跟用户既有命名习惯保持一致 */
export const presetNameFor = (stationName: string, modelLabel: string): string =>
    `${stationName}（${modelLabel}）`;

// ─── 悬浮球配置（也是附加 key，官方版无视）──────────────────

export interface FloatBallConfig {
    enabled: boolean;
    size: number;        // 直径 px
    opacity: number;     // 0.2 ~ 1
    color: string;       // 'auto' = 跟随主题色，否则 hex
    side: 'left' | 'right';   // 旧版吸边位置（仅作为没有 x/y 时的初始位兑底）
    yPct: number;        // 旧版垂直百分比（同上）
    x?: number;          // 自由摆放像素位（相对 PhoneShell 内容区，同音乐球）
    y?: number;
}

export const DEFAULT_FLOATBALL: FloatBallConfig = {
    enabled: false,
    size: 44,
    opacity: 0.85,
    color: 'auto',
    side: 'right',
    yPct: 55,
};

const BALL_KEY = 'os_api_floatball';
export const FLOATBALL_EVENT = 'sully-floatball-config';

export const loadFloatBallConfig = (): FloatBallConfig => {
    try {
        const raw = localStorage.getItem(BALL_KEY);
        return raw ? { ...DEFAULT_FLOATBALL, ...JSON.parse(raw) } : { ...DEFAULT_FLOATBALL };
    } catch { return { ...DEFAULT_FLOATBALL }; }
};

export const saveFloatBallConfig = (config: Partial<FloatBallConfig>): FloatBallConfig => {
    const next = { ...loadFloatBallConfig(), ...config };
    try { localStorage.setItem(BALL_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    // 悬浮球组件挂在 PhoneShell、设置页挂在 Settings，跨组件用事件同步
    try { window.dispatchEvent(new CustomEvent(FLOATBALL_EVENT, { detail: next })); } catch { /* ignore */ }
    return next;
};

export function stationSelection(station:Station, presets:ApiPreset[], config:APIConfig, id?:string) {
    const selected = id ? station.models.find(m=>m.presetId===id)
        : station.models.find(m=>m.presetId===config.presetId)
          ?? station.models.find(m=>m.model===config.model)
          ?? station.models[0];
    const preset = presets.find(p=>p.id===selected?.presetId);
    if (!preset || !selected) return;
    const slot=slotFromPreset(preset);
    return {model:selected, patch:{...slot,maxTokens:slot.maxTokens,stream:selected.stream,temperature:selected.temperature}};
}

export function currentStationModel(station:Station|undefined, presets:ApiPreset[], config:APIConfig) {
    const matches=presets.filter(p=>presetMatchesConfig(p,config));
    const id=config.presetId ?? (matches.length===1 ? matches[0].id : undefined);
    return station?.models.find(m=>m.presetId===id);
}
