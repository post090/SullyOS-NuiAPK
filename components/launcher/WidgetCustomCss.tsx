/**
 * 桌面组件的自定义 CSS：桌面上挂样式的 LauncherWidgetCssStyle，和组件库面板里的编辑器 LauncherWidgetCssEditor。
 * 作用域、可用选择器和校验在 utils/launcherWidgetCss.ts。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { trackEvent } from '../../utils/analytics';
import { usePickDraft } from '../../utils/elementPickSession';
import { runCssRenderabilityCheck } from '../../utils/scopedCss';
import { LAUNCHER_WIDGET_CSS_SELECTOR_GROUPS, LAUNCHER_WIDGET_CSS_SCOPE_HINT, validateLauncherWidgetCss } from '../../utils/launcherWidgetCss';
import CssCodeEditor from '../chat/CssCodeEditor';

const storedCss = (value: unknown): string => (typeof value === 'string' ? value : '');

/** 读 theme.launcherWidgetCss，校验通过才输出 <style>。主题可能来自别人分享的外观预设，没经过编辑器，所以这里每次都校验。 */
export function LauncherWidgetCssStyle(): JSX.Element | null {
    const { theme } = useOS();
    const css = storedCss(theme.launcherWidgetCss);
    const valid = useMemo(() => css.trim() !== '' && validateLauncherWidgetCss(css).isValid, [css]);
    return valid ? <style>{css}</style> : null;
}

/** 组件库面板里的「组件样式」编辑器：保存前校验并做一次浏览器渲染检查，清空已保存的内容要确认。 */
export function LauncherWidgetCssEditor({ onState }: { onState?: (state:'clean'|'dirty'|'busy')=>void }) {
    const { theme, commitTheme, addToast } = useOS();
    const saved = storedCss(theme.launcherWidgetCss);
    const picked = usePickDraft('widget-css', (): string => draft);
    const [draft, setDraft] = useState(picked ?? saved);
    // 在 Modal 里，确认框要挂到 body 上（docs/destructive-confirmations.md）
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const validation = useMemo(() => validateLauncherWidgetCss(draft), [draft]);
    const [selectorsOpen, setSelectorsOpen] = useState(false);

    const [saving, setSaving] = useState(false);
    const dirty = draft !== saved;
    useEffect(() => { onState?.(saving ? 'busy' : dirty ? 'dirty' : 'clean'); }, [saving, dirty, onState]);

    const write = async (css: string) => {
        setSaving(true);
        try {
            await commitTheme({ launcherWidgetCss: css || undefined });
            setDraft(css);
            if (css) trackEvent('保存桌面组件样式', { 结果: '保存' });
            else trackEvent('保存桌面组件样式', { 结果: '清空' });
            addToast(css ? '组件样式已保存' : '组件样式已清空', 'success');
        } catch (error) {
            trackEvent('保存桌面组件样式', { 结果: '保存失败' });
            addToast(error instanceof Error ? error.message : '组件样式未保存', 'error');
        } finally {
            setSaving(false);
        }
    };

    const save = async () => {
        if (!draft.trim()) return clear();
        const renderability = runCssRenderabilityCheck(draft, validation);
        if (!renderability.ok) {
            addToast(renderability.message, 'error');
            trackEvent('保存桌面组件样式', { 结果: '渲染检查没过' });
            return;
        }
        await write(draft);
    };

    const clear = async () => {
        if (!(await requestConfirm({
            title: '清空组件样式？',
            message: saved ? '将删除当前内容，恢复默认外观。' : '本次输入将被清空。',
            confirmText: '清空',
        }))) return;
        if (saved) await write('');
        else setDraft('');
    };

    return (
        <fieldset disabled={saving} aria-busy={saving} className="min-w-0 space-y-2 border-0 m-0 p-0 disabled:opacity-60">
            <CssCodeEditor
                pick={{ editor: 'widgets', field: 'widget-css' }}
                title="组件样式"
                aria-label="组件样式 CSS"
                validationErrors={validation.isValid ? undefined : validation.errors.slice(0, 1)}
                value={draft}
                onChange={setDraft}
                disabled={saving}
                placeholder={'.sully-widget-card {\n  border-radius: 16px !important;\n}'}
            />
            {!validation.isValid && (
                <div role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">{validation.errors[0]}</div>
            )}
            {/* 自己画的折叠行，不用原生 details 的小三角；选择器拆成一个个小块，换行时不会挤成一团 */}
            <div className="rounded-2xl bg-[#f6f2ec] text-xs text-[#6b5d4d]">
                <button type="button" aria-expanded={selectorsOpen} onClick={() => setSelectorsOpen(open => !open)}
                    className="flex min-h-[44px] w-full items-center justify-between px-3 font-bold rounded-2xl hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current">
                    可用选择器
                    <CaretDown weight="bold" className={`h-3.5 w-3.5 transition-transform ${selectorsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {selectorsOpen && (
                    <div className="space-y-3 px-3 pb-3">
                        <p>选择器以 {LAUNCHER_WIDGET_CSS_SCOPE_HINT.replace(/\x60/g, '')} 开头，覆盖原样式可用 !important。仅支持内嵌图片，不支持联网、嵌套与自制模板。</p>
                        {LAUNCHER_WIDGET_CSS_SELECTOR_GROUPS.map(group => (
                            <div key={group.label}>
                                <div className="font-semibold">{group.label}</div>
                                <div className="mt-1 flex flex-wrap gap-1">
                                    {group.selectors.map(selector => (
                                        <code key={selector} className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[11px] leading-4 break-all">{selector}</code>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
            <div className="flex gap-2">
                <button type="button" disabled={!draft && !saved} onClick={() => void clear()} className="min-h-[44px] px-4 rounded-2xl bg-[#f6f2ec] text-xs font-bold text-rose-700 disabled:opacity-40 hover:enabled:bg-rose-50 focus-visible:ring-2 focus-visible:ring-rose-500">清空</button>
                <button
                    type="button"
                    disabled={!validation.isValid || !dirty}
                    onClick={() => void save()}
                    className="min-h-[44px] flex-1 rounded-2xl bg-[#4b4136] text-sm font-bold text-white disabled:opacity-40 hover:enabled:brightness-110 focus-visible:ring-2 focus-visible:ring-[#8a7a66]"
                >
                    {saving ? '保存中' : '保存'}
                </button>
            </div>
            {confirmDialog}
        </fieldset>
    );
}
