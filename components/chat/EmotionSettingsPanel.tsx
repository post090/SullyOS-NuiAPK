
import React, { useState, useEffect } from 'react';
import { CharacterProfile, CharacterBuff, PromptTemplate } from '../../types';
import { useOS } from '../../context/OSContext';
import { isScheduleFeatureOn } from '../../utils/scheduleGenerator';
import {
    EMOTION_PROMPT_PLACEHOLDERS,
    SCHEDULE_PROMPT_PLACEHOLDERS,
    EMOTION_PROMPT_RULES_SUMMARY,
    SCHEDULE_PROMPT_RULES_SUMMARY,
} from './ChatConstants';
import SegmentedControl from '../os/SegmentedControl';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { settingsMatch, SettingsChanged } from '../../utils/settingsEdit';
import ApiSlotEditor from '../settings/ApiSlotEditor';

interface EmotionSettingsPanelProps {
    char: CharacterProfile;
    onUpdateCharacter: (patch: Partial<CharacterProfile>, expected: Partial<CharacterProfile>) => Promise<void>;
}

const normalizeIntensity = (n: number | undefined | null): 1 | 2 | 3 => {
    const parsed = Number.isFinite(n) ? Math.round(Number(n)) : 2;
    if (parsed <= 1) return 1;
    if (parsed >= 3) return 3;
    return 2;
};

const INTENSITY_DOTS = (n: number | undefined | null) => {
    const safe = normalizeIntensity(n);
    return '●'.repeat(safe) + '○'.repeat(3 - safe);
};

