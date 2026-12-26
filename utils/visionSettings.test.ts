// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../apps/Settings';
import type { APIConfig } from '../types';

vi.mock('../context/OSContext', () => ({ useOS: () => context }));
vi.mock('../components/os/Modal', () => ({ MODAL_PRIMARY_BUTTON_CLASS: '', MODAL_DANGER_BUTTON_CLASS: '', MODAL_SECONDARY_BUTTON_CLASS: '', default: () => null }));
vi.mock('../components/settings/VersionInfo', () => ({ default: () => null }));
vi.mock('../components/settings/StorageUsagePanel', () => ({ default: () => null }));
vi.mock('../components/settings/ActiveMsgGlobalSettingsModal', () => ({ default: () => null }));
vi.mock('../components/settings/PushVapidSettingsModal', () => ({ PushVapidSettingsModal: () => null }));
vi.mock('../components/settings/ApiCallLogModal', () => ({ default: () => null }));
vi.mock('./avatarModelBackup', () => ({ getAvatarModelBackupInventory: async () => ({ models: [], totalBytes: 0 }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let context: any;
let saved: APIConfig;
let presets: any[] = [];
const container = document.createElement('div');
document.body.append(container); // 挂进文档才能聚焦输入框
const root = createRoot(container);
function Harness() {
    const [apiConfig, setApiConfig] = useState(saved);
    context = {
        isDataLoaded: true,
        apiConfig, updateApiConfig: (patch: Partial<APIConfig>) => {
            saved = { ...saved, ...patch };
            localStorage.setItem('os_api_config', JSON.stringify(saved));
            setApiConfig(saved);
        },
        theme: {}, realtimeConfig: {}, cloudBackupConfig: {}, characters: [], groups: [],
        userProfile: {}, apiPresets: presets, availableModels: [], sysOperation: { status: 'idle' },
        addToast: vi.fn(),
    };
    return createElement(Settings);
}
function visionSection() {
    return Array.from(container.querySelectorAll('section')).find(section => section.querySelector('h2')?.textContent === 'API 配置')!;
}
async function openVision() {
    // 识图是「API 配置」卡片里的一个页签；卡片可能已被首次引导展开
    if (!visionSection().querySelector('[role="tab"]')) await act(async () => { visionSection().querySelector('button')!.click(); });
    const tab = Array.from(visionSection().querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(node => node.textContent?.startsWith('识图'))!;
    await act(async () => { tab.click(); });
}
afterEach(async () => { await act(async () => { root.render(null); }); presets = []; vi.restoreAllMocks(); });

describe('识图设置开关', () => {
    it('defaults to original and saves quality independently of the vision API connection', async () => {
        saved = { baseUrl: 'https://main.test/v1', apiKey: 'main-key', model: 'main' };
        await act(async () => root.render(createElement(Harness)));
        await openVision();
        const select = visionSection().querySelector<HTMLSelectElement>('#chat-image-quality')!;
        expect(select.value).toBe('original');
        await act(async () => { select.value = 'compressed'; select.dispatchEvent(new Event('change', { bubbles: true })); });
        expect(saved.visionApi).toEqual({ enabled: false, baseUrl: '', apiKey: '', model: '', imageQuality: 'compressed' });
        expect(saved.model).toBe('main');
        await act(async () => root.render(null));
        await act(async () => root.render(createElement(Harness)));
        await openVision();
        expect(visionSection().querySelector<HTMLSelectElement>('#chat-image-quality')!.value).toBe('compressed');
        expect(visionSection().querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
    });

    it('keeps the chosen quality and credentials when saving or disabling a connected vision API', async () => {
        presets = [{ id: 'vision-preset', name: '视觉站', config: { baseUrl: 'https://saved.test/v1', apiKey: 'saved-key', model: 'new-vl' } }];
        saved = { baseUrl: '', apiKey: '', model: '', visionApi: { enabled: true, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vl' } };
        await act(async () => root.render(createElement(Harness)));
        await openVision();
        const select = visionSection().querySelector<HTMLSelectElement>('#chat-image-quality')!;
        await act(async () => { select.value = 'high'; select.dispatchEvent(new Event('change', { bubbles: true })); });
        const expected = { enabled: true, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vl', imageQuality: 'high' };
        expect(saved.visionApi).toEqual(expected);
        const area = visionSection().querySelector('[data-vision-settings]')!;
        await act(async () => area.querySelector<HTMLButtonElement>('.api-preset-trigger')!.click());
        const choose = document.querySelector<HTMLButtonElement>('dialog .api-preset-option')!;
        await act(async () => choose.click());
        const bound = { ...presets[0].config, enabled: true, imageQuality: 'high', presetId: 'vision-preset' };
        expect(saved.visionApi).toMatchObject(bound);
        await act(async () => area.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
        expect(saved.visionApi).toMatchObject({ ...bound, enabled: false });
    });

    it('首次配置未填完整时不接入，关闭也保留尚未保存的输入', async () => {
        saved = { baseUrl: 'https://main.test/v1', apiKey: 'main-key', model: 'main' };
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).not.toBe(true);
        expect(visionSection().textContent).toContain('未接入');
        const urlInput = visionSection().querySelector<HTMLInputElement>('input[type="text"]')!;
        await act(async () => {
            // ApiInput 只接受聚焦状态下的输入（挡浏览器自动填充），先像用户一样点进输入框
            urlInput.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(urlInput, 'https://draft.test/v1');
            urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).toBe(false);
        expect(urlInput.value).toBe('https://draft.test/v1');
    });

    it('开关显示接入状态，页签名固定，关闭后再进入保留凭据', async () => {
        saved = { baseUrl: 'https://main.test/v1', apiKey: 'main-key', model: 'main',
            visionApi: { enabled: true, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vision' } };
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        expect(visionSection().querySelector('[aria-selected="true"]')?.textContent).toBe('识图');
        expect(visionSection().querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(visionSection().querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
        expect(visionSection().textContent).toContain('未接入');
        expect(JSON.parse(localStorage.getItem('os_api_config')!).visionApi).toEqual({
            enabled: false, baseUrl: 'https://vision.test/v1', apiKey: 'vision-key', model: 'vision',
        });
        await act(async () => { root.render(null); });
        await act(async () => { root.render(createElement(Harness)); });
        await openVision();
        expect(visionSection().querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false');
        await act(async () => { visionSection().querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
        expect(saved.visionApi?.enabled).toBe(true);
        expect(visionSection().querySelector('[aria-selected="true"]')?.textContent).toBe('识图');
        expect(saved.model).toBe('main');
    });

    it('视频位于音频之后，使用设置选择器，切回自配接口可保留并保存原配置', async () => {
        const custom = { provider: 'custom' as const, baseUrl: 'https://video.test/v1', model: 'video-test', apiKey: 'fixture' };
        saved = { baseUrl: '', apiKey: '', model: 'main', companionVideoProvider: 'custom', companionVideoProfiles: { custom } };
        await act(async () => root.render(createElement(Harness)));
        await openVision();
        const tabs = [...visionSection().querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        expect(tabs.map(tab => tab.textContent)).toEqual(['对话', '识图', '音频', '视频', '决策模型', '调用记录']);
        await act(async () => tabs[3].click());
        const area = visionSection().querySelector('[data-companion-video]')!;
        const picker = area.querySelector<HTMLButtonElement>('.settings-select-trigger[aria-label="视频服务商"]')!;
        for (const label of ['MiniMax', '自配接口']) {
            await act(async () => picker.click());
            const option = [...area.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent?.includes(label))!;
            await act(async () => option.click());
        }
        expect(area.querySelector<HTMLInputElement>('[aria-label="视频模型 ID"]')?.value).toBe(custom.model);
        await act(async () => area.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
        expect(area.querySelector('form [role="status"]')?.textContent).toContain('已保存');
        expect(saved.companionVideoProfiles?.custom).toMatchObject(custom);
        expect(saved.model).toBe('main');
    });

    it('音频页签沿用已保存的独立接口，切换页签不改动主模型', async () => {
        saved = { baseUrl: '', apiKey: '', model: 'main', audioApi: {
            enabled: true, baseUrl: 'https://listen.test/v1', apiKey: 'test', model: 'listen', songQuality: 'exhigh',
        } };
        await act(async () => root.render(createElement(Harness)));
        await openVision();
        const tabs = [...visionSection().querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        const names = tabs.map(tab => tab.textContent);
        expect(names.indexOf('音频')).toBe(names.indexOf('识图') + 1);
        expect(names).not.toContainEqual(expect.stringContaining('接入'));
        await act(async () => tabs[names.indexOf('音频')].click());
        expect(visionSection().querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('settings-api-tab-audio');
        expect(visionSection().querySelector('[aria-label="接入音频识别 API"]')?.getAttribute('aria-checked')).toBe('true');
        expect(visionSection().querySelector<HTMLSelectElement>('#audio-api-song-quality')?.value).toBe('exhigh');
        await act(async () => tabs[names.indexOf('对话')].click());
        expect(visionSection().querySelector('#audio-api-song-quality')).toBeNull();
        expect(saved.model).toBe('main');
    });
});
