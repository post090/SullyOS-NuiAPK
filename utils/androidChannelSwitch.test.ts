import { afterEach, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { joinCanary, leaveCanary, loadCanaryJoinContext } from './releaseChannelSwitch';
import { requestStartupUpdateCheck } from './amsgAutoUpdateTrigger';
import { RELEASE_CHANNEL_STORAGE_KEY } from './releaseChannel';

const client = vi.hoisted(() => ({
  selfUpdateWorker: vi.fn(), registerPushSubscription: vi.fn(), probeWorkerVersion: vi.fn(), requestWorkerUpdateCheck: vi.fn(),
}));
vi.mock('./releaseChannel', async original => ({
  ...await original<typeof import('./releaseChannel')>(), BUNDLED_ANDROID_CHANNELS: true,
}));
vi.mock('./activeMsgClient', () => ({ ActiveMsgClient: client }));
vi.mock('./activeMsgStore', () => ({ ActiveMsgStore: { getGlobalConfig: () => Promise.resolve({ initializedAt: 1 }) } }));
vi.mock('./amsgGlobalGate', () => ({ isAmsg2WorkerActive: () => true }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

it('can join and leave offline without touching the paired Worker or push subscription', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
  const replace = vi.fn();
  vi.stubGlobal('location', { hostname: 'localhost', origin: 'https://localhost', replace });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  expect(await loadCanaryJoinContext()).toMatchObject({ bundledAndroid: true, amsg: null });
  expect(await joinCanary()).toEqual({ ok: true });
  expect(replace).toHaveBeenLastCalledWith('/canary/index.html');
  expect(localStorage.getItem(RELEASE_CHANNEL_STORAGE_KEY)).toBe('canary');
  await leaveCanary(vi.fn(), new AbortController().signal);
  expect(replace).toHaveBeenLastCalledWith('/');
  expect(localStorage.getItem(RELEASE_CHANNEL_STORAGE_KEY)).toBe('stable');
  expect(await requestStartupUpdateCheck()).toBe('skipped');
  for (const method of Object.values(client)) expect(method).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
