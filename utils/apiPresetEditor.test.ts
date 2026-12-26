// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import Settings from '../apps/Settings';
import * as provider from './anthropicApi';
import ApiPresetEditorModal from '../components/settings/ApiPresetEditorModal';
import { editApiText } from '../test/helpers/apiField';

vi.mock('../context/OSContext', () => ({ useOS: () => os }));
vi.mock('../components/settings/VersionInfo', () => ({ default: () => null }));
vi.mock('../components/settings/StorageUsagePanel', () => ({ default: () => null }));
vi.mock('../components/settings/ApiCallLogModal', () => ({ default: () => null }));
vi.mock('../components/settings/ActiveMsgGlobalSettingsModal', () => ({ default: () => null }));
vi.mock('../components/settings/PushVapidSettingsModal', () => ({ PushVapidSettingsModal: () => null }));
vi.mock('./avatarModelBackup', () => ({ getAvatarModelBackupInventory: async () => ({ models: [], totalBytes: 0 }) }));

const source = { id: 'one', name: '写作', group: '日常', config: {
    baseUrl: 'https://example.test/v1', apiKey: 'demo', model: 'first', stream: true, temperature: 0.65, maxTokens: 4096,
} };
const os = {
    isDataLoaded: true,
    apiConfig: source.config, apiPresets: [source], availableModels: [], theme: {}, characters: [], groups: [],
    realtimeConfig: {}, cloudBackupConfig: {}, userProfile: {}, sysOperation: { status: 'idle' },
    addToast: vi.fn(), savePresets: vi.fn(), addApiPreset: vi.fn(), removeApiPreset: vi.fn(), updateApiPreset: vi.fn(), updateApiConfig: vi.fn(),
};
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('copies the edit form into a separate preset and only deletes through the editor', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const click = async (button: HTMLButtonElement) => act(async () => { button.click(); });
    const button = (label: string) => Array.from(host.querySelectorAll('button')).find(el => el.textContent?.trim() === label)!;
    const topDialogButton = (label: string) => {
        const confirmation = Array.from(document.querySelectorAll('[role="dialog"]'))
            .find(dialog => [...dialog.querySelectorAll('h3')].some(heading => heading.textContent === '删除预设'));
        expect(confirmation, '确认删除预设弹窗').toBeTruthy();
        const button = [...confirmation!.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
        expect(button, label).toBeTruthy();
        return button!;
    };
    const openPresetList = async () => {
        await click(host.querySelector<HTMLButtonElement>('.api-preset-trigger')!);
        return host.querySelector<HTMLButtonElement>('.api-preset-option')!;
    };
    const editPreset = async () => {
        const option = await openPresetList();
        await act(async () => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })));
    };
    try {
        await act(async () => root.render(createElement(Settings)));
        if (!host.querySelector('.api-preset-trigger')) await click(host.querySelector<HTMLButtonElement>('section[data-guide="api"] button')!);
        expect(host.querySelector('[role="dialog"]')).toBeNull();
        expect(button('删除预设')).toBeUndefined();
        await editPreset();
        await click(button('复制预设'));
        expect(host.querySelector<HTMLInputElement>('[aria-label="预设名称"]')!.value).toBe('写作 副本');
        await click(host.querySelector<HTMLButtonElement>('[role="dialog"]:has([data-api-preset-editor]) button[aria-label="关闭"]')!);
        expect(os.addApiPreset).not.toHaveBeenCalled();

        // Releasing the long press after the editor opens must not switch the live API.
        const name = await openPresetList();
        await act(async () => {
            name.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
            await new Promise(resolve => setTimeout(resolve, 600));
        });
        await act(async () => {
            name.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
            name.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        });
        await click(button('复制预设'));
        await click(host.querySelector<HTMLButtonElement>('[data-api-preset-editor] button[aria-label="模型"]')!);
        const model = host.querySelector<HTMLInputElement>('[aria-label="手动输入模型名称"]')!;
        await act(async () => {
            model.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(model, 'second');
            model.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await click(button('确定'));
        await click(button('保存副本'));
        expect(os.addApiPreset).toHaveBeenCalledWith('写作 副本', expect.objectContaining({ ...source.config, model: 'second' }), '日常');
        expect(os.updateApiPreset).not.toHaveBeenCalled();
        expect(os.updateApiConfig).not.toHaveBeenCalled();
        await editPreset();
        await click(button('删除预设'));
        await click(topDialogButton('取消'));
        expect(os.removeApiPreset).not.toHaveBeenCalled();
        await click(button('删除预设'));
        await click(topDialogButton('确认删除'));
        expect(os.removeApiPreset).toHaveBeenCalledWith('one');
        expect(os.updateApiConfig).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    }
});

