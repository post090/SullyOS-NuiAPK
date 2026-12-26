// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Settings from '../apps/Settings';
import { LocalBackLayerOffset } from '../hooks/useLocalBackHandler';
import { editApiText } from '../test/helpers/apiField';
import { handleLocalBack, registerLocalBackHandler } from './localBackHandlers';
import { FloatingSettingsContext, requestSettingsFocus } from './settingsNavigation';
import { USER_LOCATION_STORAGE_KEY } from './userLocationPrivacy';
import { syncAmsgToolConfigAndPrompts } from './amsgStateSync';

vi.mock('../context/OSContext', () => ({ useOS: () => os }));
vi.mock('../components/settings/VersionInfo', () => ({ default: () => null }));
vi.mock('../components/settings/StorageUsagePanel', () => ({ default: () => null }));
vi.mock('../components/settings/ApiCallLogModal', () => ({ default: () => null }));
vi.mock('../components/settings/PushVapidSettingsModal', () => ({ PushVapidSettingsModal: () => null }));
vi.mock('./avatarModelBackup', () => ({ getAvatarModelBackupInventory: async () => ({ models: [], totalBytes: 0 }) }));
vi.mock('./amsgStateSync', async original => ({
    ...await original<typeof import('./amsgStateSync')>(), syncAmsgToolConfigAndPrompts: vi.fn(),
}));

const config = {
    weatherEnabled: true, weatherCity: '北京', weatherApiKey: '', newsEnabled: false,
    notionEnabled: false, notionApiKey: '', notionDatabaseId: '',
    feishuEnabled: false, feishuAppId: '', feishuAppSecret: '', feishuBaseId: '', feishuTableId: '',
    xhsEnabled: false, cacheMinutes: 30,
};
const os = {
    isDataLoaded: true, theme: {}, apiConfig: { baseUrl: '', apiKey: '', model: '' },
    apiPresets: [], availableModels: [], characters: [], groups: [], userProfile: {}, cloudBackupConfig: {},
    sysOperation: { status: 'idle' }, realtimeConfig: config, updateRealtimeConfig: vi.fn(),
    addToast: vi.fn(), updateApiConfig: vi.fn(),
};
const floating = { entry: 'location' as const, close: vi.fn(), open: vi.fn() };
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const page = () => host.querySelector('.realtime-design');
const city = () => host.querySelector<HTMLInputElement>('.realtime-design input[placeholder^="北京"]')!;
const button = (text: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
const click = async (text: string) => act(async () => { button(text)!.click(); });
const back = async () => act(async () => { expect(handleLocalBack()).toBe(true); });
const headerBack = async () => act(async () => { host.querySelector<HTMLButtonElement>('.realtime-design .amsg-back')!.click(); });
const open = async () => act(async () => { requestSettingsFocus('location'); });
const render = async (inPanel = false) => act(async () => {
    const settings = createElement(Settings);
    root.render(inPanel ? createElement(LocalBackLayerOffset.Provider, { value: 1000 },
        createElement(FloatingSettingsContext.Provider, { value: floating }, settings)) : settings);
});
const audience = async () => act(async () => {
    [...page()!.querySelectorAll('button')].find(el => el.textContent?.startsWith('可见角色'))!.click();
});

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('离线测试')));
    vi.clearAllMocks();
    os.realtimeConfig = config;
    localStorage.setItem(USER_LOCATION_STORAGE_KEY, JSON.stringify({ enabled: true, regions: [] }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(USER_LOCATION_STORAGE_KEY);
    vi.unstubAllGlobals();
});

it('顶栏取消保留城市，改回已存值后系统返回直接关闭', async () => {
    await render();
    await open();
    await click('天气');
    editApiText(city(), '上海');
    await headerBack();
    await click('继续编辑');
    expect(city().value).toBe('上海');
    editApiText(city(), ' 北京 ');
    await back();
    expect(page()).toBeNull();
    expect(os.updateRealtimeConfig).not.toHaveBeenCalled();
});

it('子页返回只退一级，保存角色权限并重新聚焦定位仍保留天气草稿，放弃只撤销未保存部分', async () => {
    await render();
    await open();
    await click('天气');
    editApiText(city(), '上海');
    await click('定位');
    await audience();
    await click('仅选中的角色');
    await back();
    expect(button('放弃修改')).toBeUndefined();
    await audience();
    expect(button('仅选中的角色')?.getAttribute('role')).toBe('radio');
    expect(button('仅选中的角色')?.getAttribute('aria-checked')).toBe('true');
    await click('保存并返回');
    await open();
    await click('天气');
    expect(city().value).toBe('上海');
    await back();
    await click('放弃修改');
    await open();
    await audience();
    expect(button('仅选中的角色')?.getAttribute('role')).toBe('radio');
    expect(button('仅选中的角色')?.getAttribute('aria-checked')).toBe('true');
    await headerBack();
    await click('天气');
    expect(city().value).toBe('北京');
    await back();
    expect(page()).toBeNull();
});

it('定位子页单独保存成功后，主页面没有其他改动就直接退出浮窗', async () => {
    await render(true);
    await audience();
    await click('仅选中的角色');
    await click('保存并返回');
    await headerBack();
    expect(floating.close).toHaveBeenCalledTimes(1);
    expect(os.updateRealtimeConfig).not.toHaveBeenCalled();
});

it('悬浮设置优先拦截返回，写入失败留在原页，返回先取消确认，重试成功才关浮窗', async () => {
    const underlying = vi.fn(() => true);
    const remove = registerLocalBackHandler(underlying, 120);
    try {
        await render(true);
        await click('天气');
        editApiText(city(), '上海');
        os.updateRealtimeConfig.mockImplementationOnce(updates => {
            os.realtimeConfig = { ...config, ...updates };
            throw new Error('写入失败');
        });
        await click('保存配置');
        await render(true);
        expect(city().value).toBe('上海');
        expect(syncAmsgToolConfigAndPrompts).not.toHaveBeenCalled();
        await back();
        expect(button('放弃修改')).toBeTruthy();
        await back();
        expect(button('放弃修改')).toBeUndefined();
        expect(floating.close).not.toHaveBeenCalled();
        await click('保存配置');
        expect(os.updateRealtimeConfig).toHaveBeenLastCalledWith(expect.objectContaining({ weatherCity: '上海' }));
        expect(floating.close).toHaveBeenCalledTimes(1);
        expect(underlying).not.toHaveBeenCalled();
    } finally {
        remove();
    }
});
