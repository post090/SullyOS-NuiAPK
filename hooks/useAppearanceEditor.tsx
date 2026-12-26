import React, { useEffect, useRef, useState } from 'react';
import BeautyConfirmDialog from '../components/share/BeautyConfirmDialog';
import { useOS } from '../context/OSContext';
import { AppID } from '../types';
import { requestBeautyLibrary } from '../utils/beautyNavigation';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { useLocalBackHandler } from './useLocalBackHandler';

type Prompt = { title: string; confirm: string; message: string; apply: () => void };

import { usePickDraft } from '../utils/elementPickSession';

export function useAppearanceEditor<T extends { customCss?: string }>(category: 'schedule' | 'journal', source: T, open: boolean, setOpen: (open: boolean) => void) {
    const { openApp, addToast } = useOS();
    const picked = usePickDraft(`${category}-appearance`, (): T => draft);
    const [draft, setDraft] = useState(picked ?? source);
    const [prompt, setPrompt] = useState<Prompt>();
    const [saving, setSaving] = useState(false);
    const baseline = useRef(source);
    const begin = () => {
        baseline.current = source;
        setDraft(source);
        setOpen(true);
    };
    const leave = (library: boolean) => {
        if (saving) return;
        const apply = () => {
            setOpen(false);
            if (library) {
                requestBeautyLibrary(category);
                openApp(AppID.Appearance);
            }
        };
        if (JSON.stringify(draft) === JSON.stringify(baseline.current)) apply();
        else setPrompt({
            title: '放弃未保存的样式？', message: '本次修改将丢失。',
            confirm: library ? '放弃并前往' : '放弃修改', apply,
        });
    };
    const replace = (next: T) => {
        if (draft.customCss?.trim() && draft.customCss !== next.customCss) {
            const clear = !next.customCss;
            setPrompt({
                title: clear ? '清空自定义 CSS？' : '替换自定义 CSS？',
                message: '当前编辑框里的内容将被覆盖。',
                confirm: clear ? '清空' : '替换',
                apply: () => setDraft(next),
            });
        } else setDraft(next);
    };
    const save = async (write: () => Promise<void>) => {
        setSaving(true);
        try {
            await write();
            setOpen(false);
        } catch (error) {
            addToast(error instanceof Error ? error.message : '样式保存失败', 'error');
        } finally {
            setSaving(false);
        }
    };
    useModalOpenMarker(open);
    useLocalBackHandler(() => { leave(false); return true; }, 50, open);
    useEffect(() => {
        if (!open) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = previous; };
    }, [open]);
    const leaveRef = useRef(leave);
    leaveRef.current = leave;
    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
            event.preventDefault();
            event.stopPropagation();
            leaveRef.current(false);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open]);
    const confirmation = prompt && (
        <BeautyConfirmDialog title={prompt.title} confirm={prompt.confirm} danger
            onClose={() => setPrompt(undefined)} onConfirm={async () => prompt.apply()}>
            <p>{prompt.message}</p>
        </BeautyConfirmDialog>
    );
    return { open, begin, draft, setDraft, replace, saving, save, confirmation,
        closePanel: () => leave(false), openLibrary: () => leave(true), finish: () => setOpen(false) };
}
