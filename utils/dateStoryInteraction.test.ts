// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DateExperiencePicker from '../components/date/DateExperiencePicker';
import StoryTheaterSession from '../components/date/story/StoryTheaterSession';
import { StoryTheaterThemeProvider } from '../components/date/story/StoryTheaterTheme';
import { BUILTIN_NIGHT_SCREENING_PRESET, createStoryTheaterDraft } from './storyTheater';
import { handleLocalBack } from './localBackHandlers';
import { DB } from './db';
import type { CharacterProfile, DateExperienceConfig } from '../types';

vi.mock('../components/date/MeetingAppearanceControl', () => ({ default: () => null }));
vi.mock('../context/OSContext', () => ({
    useOS: () => ({
        characters: [], theme: {}, userProfile: { name: '我' }, apiConfig: {}, memoryPalaceConfig: { embedding: {} },
        updateCharacter: vi.fn(), addToast: vi.fn(),
    }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
});
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

it('细节深挖默认开，显式关闭可恢复，不改变场景和文风', () => {
    const onChange = vi.fn();
    const char = { id: 'test' } as CharacterProfile;
    const value: DateExperienceConfig = { style: 'cinematic', tone: 'character', sceneSeed: '车站' };
    const render = (config: DateExperienceConfig) => act(() => {
        root.render(React.createElement(DateExperiencePicker, { char, value: config, onChange }));
    });
    render(value);
    const toggle = button('细节深挖引导');
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    act(() => toggle.click());
    expect(onChange).toHaveBeenCalledWith({ ...value, digDeeper: false });
    render({ ...value, digDeeper: false });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    act(() => toggle.click());
    expect(onChange).toHaveBeenLastCalledWith({ ...value, digDeeper: true });
});

it('剧情会话先退外观和快捷预设，系统与顶栏再调用同一列表返回', async () => {
    vi.spyOn(DB, 'getMessagesByCharId').mockResolvedValue([]);
    const onBack = vi.fn();
    const entry = createStoryTheaterDraft();
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
        await act(async () => root.render(React.createElement(StoryTheaterThemeProvider, null,
            React.createElement(StoryTheaterSession, {
                entry, preset: BUILTIN_NIGHT_SCREENING_PRESET, masks: [], archiveError: '', onArchiveError: vi.fn(), onArchiveSaved: vi.fn(), onBack, onEdit: vi.fn(), onEntryChange: vi.fn(),
            }))));
        act(() => button('剧情外观').click());
        expect(document.querySelector('#story-appearance-title')).not.toBeNull();
        act(() => { expect(handleLocalBack()).toBe(true); });
        expect(document.querySelector('#story-appearance-title')).toBeNull();
        act(() => button('本剧情快速预设').click());
        expect(document.body.textContent).toContain('仅覆盖本剧情');
        act(() => { expect(handleLocalBack()).toBe(true); });
        expect(document.body.textContent).not.toContain('仅覆盖本剧情');
        expect(onBack).not.toHaveBeenCalled();
        act(() => { expect(handleLocalBack()).toBe(true); });
        expect(onBack).toHaveBeenCalledOnce();
        act(() => button('返回').click());
        expect(onBack).toHaveBeenCalledTimes(2);
    } finally {
        HTMLElement.prototype.scrollIntoView = scroll;
    }
});