it('edits station names on demand and ignores model lists that arrive after closing', async () => {
    vi.clearAllMocks();
    let complete!: (response: Response) => void;
    const wait = new Promise<Response>(resolve => { complete = resolve; });
    vi.spyOn(provider, 'fetchLlm').mockReturnValueOnce(wait);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const click = (name: string) => act(async () => {
        const button = [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === name);
        expect(button, name).toBeTruthy();
        button!.click();
    });
    try {
        await act(async () => root.render(createElement(Settings)));
        if (!host.querySelector('.api-preset-trigger')) await act(async () => host.querySelector<HTMLButtonElement>('section[data-guide="api"] button')!.click());
        const stations = [...host.querySelectorAll('summary')].find(el => el.textContent?.includes('站点与模型'))!;
        await act(async () => stations.click());
        await click('批量改名');
        editApiText(host.querySelector<HTMLInputElement>('[aria-label="站名 1"]')!, '备用站');
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="批量修改站名"] button:last-child:not([aria-label])')!.click());
        expect(os.savePresets).toHaveBeenCalledWith([{ ...source, stationName: '备用站' }], { previous: os.apiPresets });
        await click('管理模型');
        await click('拉取模型列表');
        expect(provider.fetchLlm).toHaveBeenCalledWith(source.config.baseUrl + '/models', expect.objectContaining({ __sullySettingsModelBase: source.config.baseUrl }));
        await act(async () => host.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="关闭"]')!.click());
        await click('管理模型');
        await act(async () => complete(new Response(JSON.stringify({data:[{id:'stale-model'}]}), { headers: { 'Content-Type': 'application/json' } })));
        expect(host.textContent).not.toContain('stale-model');
        expect(host.textContent).toContain('拉取模型列表');
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    }
});

it.each(['create', 'edit'] as const)('selects an existing group from the menu in %s mode', async mode => {
    vi.clearAllMocks();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(ApiPresetEditorModal, {
            isOpen: true, mode, initialName: '新预设', initialConfig: source.config,
            preset: mode === 'edit' ? { ...source, group: '其他' } : undefined,
            onClose: () => {},
        })));
        const input = host.querySelector<HTMLInputElement>('[aria-label="预设分组"]')!;
        const picker = host.querySelector<HTMLSelectElement>('select[aria-label="选择已有分组"]')!;
        await act(async () => {
            input.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '临时分组');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(input.value).toBe('临时分组');
        await act(async () => { picker.focus(); });
        expect(picker.selectedOptions[0].disabled).toBe(true);
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            input.closest('.overflow-y-auto')!.dispatchEvent(new Event('scroll'));
        });
        expect(document.activeElement).toBe(picker);
        expect(Array.from(picker.options, option => option.value)).toEqual(['', '日常']);
        await act(async () => {
            picker.value = '日常';
            picker.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(input.value).toBe('日常');
        expect(picker.value).toBe('日常');
        expect(os.addApiPreset).not.toHaveBeenCalled();
        if (mode === 'create') {
            const save = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '创建并选用')!;
            await act(async () => save.click());
            expect(os.addApiPreset).toHaveBeenCalledWith('新预设', expect.objectContaining({ model: 'first' }), '日常');
            expect(os.updateApiPreset).not.toHaveBeenCalled();
        } else {
            expect(os.updateApiPreset).toHaveBeenCalledTimes(1);
            expect(os.updateApiPreset).toHaveBeenCalledWith('one', '写作', expect.objectContaining({ model: 'first' }), '日常');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('marks every missing required field red and clears each one once it is filled', async () => {
    vi.clearAllMocks();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const invalid = () => Array.from(host.querySelectorAll('[aria-invalid="true"]'), el => el.getAttribute('aria-label') || el.closest('[data-api-field]')?.getAttribute('data-api-field'));
    const notice = () => host.querySelector('[data-testid="preset-editor-missing"]')?.textContent;
    try {
        await act(async () => root.render(createElement(ApiPresetEditorModal, {
            isOpen: true, mode: 'create', initialConfig: { baseUrl: '', apiKey: '', model: '' }, onClose: () => {},
        })));
        expect(invalid()).toEqual([]);
        const save = Array.from(host.querySelectorAll('button')).find(b => b.textContent === '创建并选用')!;
        await act(async () => save.click());
        expect(os.addApiPreset).not.toHaveBeenCalled();
        expect(invalid()).toEqual(['预设名称', 'base-url', '模型']);
        expect(notice()).toBe('还缺：预设名称、API 地址、模型名称');

        editApiText(host.querySelector<HTMLInputElement>('[aria-label="预设名称"]')!, '新预设');
        expect(invalid()).toEqual(['base-url', '模型']);
        editApiText(host.querySelector<HTMLInputElement>('[data-api-field="base-url"] input')!, 'example.test');
        await act(async () => save.click());
        expect(notice()).toBe('还缺：模型名称；API 地址需以 http:// 或 https:// 开头');
    } finally {
        act(() => root.unmount());
        host.remove();
    }
});
