import { afterEach, expect, it, vi } from 'vitest';
import {
  startNativeCallNotification, stopNativeCallNotification, updateNativeCallNotification,
} from './nativeRuntime';

const native = vi.hoisted(() => ({
  startCallNotification: vi.fn(), updateCallNotification: vi.fn(), stopCallNotification: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true }, registerPlugin: () => native,
}));

const call = { charName: 'A', charId: 'a', startedAt: 42 };
function holdImages() {
  const pending: (() => void)[] = [];
  vi.stubGlobal('Image', class {
    onload!: () => void;
    set src(_: string) { pending.push(this.onload); }
  });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
  return () => {
    expect(pending.length).toBeGreaterThan(0);
    pending.forEach(load => load());
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('挂断后头像才就绪，旧启动与更新都不能重启通话', async () => {
  const load = holdImages();
  const input = { ...call, avatar: 'blob:hangup' };
  const start = startNativeCallNotification(input);
  const update = updateNativeCallNotification(input);
  await stopNativeCallNotification();
  load();
  await Promise.all([start, update]);
  expect(native.stopCallNotification).toHaveBeenCalledOnce();
  expect(native.startCallNotification).not.toHaveBeenCalled();
  expect(native.updateCallNotification).not.toHaveBeenCalled();
});

it('连续启动和更新保留前台启动，旧头像不能覆盖最新状态', async () => {
  const load = holdImages();
  const start = startNativeCallNotification({ ...call, avatar: 'blob:first' });
  const update = updateNativeCallNotification({ ...call, avatar: 'blob:second' });
  const latest = { ...call, charName: 'B', avatar: '' };
  await updateNativeCallNotification(latest);
  load();
  await Promise.all([start, update]);
  expect(native.startCallNotification.mock.calls).toEqual([[latest]]);
  expect(native.updateCallNotification.mock.calls).toEqual([[latest]]);
});

it('旧通话的迟到更新不能覆盖下一通电话', async () => {
  const load = holdImages();
  await startNativeCallNotification(call);
  const update = updateNativeCallNotification({ ...call, avatar: 'blob:old' });
  await stopNativeCallNotification();
  await startNativeCallNotification({ charId: 'b', charName: 'B', startedAt: 84 });
  load();
  await update;
  expect(native.startCallNotification).toHaveBeenCalledTimes(2);
  expect(native.updateCallNotification).not.toHaveBeenCalled();
});
