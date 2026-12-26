import React, { useState } from 'react';
import { CaretDown } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import type { CharacterProfile } from '../../types';
import { describeDialogueApi } from '../../utils/characterApi';
import ApiSlotEditor from '../settings/ApiSlotEditor';
import Modal from '../os/Modal';
import Switch from '../os/Switch';

interface Props {
    char: CharacterProfile;
    onClose: () => void;
}

const slots = [
    { field: 'dialogueApi', title: '聊天与主动消息 2.0', follow: '跟随全局设置' },
    { field: 'jobHuntApiOverride', title: '上岸计划对话', follow: '跟随聊天' },
] as const;

export default function CharApiHubModal({ char, onClose }: Props) {
    const { apiConfig, apiPresets, updateCharacter, addToast } = useOS();
    const [expanded, setExpanded] = useState<typeof slots[number]['field']>();
    const [savingNews, setSavingNews] = useState(false);

    const changeNewsImages = async (enabled: boolean) => {
        setSavingNews(true);
        try {
            await updateCharacter(char.id, { hotNewsImagesToAI: enabled }, { hotNewsImagesToAI: char.hotNewsImagesToAI });
        } catch {
            addToast('配图设置保存失败，请重试', 'error');
        } finally {
            setSavingNews(false);
        }
    };

    return (
        <Modal chatDialog="api-hub" isOpen title="角色 API" onClose={onClose}>
            <div className="space-y-3 text-slate-800">
                <p className="text-sm font-bold break-words">{char.name}</p>
                {slots.map(({ field, title, follow }) => {
                    const open = expanded === field;
                    const isJob = field === 'jobHuntApiOverride';
                    const fallback = isJob && char.dialogueApi ? char.dialogueApi : apiConfig;
                    const api = char[field];
                    return (
                        <section key={field} className="rounded-2xl border border-slate-100">
                            <button type="button" aria-expanded={open}
                                className="w-full flex items-center gap-3 rounded-2xl px-3 py-3 text-left hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-primary-text"
                                onClick={() => setExpanded(open ? undefined : field)}>
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm font-semibold">{title}</span>
                                    <span className="block mt-1 text-xs text-slate-500 break-all">
                                        {!api && <span className="mr-2 text-primary-text">{follow}</span>}
                                        {describeDialogueApi(api ?? fallback, apiPresets)}
                                    </span>
                                </span>
                                <CaretDown size={16} aria-hidden="true" className={`shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />
                            </button>
                            {open && (
                                <div className="px-3 pb-3">
                                    <ApiSlotEditor
                                        slotName="角色独立"
                                        value={api}
                                        onCommit={next => isJob
                                            ? updateCharacter(char.id, { jobHuntApiOverride: next }, { jobHuntApiOverride: api })
                                            : updateCharacter(char.id, { dialogueApi: next, chatApiOverride: undefined }, { dialogueApi: api })}
                                        followButtonLabel={follow}
                                        followSummary={describeDialogueApi(fallback, apiPresets)}
                                        meta={{ appId: isJob ? 'jobHunt' : 'message', appName: isJob ? '上岸计划' : '消息', charId: char.id, charName: char.name }}
                                    />
                                </div>
                            )}
                        </section>
                    );
                })}
                <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 px-3 py-3">
                    <span className="text-sm font-semibold">阅读热点时同时看配图</span>
                    <Switch checked={!!char.hotNewsImagesToAI} disabled={savingNews} onChange={changeNewsImages} aria-label="阅读热点时同时看配图" />
                </div>
            </div>
        </Modal>
    );
}
