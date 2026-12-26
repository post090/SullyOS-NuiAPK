// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { APIConfig, CharacterProfile } from '../types';
import { useScheduleConfigDraft } from '../hooks/useScheduleConfigDraft';
import EmotionSettingsPanel from '../components/chat/EmotionSettingsPanel';
import DialogueVoicePanel from '../components/voice/DialogueVoicePanel';
import { SettingsChanged } from './settingsEdit';

const events = vi.hoisted(() => ({
    toast: vi.fn(), confirm: vi.fn(), voice: vi.fn(), replay: vi.fn(), save: vi.fn(),
}));
vi.mock('../context/OSContext', () => ({ useOS: () => ({ addToast: events.toast, apiConfig: {} }) }));
vi.mock('../hooks/useConfirmDialog', () => ({ useConfirmDialog: () => ({ requestConfirm: events.confirm }) }));
vi.mock('../hooks/useStreamingVoice', () => ({ useStreamingVoice: () => ({ dialogue: events.voice, replay: events.replay }) }));
vi.mock('../components/os/Modal', () => ({ default: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../components/settings/ApiSlotEditor', () => ({ default: () => null }));
vi.mock('../components/voice/StreamingVoiceBar', () => ({ default: () => null }));
vi.mock('./shareExport', () => ({ shareOrDownloadBlob: events.save }));
vi.mock('./scheduleGenerator', () => ({ isScheduleFeatureOn: () => true }));
vi.mock('../components/chat/ChatConstants', () => ({
    EMOTION_PROMPT_PLACEHOLDERS: [], SCHEDULE_PROMPT_PLACEHOLDERS: [],
    EMOTION_PROMPT_RULES_SUMMARY: '', SCHEDULE_PROMPT_RULES_SUMMARY: '',
}));

const char = { id: 'a', name: '甲', emotionPromptCustom: '初始', voiceProfile: { elevenLabsVoiceId: 'abcdefghij1234567890' } } as CharacterProfile;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.resetAllMocks();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem('os_prompt_templates');
    vi.unstubAllGlobals();
});
const click = async (text: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes(text));
    expect(button, text).toBeTruthy();
    await act(async () => { button!.click(); });
};
const input = async (text: string) => {
    const field = host.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    await act(async () => { field.dispatchEvent(new Event('input', { bubbles: true })); });
};

it('保留未提交的提示词，拒绝覆盖另一端的同项改动，明确确认后只替换当前栏', async () => {
    const save = vi.fn().mockRejectedValueOnce(new SettingsChanged('角色设置')).mockResolvedValue(undefined);
    const render = (c: CharacterProfile) => act(async () => { root.render(<EmotionSettingsPanel char={c} onUpdateCharacter={save}/>); });
    await render(char);
    await click('提示词自定义');
    await input('我的草稿');
    await click('保存到角色');
    expect(host.querySelector('textarea')!.value).toBe('我的草稿');
    expect(events.toast).not.toHaveBeenCalledWith(expect.anything(), 'success');
    await render({ ...char, emotionPromptCustom: '别处的版本', schedulePromptCustom: '另一项' });
    expect(host.textContent).toContain('已在别处修改');
    events.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click('保留草稿并覆盖');
    expect(save).toHaveBeenCalledTimes(1);
    await click('保留草稿并覆盖');
    expect(save).toHaveBeenLastCalledWith(
        { emotionPromptCustom: '我的草稿', emotionPromptMode: 'append' },
        { emotionPromptCustom: '别处的版本', emotionPromptMode: undefined },
    );
    expect(events.toast).toHaveBeenLastCalledWith('提示词已保存', 'success');
});
it('模板损坏时不覆盖原件，取消恢复默认不更改角色', async () => {
    const save = vi.fn();
    localStorage.setItem('os_prompt_templates', '{');
    await act(async () => { root.render(<EmotionSettingsPanel char={char} onUpdateCharacter={save}/>); });
    await click('提示词自定义');
    expect(host.textContent).toContain('模板读取失败');
    await click('存为模板');
    await click('恢复默认');
    expect(host.querySelector('textarea')!.value).toBe('初始');
    expect(save).not.toHaveBeenCalled();
    expect(localStorage.getItem('os_prompt_templates')).toBe('{');
});
it('快速滑动时保留最后一笔，并从上一笔已写入的值继续', async () => {
    let finish!: () => void;
    const commit = vi.fn().mockImplementationOnce(() => new Promise<void>(done => { finish = done; }));
    let editor!: ReturnType<typeof useScheduleConfigDraft>;
    function Panel() { editor = useScheduleConfigDraft(char, commit, events.toast); return null; }
    await act(async () => { root.render(<Panel/>); });
    await act(async () => {
        void editor.onScheduleConfigChange({ minSlots: 5 });
        void editor.onScheduleConfigChange({ minSlots: 6 });
        void editor.onScheduleConfigChange({ minSlots: 7 });
    });
    expect(editor.scheduleConfigDraft).toEqual({ minSlots: 7 });
    expect(commit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(commit).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenLastCalledWith('a', { scheduleConfig: { minSlots: 7 } }, { scheduleConfig: { minSlots: 5 } });
    expect(editor.scheduleConfigDraft).toBeUndefined();
});
it('重新配音失败也保留上一份，取消导出不显示成功，重播不再合成', async () => {
    const recording = { blob: new Blob(['recording']) };
    events.voice.mockResolvedValueOnce(recording).mockRejectedValueOnce(new Error('无法配音'));
    events.save.mockResolvedValue('cancelled');
    events.replay.mockResolvedValue(recording);
    await act(async () => { root.render(<DialogueVoicePanel lines={[{ text: '原文', character: char }]} apiConfig={{} as APIConfig} onClose={vi.fn()}/>); });
    await click('生成并播放整段');
    await input('新台词');
    await click('重新配音');
    expect(host.textContent).toContain('无法配音');
    await click('保存上次配音');
    expect(events.save).toHaveBeenCalledWith(expect.objectContaining({ blob: recording.blob }));
    expect(host.textContent).not.toContain('已分享');
    await click('重播上次配音');
    expect(events.replay).toHaveBeenCalledWith('dialogue', recording);
    expect(events.voice).toHaveBeenCalledTimes(2);
});
