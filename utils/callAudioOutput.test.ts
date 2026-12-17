// @vitest-environment jsdom
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CallAudioOutput } from '../components/call/CallAudioOutput';

const routes = vi.hoisted(() => ({
  addListener: vi.fn(), start: vi.fn(), select: vi.fn(), stop: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true },
  registerPlugin: () => routes,
}));

const output = (current: number, selected = true) => ({
  current, selected, supported: true,
  devices: [{ id: 1, label: '扬声器' }, { id: 2, label: '蓝牙' }],
});
let root: ReturnType<typeof createRoot>;
let select: HTMLSelectElement;
let changed: (data: ReturnType<typeof output>) => void;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  routes.addListener.mockImplementation(async (_, listener) => {
    changed = listener;
    return { remove: vi.fn() };
  });
  routes.start.mockResolvedValue(output(1, false));
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => { root.render(React.createElement(CallAudioOutput)); });
  select = host.querySelector('select')!;
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const choose = async (id: number) => {
  await act(async () => {
    select.value = String(id);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

it('超时只提示，迟到的蓝牙确认仍有效，只有用户选跟随系统才释放', async () => {
  routes.select.mockResolvedValueOnce(output(1)).mockResolvedValueOnce(output(1, false));
  await choose(2);
  act(() => { vi.advanceTimersByTime(30000); });
  expect(select.parentElement!.textContent).toContain('设备未切换');
  expect(routes.select).toHaveBeenCalledTimes(1);
  act(() => changed(output(2)));
  expect(select.value).toBe('2');
  expect(select.parentElement!.textContent).not.toContain('设备未切换');
  await choose(0);
  expect(routes.select).toHaveBeenLastCalledWith({ id: 0 });
  expect(select.value).toBe('0');
});

it('旧选择的返回值和新选择的过时快照都不能覆盖已确认的耳机', async () => {
  let first!: (data: ReturnType<typeof output>) => void;
  let second!: typeof first;
  routes.select.mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
  await choose(1);
  await choose(2);
  act(() => changed(output(2)));
  await act(async () => { second(output(1)); first(output(1)); });
  expect(select.value).toBe('2');
});