// ── Prompt 模板 localStorage CRUD（全局共通） ──
const TEMPLATE_KEY = 'os_prompt_templates';
function loadTemplates(): PromptTemplate[] {
    const list = JSON.parse(localStorage.getItem(TEMPLATE_KEY) ?? '[]');
    if (!Array.isArray(list) || !list.every(t => t && typeof t.id === 'string' && typeof t.name === 'string' &&
        typeof t.content === 'string' && ['append', 'replace'].includes(t.mode) && ['emotion', 'schedule'].includes(t.type))) {
        throw new Error('模板格式有误');
    }
    return list;
}
const EmotionSettingsPanel: React.FC<EmotionSettingsPanelProps> = ({
    char, onUpdateCharacter
}) => {
    const { apiConfig, updateApiConfig, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [saving, setSaving] = useState(false);
    const [base, setBase] = useState(char);

    // ── Prompt 自定义 state ──
    const [promptTab, setPromptTab] = useState<'emotion' | 'schedule'>('emotion');
    const [showPromptEditor, setShowPromptEditor] = useState(false);
    const [showRules, setShowRules] = useState(false);
    const [emotionMode, setEmotionMode] = useState<'append' | 'replace'>(char.emotionPromptMode || 'append');
    const [emotionText, setEmotionText] = useState(char.emotionPromptCustom || '');
    const [scheduleMode, setScheduleMode] = useState<'append' | 'replace'>(char.schedulePromptMode || 'append');
    const [scheduleText, setScheduleText] = useState(char.schedulePromptCustom || '');
    const [templates, setTemplates] = useState<PromptTemplate[]>([]);
    const [badTemplates, setBadTemplates] = useState(false);
    const [showSaveTpl, setShowSaveTpl] = useState(false);
    const [newTplName, setNewTplName] = useState('');

    // Sync form state from character
    useEffect(() => {
        setBase(char);
        setShowSaveTpl(false);
        setNewTplName('');
        setEmotionMode(char.emotionPromptMode || 'append');
        setEmotionText(char.emotionPromptCustom || '');
        setScheduleMode(char.schedulePromptMode || 'append');
        setScheduleText(char.schedulePromptCustom || '');
    }, [char.id]);

    // 加载模板列表
    useEffect(() => {
        if (!showPromptEditor) return;
        try {
            setTemplates(loadTemplates());
            setBadTemplates(false);
        } catch { setBadTemplates(true); }
    }, [showPromptEditor]);

    // ── Prompt 自定义操作 ──
    const isEmotionTab = promptTab === 'emotion';
    const curMode = isEmotionTab ? emotionMode : scheduleMode;
    const curText = isEmotionTab ? emotionText : scheduleText;
    const curPlaceholders = isEmotionTab ? EMOTION_PROMPT_PLACEHOLDERS : SCHEDULE_PROMPT_PLACEHOLDERS;
    const curRules = isEmotionTab ? EMOTION_PROMPT_RULES_SUMMARY : SCHEDULE_PROMPT_RULES_SUMMARY;
    const hasCustom = !!(char.emotionPromptCustom?.trim() || char.schedulePromptCustom?.trim());
    const fields = (source: CharacterProfile) => isEmotionTab
        ? { emotionPromptMode: source.emotionPromptMode, emotionPromptCustom: source.emotionPromptCustom }
        : { schedulePromptMode: source.schedulePromptMode, schedulePromptCustom: source.schedulePromptCustom };
    const title = isEmotionTab ? '情绪' : '日程';
    const mode = isEmotionTab ? base.emotionPromptMode : base.schedulePromptMode;
    const text = isEmotionTab ? base.emotionPromptCustom : base.schedulePromptCustom;
    const dirty = curMode !== (mode ?? 'append') || curText !== (text ?? '');
    const changed = !settingsMatch(char, fields(base));
    const canReset = !!(curText || mode || text || curMode !== 'append' || changed);
    const putDraft = (value: string, nextMode: 'append' | 'replace') => {
        if (isEmotionTab) {
            setEmotionMode(nextMode);
            setEmotionText(value);
        } else {
            setScheduleMode(nextMode);
            setScheduleText(value);
        }
    };

    const handleSavePrompt = async (reset = false) => {
        if (reset && !await requestConfirm({
            title: '恢复默认' + title + '提示词？', message: '当前自定义内容将被清除，已存模板保留。', confirmText: '恢复默认',
        })) return;
        if (changed && !await requestConfirm({
            title: '保留当前草稿？', message: '将覆盖另一处保存的' + title + '提示词。', confirmText: '覆盖',
        })) return;
        const custom = reset ? undefined : curText.trim() || undefined;
        const nextMode = custom ? curMode : undefined;
        const patch = isEmotionTab ? { emotionPromptMode: nextMode, emotionPromptCustom: custom }
            : { schedulePromptMode: nextMode, schedulePromptCustom: custom };
        setSaving(true);
        try {
            await onUpdateCharacter(patch, fields(changed ? char : base));
            setBase(previous => ({ ...previous, ...patch }));
            putDraft(custom ?? '', nextMode ?? 'append');
            addToast(reset ? '已恢复默认提示词' : '提示词已保存', 'success');
        } catch (error) {
            addToast(error instanceof SettingsChanged ? error.message : '保存失败，草稿已保留', 'error');
        } finally { setSaving(false); }
    };

    const reloadDraft = async () => {
        if (dirty && !await requestConfirm({
            title: '载入最新' + title + '提示词？', message: '将替换当前草稿。', confirmText: '载入',
        })) return;
        setBase(previous => ({ ...previous, ...fields(char) }));
        putDraft((isEmotionTab ? char.emotionPromptCustom : char.schedulePromptCustom) ?? '',
            (isEmotionTab ? char.emotionPromptMode : char.schedulePromptMode) ?? 'append');
        setShowSaveTpl(false);
    };

    const changeTemplates = (change: (items: PromptTemplate[]) => PromptTemplate[]) => {
        try {
            const list = change(loadTemplates());
            localStorage.setItem(TEMPLATE_KEY, JSON.stringify(list));
            setTemplates(list);
            return true;
        } catch {
            addToast('模板未保存，请检查存储空间和模板文件', 'error');
            return false;
        }
    };

    const handleSaveAsTemplate = () => {
        if (!newTplName.trim() || !curText.trim()) return;
        if (!changeTemplates(list => [...list, { id: 'tpl-' + Date.now(), name: newTplName.trim(), type: promptTab, mode: curMode, content: curText }])) return;
        setNewTplName('');
        setShowSaveTpl(false);
    };

    const handleLoadTemplate = async (tpl: PromptTemplate) => {
        if (dirty && !await requestConfirm({
            title: '载入模板？', message: '当前草稿将被替换。', confirmText: '载入',
        })) return;
        putDraft(tpl.content, tpl.mode);
    };

    const handleDeleteTemplate = async (tpl: PromptTemplate) => {
        if (!await requestConfirm({
            title: '删除模板？', message: '将删除「' + tpl.name + '」，不影响已保存的提示词。', confirmText: '删除',
        })) return;
        changeTemplates(list => list.filter(t => t.id !== tpl.id));
    };

    const clearBuffs = async () => {
        if (!await requestConfirm({
            title: '清除当前情绪状态？', message: '已生成的日程会保留。', confirmText: '清除',
        })) return;
        try {
            await onUpdateCharacter({ activeBuffs: [], buffInjection: '' },
                { activeBuffs: char.activeBuffs, buffInjection: char.buffInjection });
            addToast('情绪状态已清除', 'info');
        } catch (error) { addToast(error instanceof SettingsChanged ? error.message : '清除失败，请重试', 'error'); }
    };

    const curTemplates = templates.filter(t => t.type === promptTab);

    const buffs: CharacterBuff[] = char.activeBuffs || [];
    const scheduleOn = isScheduleFeatureOn(char);

    return (
        <div className="space-y-4 pt-4 border-t border-slate-100 sully-chat-dialog-section">
            {/* ── 提示词自定义区块（API 设置上方） ── */}
            {confirmDialog}
                <div className="rounded-xl bg-slate-50 border border-slate-200/60 p-3 space-y-2.5">
                    <button type="button" disabled={saving} aria-expanded={showPromptEditor}
                        onClick={() => setShowPromptEditor(!showPromptEditor)}
                        className="w-full flex items-center justify-between text-left"
                    >
                        <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                            📝 提示词自定义
                            {hasCustom && <span className="text-[11px] bg-primary-fill/10 text-primary-text px-1.5 py-0.5 rounded-full">已自定义</span>}
                        </span>
                        <span className="text-[10px] text-slate-400">{showPromptEditor ? '收起 ▲' : '展开 ▼'}</span>
                    </button>

                    {showPromptEditor && (
                        <fieldset disabled={saving} aria-busy={saving} className="min-w-0 space-y-3">
                            <SegmentedControl aria-label="提示词类型" value={promptTab} onChange={tab => {
                                setPromptTab(tab);
                                setShowSaveTpl(false);
                                setNewTplName('');
                            }} options={[{ value: 'emotion', label: '情绪' }, { value: 'schedule', label: '日程' }]} />
                            <SegmentedControl aria-label="使用方式" value={curMode} onChange={isEmotionTab ? setEmotionMode : setScheduleMode}
                                options={[{ value: 'append', label: '追加' }, { value: 'replace', label: '完全替换' }]} />
                            {curMode === 'replace' && <p className="text-xs text-amber-700">替换后不再使用内置规则</p>}
                            {changed && <div role="status" className="flex items-center justify-between gap-2 text-xs text-amber-700">
                                <span>{title}提示词已在别处修改</span>
                                <button type="button" className="shrink-0 rounded-lg px-3 py-2 font-bold text-primary-text hover:bg-primary-fill/10" onClick={reloadDraft}>载入最新</button>
                            </div>}
                            {/* 默认规则参考 / 占位符列表（折叠） */}
                            <button
                                aria-expanded={showRules} onClick={() => setShowRules(!showRules)}
                                className="text-[10px] text-slate-500 underline"
                            >
                                {showRules ? '隐藏' : '查看'}{curMode === 'append' ? '默认规则概要' : '占位符列表'}
                            </button>
                            {showRules && (
                                <div className="text-[10px] text-slate-500 bg-white/70 rounded-lg p-2.5 border border-slate-100 whitespace-pre-line leading-relaxed max-h-40 overflow-y-auto">
                                    {curMode === 'append' ? curRules : curPlaceholders.map(p => `${p.key} — ${p.desc}`).join('\n')}
                                </div>
                            )}

                            {/* textarea */}
                            <textarea aria-label={title + '提示词'}
                                value={curText}
                                onChange={e => isEmotionTab ? setEmotionText(e.target.value) : setScheduleText(e.target.value)}
                                placeholder={curMode === 'append' ? '补充要求' : '完整提示词'}
                                className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-[11px] font-mono focus:outline-none focus:border-primary-text min-h-[100px] resize-y"
                            />

                            {/* 模板管理 */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs text-slate-500">{badTemplates ? '模板读取失败' : '共用模板'}</span>
                                    <button
                                        onClick={() => setShowSaveTpl(!showSaveTpl)}
                                        aria-expanded={showSaveTpl} disabled={badTemplates || !curText.trim()}
                                        className={`text-[10px] px-2 py-1 rounded-md font-bold ${curText.trim() ? 'bg-slate-100 text-slate-600' : 'bg-slate-50 text-slate-300'}`}
                                    >
                                        存为模板
                                    </button>
                                </div>
                                {showSaveTpl && !badTemplates && (
                                    <div className="flex gap-1.5">
                                        <input
                                            type="text"
                                            value={newTplName}
                                            onChange={e => setNewTplName(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                                    e.preventDefault();
                                                    handleSaveAsTemplate();
                                                }
                                            }}
                                            placeholder="模板名…"
                                            aria-label="模板名" className="min-w-0 flex-1 bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px]"
                                            autoFocus
                                        />
                                        <button type="button" onClick={handleSaveAsTemplate} disabled={!newTplName.trim() || !curText.trim()} className="shrink-0 disabled:opacity-50 px-3 py-2 bg-primary-fill text-on-primary hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary-text text-[10px] font-bold rounded-md">保存</button>
                                    </div>
                                )}
                                {!badTemplates && curTemplates.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {curTemplates.map(tpl => (
                                            <div key={tpl.id} className="flex max-w-full items-center bg-white border border-slate-200 rounded-md pl-2 pr-1 py-1 text-[10px]">
                                                <button onClick={() => handleLoadTemplate(tpl)} className="min-w-0 break-all py-1.5 text-slate-600 hover:text-primary-text">
                                                    {tpl.name}
                                                    <span className="text-slate-300 ml-1">{tpl.mode === 'append' ? '⊕' : '⟲'}</span>
                                                </button>
                                                <button type="button" aria-label={'删除模板 ' + tpl.name} onClick={() => handleDeleteTemplate(tpl)} className="ml-1 shrink-0 rounded-md w-8 h-8 text-base text-slate-500 hover:text-rose-600 hover:bg-rose-50">×</button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* 操作按钮 */}
                            <div className="flex items-center gap-2">
                                <button
                                    onClick={() => void handleSavePrompt(!curText.trim())}
                                    disabled={!dirty || (!curText.trim() && (!text || changed))}
                                    className="flex-1 py-2 bg-primary-fill text-on-primary hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary-text text-[11px] font-bold rounded-lg disabled:opacity-50"
                                >
                                    {saving ? '保存中…' : changed && dirty ? '保留草稿并覆盖' : '保存到角色'}
                                </button>
                                <button
                                    onClick={() => void handleSavePrompt(true)}
                                    disabled={!canReset || changed}
                                    className={`px-3 py-2 text-[11px] font-bold rounded-lg ${canReset && !changed ? 'text-rose-600 bg-rose-50 hover:bg-rose-100' : 'text-slate-300 bg-slate-50'}`}
                                >
                                    恢复默认
                                </button>
                            </div>
                        </fieldset>
                    )}
                </div>

            {/* ── 原 API 设置 ── */}
            <div>
                <div className="text-xs font-bold text-slate-700 mb-1 sully-chat-dialog-section-title">🎭 情绪 / 意识流 API</div>
            </div>

            {!scheduleOn && (
                <div className="text-xs leading-relaxed text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg px-3 py-2 sully-chat-dialog-callout">
                    日程与情绪已关闭
                </div>
            )}

            <ApiSlotEditor
                slotName="情绪副API"
                value={apiConfig.emotionApi}
                onCommit={async (next) => {
                    updateApiConfig({ emotionApi: next });
                    if (scheduleOn && !char.emotionConfig?.enabled) {
                        await onUpdateCharacter({ emotionConfig: { ...char.emotionConfig, enabled: true } },
                            { emotionConfig: char.emotionConfig, scheduleFeatureEnabled: char.scheduleFeatureEnabled, scheduleStyle: char.scheduleStyle });
                    }
                }}
                followButtonLabel="清空并回退主 API"
                globalScopeNotice="所有角色共用"
                helperText="留空时使用主对话 API"
                meta={{ appId: 'chat', appName: '消息', charId: char.id, charName: char.name }}
            />

            {/* Current buffs */}
            {buffs.length > 0 ? (
                <div>
                    <div className="flex items-center justify-between mb-2">
                        <label className="text-xs font-bold text-slate-500 uppercase tracking-widest pl-1 sully-chat-dialog-label">当前情绪状态</label>
                        <button type="button" onClick={clearBuffs} className="relative before:absolute before:-inset-y-3 before:-left-3 before:-right-1.5 before:content-[''] text-xs text-slate-500 hover:text-red-600 transition-colors sully-chat-dialog-action">清除</button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {buffs.map(buff => (
                            <div
                                key={buff.id}
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-bold sully-chat-dialog-item"
                                style={{
                                    backgroundColor: buff.color ? buff.color + '22' : '#fdf2f8',
                                    color: buff.color || '#db2777',
                                    border: `1px solid ${buff.color ? buff.color + '55' : '#fbcfe8'}`,
                                }}
                            >
                                {buff.emoji && <span className="sully-chat-dialog-icon">{buff.emoji}</span>}
                                <span>{buff.label}</span>
                                <span className="opacity-60">{INTENSITY_DOTS(buff.intensity)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            ) : scheduleOn ? (
                <div className="text-xs text-slate-500 text-center py-2 sully-chat-dialog-note">
                    暂无情绪状态
                </div>
            ) : null}
        </div>
    );
};

export default React.memo(EmotionSettingsPanel);
