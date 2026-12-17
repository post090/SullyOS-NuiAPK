import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startCloudStt, startStt, type SttCallbacks } from './speechToText';

const mocks = vi.hoisted(() => ({
  native: vi.fn(), checkPermissions: vi.fn(), requestPermissions: vi.fn(), release: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: mocks.native } }));
vi.mock('@capacitor-community/speech-recognition', () => ({ SpeechRecognition: mocks }));
vi.mock('./proxyWorker', () => ({ getProxyWorkerUrl: () => 'https://worker.invalid' }));
vi.mock('./companion/doubaoListening', () => ({ startDoubaoListening: () => mocks.release }));

const start = (kind: string, cb: SttCallbacks) => kind === 'cloud'
  ? startCloudStt('zh-CN', cb, { apiKey: 'test', baseUrl: 'https://stt.invalid' })
  : startStt('zh-CN', cb, { sttProvider: 'elevenlabs', elevenLabsApiKey: 'test' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const controller = new AbortController();
  const cb = {
    signal: controller.signal, onListening: vi.fn(), onFinal: vi.fn(), onRecording: vi.fn(),
    onError: vi.fn(), onAudioBlob: vi.fn(), onEnd: vi.fn(),
  };
  const track = { readyState: 'live', muted: false, stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  const close = vi.fn().mockResolvedValue(undefined);
  const processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as null | ((event: unknown) => void) };
  const send = vi.fn();
  const recorderStop = vi.fn();
  vi.stubGlobal('fetch', send);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('window', {
    location: { protocol: 'https:', hostname: 'localhost' }, setTimeout, clearTimeout,
    AudioContext: class {
      sampleRate = 16000;
      state = 'running';
      resume = async () => {};
      close = close;
      createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
      createScriptProcessor() { return processor; }
      createAnalyser() { return { fftSize: 512, getByteTimeDomainData: vi.fn() }; }
    },
  });
  vi.stubGlobal('MediaRecorder', class {
    state = 'recording';
    onstop?: () => void;
    ondataavailable?: (event: { data: Blob }) => void;
    start() { this.ondataavailable?.({ data: new Blob([new Uint8Array(3000)]) }); }
    stop() { recorderStop(); this.state = 'inactive'; this.onstop?.(); }
  });
  const feed = () => processor.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(4096) } });
  return { controller, cb, stream, track, close, getUserMedia, send, feed, processor, recorderStop };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.native.mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

