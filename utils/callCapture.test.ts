import { describe, expect, it, vi } from 'vitest';
import { CallCapture } from './callCapture';
import { startCloudStt } from './speechToText';

describe('call microphone ownership', () => {
  it('discards permission results that arrive after stop, preserving the new take', () => {
    const capture = new CallCapture();
    const old = capture.begin();
    expect(capture.finish()).toBe(false);
    const live = capture.begin();
    const a = { stop: vi.fn(), cancel: vi.fn() }, b = { stop: vi.fn(), cancel: vi.fn() };
    capture.attach(live, b);
    capture.attach(old, a);
    expect(a.cancel).toHaveBeenCalledOnce();
    expect(a.stop).not.toHaveBeenCalled();
    capture.finish();
    expect(b.stop).toHaveBeenCalledOnce();
    capture.discard();
    expect(live.aborted).toBe(true);
    expect(b.cancel).toHaveBeenCalledOnce();
  });
  it('does not cancel a session whose final callback already ran', () => {
    const capture = new CallCapture();
    const take = { stop: () => capture.ended(), cancel: vi.fn() };
    capture.attach(capture.begin(), take);
    capture.finish();
    capture.discard();
    expect(take.cancel).not.toHaveBeenCalled();
  });
  it('hangup cancels recording without transcription', () => {
    const capture = new CallCapture();
    const take = { stop: vi.fn(), cancel: vi.fn() };
    capture.attach(capture.begin(), take);
    capture.discard();
    capture.discard();
    expect(take.cancel).toHaveBeenCalledOnce();
    expect(take.stop).not.toHaveBeenCalled();
  });
  it.each(['finish', 'cancel', 'invalid'] as const)('releases the track in cloud capture %s', async action => {
    const stop = vi.fn(), send = vi.fn(), onAudioBlob = vi.fn(), onEnd = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) } });
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', send);
    vi.stubGlobal('MediaRecorder', class {
      state = 'recording';
      ondataavailable?: (event: {data: Blob}) => void;
      onstop?: () => void;
      start() {
        if (action === 'invalid') throw new Error('device busy');
        this.ondataavailable?.({data: new Blob([new Uint8Array(3000)])});
      }
      stop() { this.onstop?.(); }
    });
    try {
      const p = startCloudStt('zh-CN', { captureOnly: true, onAudioBlob, onEnd }, { provider: 'cloud' });
      if (action === 'invalid') await expect(p).rejects.toThrow('device busy');
      else if (action === 'cancel') (await p).cancel!();
      else (await p).stop();
      expect(stop).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
      expect(onAudioBlob).toHaveBeenCalledTimes(action === 'finish' ? 1 : 0);
      expect(onEnd).toHaveBeenCalledTimes(action === 'finish' ? 1 : 0);
    } finally { vi.unstubAllGlobals(); }
  });
});
