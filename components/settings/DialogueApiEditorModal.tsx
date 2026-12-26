import React, { useEffect, useRef, useState } from 'react';
import type { DialogueApiConfig } from '../../types';
import { useOS } from '../../context/OSContext';
import { pickDialogueApi } from '../../utils/characterApi';
import { isValidHttpApiUrl, resolveEffectiveSlot, slotFromPreset, validateApiSlotDraft } from '../../utils/apiSlots';
import { extractModelIds } from '../../utils/modelList';
import { fetchLlm } from '../../utils/anthropicApi';
import { nativeFetch } from '../../utils/nativeFetch';
import { describeDialogueApiFailure } from '../../utils/dialogueApiStatus';
import Modal, { MODAL_PRIMARY_BUTTON_CLASS, MODAL_SECONDARY_BUTTON_CLASS } from '../os/Modal';
import DialogueApiFields from './DialogueApiFields';
import DialogueApiStatus from './DialogueApiStatus';
import ApiPresetPicker from './ApiPresetPicker';

export default function DialogueApiEditorModal({ value, title, description, onSave, onClose }: {
    value: DialogueApiConfig;
    title: string;
    description?: string;
    onSave: (api: DialogueApiConfig) => void | Promise<void>;
    onClose: () => void;
}) {
    const { apiPresets, availableModels, apiConfig } = useOS();
    const [draft, setDraft] = useState(() => resolveEffectiveSlot(value, apiPresets) ?? pickDialogueApi(value));
    const [models, setModels] = useState(() => value.baseUrl === apiConfig.baseUrl && value.apiKey === apiConfig.apiKey ? availableModels : []);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState('');
    const requestVersion = useRef(0);
    useEffect(() => () => { requestVersion.current += 1; }, []);
    const replaceDraft = (next: DialogueApiConfig) => {
        requestVersion.current += 1;
        setLoading(false); setStatus('');
        if (draft.baseUrl !== next.baseUrl || draft.apiKey !== next.apiKey || draft.apiType !== next.apiType) setModels([]);
        setDraft(next);
    };
    const changeDraft = (patch: Partial<DialogueApiConfig>) => {
        replaceDraft({ ...draft, ...patch, presetId: undefined, presetFp: undefined });
    };
    const fetchModels = async () => {
        const api = pickDialogueApi(draft);
        if (!isValidHttpApiUrl(api.baseUrl)) { setStatus('请先填写有效的 API 地址'); return; }
        const version = ++requestVersion.current;
        setLoading(true); setStatus('');
        try {
            const response = await fetchLlm(`${api.baseUrl}/models`, { headers: { Authorization: `Bearer ${api.apiKey || 'sk-none'}` } }, nativeFetch);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const next = extractModelIds(await response.json());
            if (version !== requestVersion.current) return;
            setModels(next);
            setStatus(next.length ? `获取到 ${next.length} 个模型` : '模型列表为空，可手动输入');
            return next.length > 0;
        } catch (error) {
            if (version === requestVersion.current) setStatus(`获取失败，${describeDialogueApiFailure(error)}`);
        } finally { if (version === requestVersion.current) setLoading(false); }
    };
    const save = async () => {
        const checked = validateApiSlotDraft(draft);
        if (checked.kind !== 'valid') {
            setStatus(checked.kind === 'blank' ? '请填写 API 地址和模型' : checked.message);
            return;
        }
        const api = draft.presetId ? draft : checked.normalized;
        setSaving(true);
        try { await onSave(api); onClose(); }
        catch { setStatus('配置保存失败，请重试'); setSaving(false); }
    };
    const activePreset = draft.presetId;
    return <>
        <Modal isOpen title={title} onClose={() => { if (!saving) onClose(); }} footer={<>
            <button type="button" disabled={saving} onClick={onClose} className={MODAL_SECONDARY_BUTTON_CLASS}>取消</button>
            <button type="button" disabled={saving} onClick={save} className={MODAL_PRIMARY_BUTTON_CLASS}>{saving ? '保存中…' : '确定'}</button>
        </>}>
            <div className="space-y-4">
                {description && <p className="text-xs text-slate-500 leading-relaxed">{description}</p>}
                {apiPresets.length > 0 && <div className="api-preset-library">
                    <ApiPresetPicker presets={apiPresets} activePresetId={activePreset} emptyLabel="选择预设"
                        helpText="手动修改仅保存到当前配置，原预设不变。">{(preset, close) =>
                        <button key={preset.id} type="button" className="api-preset-option" aria-pressed={activePreset === preset.id}
                            onClick={() => { replaceDraft(slotFromPreset(preset)); close(); }}>
                            <span className="api-preset-name">{preset.name}</span>
                            {activePreset === preset.id && <span className="api-preset-selected">✓</span>}
                        </button>}
                    </ApiPresetPicker>
                </div>}
                <DialogueApiFields value={draft} onChange={changeDraft} fetchModels={fetchModels} isLoadingModels={loading}
                    models={models} onSelectModel={model => changeDraft({ model })} />
                <DialogueApiStatus value={draft} saved={value} allowTest />
                {status && <p role="status" className="text-xs text-slate-500 break-words">{status}</p>}
            </div>
        </Modal>
    </>;
}