for (const kind of ['cloud', 'platform']) {
  it.each(['check', 'request'])(`${kind} 在原生权限 %s 期间退出后不开麦`, async phase => {
    const env = setup();
    mocks.native.mockReturnValue(true);
    const entered = deferred<void>();
    const permission = deferred<{ speechRecognition: string }>();
    const hold = () => { entered.resolve(); return permission.promise; };
    mocks.checkPermissions.mockImplementation(phase === 'check' ? hold : async () => ({ speechRecognition: 'prompt' }));
    mocks.requestPermissions.mockImplementation(hold);
    const started = start(kind, env.cb);
    await entered.promise;
    env.controller.abort();
    if (kind === 'platform') expect(env.close).toHaveBeenCalledOnce();
    permission.resolve({ speechRecognition: 'prompt' });
    await started;
    expect(mocks.requestPermissions).toHaveBeenCalledTimes(phase === 'check' ? 0 : 1);
    expect(env.getUserMedia).not.toHaveBeenCalled();
    expect(env.send).not.toHaveBeenCalled();
  });

  it(`${kind} 释放迟到的麦克风，取消后的 stop 不会转写`, async () => {
    const env = setup();
    const devices = deferred<typeof env.stream>();
    env.getUserMedia.mockReturnValue(devices.promise);
    const started = start(kind, env.cb);
    expect(env.getUserMedia).toHaveBeenCalledOnce();
    env.controller.abort();
    devices.resolve(env.stream);
    (await started).stop();
    expect(env.track.stop).toHaveBeenCalledOnce();
    expect(env.close).toHaveBeenCalledTimes(kind === 'platform' ? 1 : 0);
    expect(env.cb.onListening).not.toHaveBeenCalled();
    expect(env.send).not.toHaveBeenCalled();
  });

  it(`${kind} 录音期间退出会清理定时器，重复取消不再释放或上传`, async () => {
    const env = setup();
    const started = start(kind, env.cb);
    await vi.advanceTimersByTimeAsync(0);
    if (kind === 'platform') env.feed();
    const session = await started;
    env.controller.abort();
    session.cancel?.();
    session.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(env.track.stop).toHaveBeenCalledOnce();
    expect(env.close).toHaveBeenCalledOnce();
    if (kind === 'cloud') expect(env.recorderStop).toHaveBeenCalledOnce();
    expect(env.send).not.toHaveBeenCalled();
    expect(env.cb.onAudioBlob).not.toHaveBeenCalled();
  });

  it(`${kind} 取消上传，忽略迟到的响应且不再转发`, async () => {
    const env = setup();
    const response = deferred<Response>();
    env.send.mockReturnValue(response.promise);
    const started = start(kind, env.cb);
    await vi.advanceTimersByTimeAsync(0);
    if (kind === 'platform') env.feed();
    const session = await started;
    session.stop();
    const signal = env.send.mock.calls[0][1].signal;
    expect(signal.aborted).toBe(false);
    env.controller.abort();
    expect(signal.aborted).toBe(true);
    response.resolve(kind === 'cloud' ? Response.json({ text: 'late' }) : new Response('', { status: 404 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(env.send).toHaveBeenCalledOnce();
    expect(env.cb.onFinal).not.toHaveBeenCalled();
    expect(env.cb.onError).not.toHaveBeenCalled();
    expect(env.cb.onEnd).not.toHaveBeenCalled();
  });

  it(`${kind} 正常松手只转写一次并返回文本`, async () => {
    const env = setup();
    env.send.mockResolvedValue(Response.json({ text: '测试' }));
    const started = start(kind, env.cb);
    await vi.advanceTimersByTimeAsync(0);
    if (kind === 'platform') env.feed();
    const session = await started;
    session.stop();
    session.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.send).toHaveBeenCalledOnce();
    expect(env.cb.onFinal.mock.calls).toEqual([['测试']]);
    expect(env.cb.onEnd).toHaveBeenCalledOnce();
    expect(env.track.stop).toHaveBeenCalledOnce();
  });
}

it('平台等待首帧期间取消立即清理，不等待超时', async () => {
  const env = setup();
  const started = start('platform', env.cb);
  await vi.advanceTimersByTimeAsync(0);
  expect(env.processor.onaudioprocess).toBeTypeOf('function');
  env.controller.abort();
  expect(env.track.stop).toHaveBeenCalledOnce();
  expect(env.processor.disconnect).toHaveBeenCalledOnce();
  expect(env.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  await started;
  expect(env.cb.onListening).not.toHaveBeenCalled();
  expect(env.cb.onError).not.toHaveBeenCalled();
});

it('平台本地代理上传因取消而拒绝时不改发 Worker', async () => {
  const env = setup();
  env.send.mockImplementation((_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('取消', 'AbortError')));
  }));
  const started = start('platform', env.cb);
  await vi.advanceTimersByTimeAsync(0);
  env.feed();
  const session = await started;
  session.stop();
  session.cancel?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(env.send).toHaveBeenCalledOnce();
  expect(env.cb.onError).not.toHaveBeenCalled();
});

it('豆包会话返回前取消，直接释放连续收音，不能进入结束转写', async () => {
  const env = setup();
  const started = startStt('zh-CN', env.cb, {
    sttProvider: 'doubao',
    companionStt: { provider: 'doubao', apiKey: 'test', resourceId: 'volc.seedasr.sauc.duration' },
  });
  env.controller.abort();
  (await started).stop();
  expect(mocks.release).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
