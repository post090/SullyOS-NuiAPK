// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AndroidRuntimeSettings from '../components/settings/AndroidRuntimeSettings';
import {
  NATIVE_RUNTIME_PERSISTENT_KEY, NATIVE_RUNTIME_CHAT_KEY, setPersistentNativeRuntimeUserEnabled,
} from './runtime/nativeRuntime';

const native = vi.hoisted(() => ({
  ping: vi.fn(), getSystemStatus: vi.fn(), setPersistentEnabled: vi.fn(),
  startForegroundTask: vi.fn(), stopForegroundTask: vi.fn(), requestNotificationPermission: vi.fn(),
  openNotificationSettings: vi.fn(), requestBatteryOptimizationExemption: vi.fn(), openBatterySettings: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native, Capacitor: { isNativePlatform: () => true } }));
vi.mock('./runtime/nativeScheduler', () => ({ clearAllNativeTimers: vi.fn() }));
const notifications = { persistentEnabled: false, notificationsEnabled: true, postNotificationGranted: true, batteryOptimizationIgnored: true };
const toast = vi.fn();
let root: Root;
let node: HTMLDivElement;
async function render() {
  await act(async () => { root.render(<AndroidRuntimeSettings addToast={toast} />); });
}
const button = (label: string) => node.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
const action = (name: string) => Array.from(node.querySelectorAll('button')).find(b => b.textContent === name)!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  localStorage.clear();
  native.ping.mockResolvedValue({ ok: true });
  native.getSystemStatus.mockResolvedValue(notifications);
  native.requestNotificationPermission.mockResolvedValue({ granted: true });
  node = document.createElement('div');
  document.body.appendChild(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  node.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('安卓持续运行', () => {
  it('应用经过权限页回到前台读取新状态，忽略旧的刷新结果', async () => {
    let finish!: (s: typeof notifications) => void;
    native.getSystemStatus.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render();
    native.getSystemStatus.mockResolvedValue({ ...notifications, notificationsEnabled: false });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { finish(notifications); });
    expect(node.textContent).toContain('已关闭');
    native.openNotificationSettings.mockRejectedValueOnce(new Error('blocked'));
    await act(async () => { action('通知设置').click(); });
    expect(toast).toHaveBeenCalledWith('未能打开通知设置', 'error');
  });
  it('获得系统确认后才应用，切换时禁止重复操作', async () => {
    let finish!: () => void;
    native.startForegroundTask.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    await render();
    await act(async () => { button('允许后台运行').click(); });
    expect(button('允许后台运行').disabled).toBe(true);
    expect(localStorage.getItem(NATIVE_RUNTIME_PERSISTENT_KEY)).toBeNull();
    await expect(setPersistentNativeRuntimeUserEnabled(true)).rejects.toThrow('正在切换');
    native.getSystemStatus.mockResolvedValue({ ...notifications, persistentEnabled: true });
    await act(async () => { finish(); });
    expect(button('允许后台运行').getAttribute('aria-checked')).toBe('true');
    expect(native.startForegroundTask).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(NATIVE_RUNTIME_PERSISTENT_KEY)).toBe('1');
    native.stopForegroundTask.mockRejectedValueOnce(new Error('system refused'));
    await act(async () => { button('允许后台运行').click(); });
    expect(native.setPersistentEnabled).toHaveBeenLastCalledWith({ enabled: true });
    expect(button('允许后台运行').getAttribute('aria-checked')).toBe('true');
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('未关闭'), 'error');
  });
  it('保存失败不切换主聊天请求，后台状态也回到原设置', async () => {
    await render();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await act(async () => { button('主聊天原生请求').click(); });
    expect(button('主聊天原生请求').getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(NATIVE_RUNTIME_CHAT_KEY)).toBeNull();
    await act(async () => { button('允许后台运行').click(); });
    expect(native.setPersistentEnabled).toHaveBeenLastCalledWith({ enabled: false });
    expect(native.stopForegroundTask).toHaveBeenCalledTimes(1);
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
    expect(button('允许后台运行').getAttribute('aria-checked')).toBe('false');
  });
  it('手动刷新重查安卓通道，系统未同步时单独提供重新应用', async () => {
    native.ping.mockRejectedValueOnce(new Error('not ready'));
    await render();
    expect(button('允许后台运行').disabled).toBe(true);
    native.getSystemStatus.mockResolvedValue({ ...notifications, persistentEnabled: true });
    await act(async () => { action('刷新').click(); });
    expect(button('允许后台运行').disabled).toBe(false);
    expect(action('重新应用')).toBeDefined();
    native.getSystemStatus.mockResolvedValue(notifications);
    await act(async () => { action('重新应用').click(); });
    expect(native.setPersistentEnabled).toHaveBeenLastCalledWith({ enabled: false });
    expect(action('重新应用')).toBeUndefined();
  });
});
