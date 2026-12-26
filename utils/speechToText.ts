import { startDoubaoListening } from './companion/doubaoListening';
import { throwIfAborted } from './abortSignal';
/**
 * Unified speech-to-text (STT) — used by the Call app for voice input.
 *
 * Supports three user-selectable STT routes:
 *   - 'minimax'    → MiniMax official ASR (`POST /v1/speech_to_text`, model `asr-1.0`)
 *   - 'fishaudio'  → Fish Audio official ASR (`POST /v1/asr`, model `transcribe-1-pro`)
 *   - 'elevenlabs' → ElevenLabs official Scribe (`POST /v1/speech-to-text`, model `scribe_v2`)
 *
 * Strict policy:
 *   - Paid STT providers are only selectable/usable when the corresponding official platform
 *     API Key is configured.
 *   - Never fall back to unrelated third-party dialogue LLM endpoints or non-MiniMax keys.
 */
import { Capacitor } from '@capacitor/core';
import type { APIConfig, SttProvider } from '../types';
import { normalizeApiKey } from './minimaxApiKey';
import { getMinimaxRegion, normalizeMinimaxRegion } from './minimaxEndpoint';
import { getProxyWorkerUrl } from './proxyWorker';
import { IS_PACKAGED_APP } from './iosPackage';
import { allowInSettings } from './platformWording';
import { isStaticWebDeployment } from './staticWebDeployment';
import { formatUnknownError } from './errorSelfCheck';
import { summarizeHtmlErrorBody } from './networkFailureDiagnosis';

export interface SttCallbacks {
  /** Keep the same microphone take for playback when composing a chat voice message. */
  onRecording?: (wav: Blob) => void;
  /** Capture for an audio model without a second transcription request. */
  captureOnly?: boolean;
  signal?: AbortSignal;
  onListening?: () => void;
  onPartial?: (text: string) => void;
  /** Fired once with the final transcript when recognition settles. */
  onFinal?: (text: string) => void;
  /** Fired when an API provider starts/finishes uploading & transcribing recorded audio. */
  onTranscribing?: (transcribing: boolean) => void;
  /** Fired on any recognition error (already turned into a friendly message). */
  onError?: (message: string) => void;
  /** Fired when the session ends for any reason (success, error, or stop). */
  onEnd?: () => void;
  /** Cloud mode only: mic input level 0..1, ~10 times/sec — drives the waveform UI. */
  onLevel?: (level: number) => void;
  /** Cloud mode only: recording stopped, upload/recognition in flight — show a busy state. */
  onRecognizing?: () => void;
  /** Cloud mode only: 录音结束、拿到完整音频 Blob（面试音频说话状态分析用；系统/浏览器识别拿不到音频流，不触发）。 */
  onAudioBlob?: (blob: Blob) => void;
}

export interface SttSession {
  /** Stop listening (and trigger transcription for API providers). Safe to call multiple times. */
  stop: () => void;
  cancel?: () => void;
}

/**
 * Fork 保留的通用云端 STT 配置（OpenAI 兼容 /v1/audio/transcriptions，如 SiliconFlow
 * SenseVoice / Groq Whisper）。上游改成了官方三厂商模型（SttProvider），但 fork 的
 * 面试语音练习（JobHuntApp / CallApp 的 sttOverride）需要任意兼容端点，走 startCloudStt。
 */
export interface SttProviderConfig {
  provider?: 'system' | 'cloud';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface SttProviderOption {
  id: SttProvider;
  label: string;
  shortLabel: string;
  desc: string;
  keyHint: string;
}

export const STT_PROVIDER_OPTIONS: SttProviderOption[] = [
  { id: 'doubao', label: '豆包流式语音识别 2.0', shortLabel: '豆包', desc: '实时转写', keyHint: '请先填写豆包语音 Key' },
  {
    id: 'minimax',
    label: 'MiniMax ASR',
    shortLabel: 'MiniMax',
    desc: '海螺官方 asr-1.0 · 支持中/粤/英/日等多语种与中英混说',
    keyHint: '需先填写 MiniMax API Key',
  },
  {
    id: 'fishaudio',
    label: '鱼声 Fish ASR',
    shortLabel: '鱼声 Fish',
    desc: '官方 transcribe-1-pro · 口语与多语种转写准确',
    keyHint: '需先填写鱼声 Fish Audio Key',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs Scribe',
    shortLabel: 'ElevenLabs',
    desc: '官方 Scribe v2 · 90+ 语种高精度语音转写',
    keyHint: '需先填写 ElevenLabs API Key',
  },
];

const isNative = (): boolean => {
  try { return Capacitor.isNativePlatform(); } catch { return false; }
};

const useStaticWorker = (): boolean => {
  if (typeof window === 'undefined') return false;
  return isStaticWebDeployment(window.location.protocol, window.location.hostname);
};

/**
 * Check whether a baseUrl explicitly points to an official MiniMax API domain.
 * Prevents accidentally treating a third-party OpenAI/DeepSeek dialogue key as a MiniMax key.
 */
export const isOfficialMiniMaxBaseUrl = (baseUrl?: string | null): boolean => {
  const raw = (baseUrl || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return /(^|\.)(minimaxi\.com|minimax\.io|minimax\.cn|minimax\.chat)$/i.test(parsed.hostname);
  } catch {
    return /(minimaxi\.com|minimax\.io|minimax\.cn|minimax\.chat)/i.test(raw);
  }
};

/**
 * Strictly resolve MiniMax API Key for STT:
 * Only accepts dedicated `minimaxApiKey`, or main `apiKey` when `baseUrl` is an official MiniMax domain.
 */
export const resolveMiniMaxSttApiKey = (apiConfig?: Partial<APIConfig> | null): string => {
  if (!apiConfig) return '';
  const dedicated = normalizeApiKey(apiConfig.minimaxApiKey || '');
  if (dedicated) return dedicated;
  if (isOfficialMiniMaxBaseUrl(apiConfig.baseUrl)) {
    return normalizeApiKey(apiConfig.apiKey || '');
  }
  return '';
};

export const resolveFishAudioSttApiKey = (apiConfig?: Partial<APIConfig> | null): string =>
  normalizeApiKey(apiConfig?.fishAudioApiKey || '');

export const resolveElevenLabsSttApiKey = (apiConfig?: Partial<APIConfig> | null): string =>
  normalizeApiKey(apiConfig?.elevenLabsApiKey || '');

export const isSttProviderConfigured = (
  provider: SttProvider,
  apiConfig?: Partial<APIConfig> | null,
): boolean => {
  if (provider === 'doubao') return !!apiConfig?.companionStt?.apiKey?.trim();
  if (provider === 'minimax') return Boolean(resolveMiniMaxSttApiKey(apiConfig));
  if (provider === 'fishaudio') return Boolean(resolveFishAudioSttApiKey(apiConfig));
  if (provider === 'elevenlabs') return Boolean(resolveElevenLabsSttApiKey(apiConfig));
  return false;
};

export const getConfiguredApiSttProviders = (
  apiConfig?: Partial<APIConfig> | null,
): Array<'minimax' | 'fishaudio' | 'elevenlabs'> => {
  const providers: Array<'minimax' | 'fishaudio' | 'elevenlabs'> = ['elevenlabs', 'fishaudio', 'minimax'];
  return providers.filter((p) => isSttProviderConfigured(p, apiConfig));
};

/** A saved system-recognition choice requires a new opt-in before using a paid API. */
export const resolveSttProvider = (apiConfig?: Partial<APIConfig> | null): SttProvider | null => {
  const explicit = apiConfig?.sttProvider;
  if (explicit === 'browser') return null;
  if (explicit === 'doubao') return isSttProviderConfigured('doubao', apiConfig) ? 'doubao' : null;
  if (explicit && isSttProviderConfigured(explicit, apiConfig)) {
    return explicit;
  }

  const tts = apiConfig?.ttsProvider;
  if (tts === 'elevenlabs' || tts === 'fishaudio' || tts === 'minimax') {
    if (isSttProviderConfigured(tts, apiConfig)) {
      return tts;
    }
  }

  return getConfiguredApiSttProviders(apiConfig)[0] ?? null;
};

export const getSttProviderLabel = (provider: SttProvider | null): string =>
  STT_PROVIDER_OPTIONS.find((option) => option.id === provider)?.shortLabel ?? '未选择语音识别平台';

/** Whether microphone audio capture (`getUserMedia`) is available for API STT. */
export const isAudioRecordingSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  typeof navigator.mediaDevices.getUserMedia === 'function';

const microphoneError = (raw: string): string => {
  if (/not.?allowed|permission|denied/i.test(raw)) return IS_PACKAGED_APP ? `麦克风权限被拒绝，${allowInSettings('使用麦克风')}` : '麦克风权限被拒绝，请在浏览器或系统设置中允许';
  if (/not.?found|audio-capture/i.test(raw)) return '未找到可用的麦克风';
  return `无法启动麦克风（${raw}）`;
};

/**
 * Downsample mono Float32 PCM samples to targetSampleRate (default 16kHz)
 * and encode as a 16-bit PCM WAV Blob (`audio/wav`).
 */
export const encodeWavFromFloat32 = (
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = 16000,
): Blob => {
  const srcRate = Math.max(1, Math.floor(sourceSampleRate || targetSampleRate));
  const dstRate = Math.max(1, Math.floor(targetSampleRate));

  let resampled: Float32Array;
  if (srcRate === dstRate || samples.length === 0) {
    resampled = samples;
  } else {
    const ratio = srcRate / dstRate;
    const newLength = Math.max(1, Math.round(samples.length / ratio));
    resampled = new Float32Array(newLength);
    for (let i = 0; i < newLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += samples[j];
      }
      resampled[i] = sum / (end - start);
    }
  }

  const buffer = new ArrayBuffer(resampled.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < resampled.length; i++) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return pcmWave([buffer], dstRate);
};

function pcmWave(chunks: ArrayBuffer[], dstRate: number): Blob {
  const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format = 1
  view.setUint16(22, 1, true);  // Mono = 1 channel
  view.setUint32(24, dstRate, true);
  view.setUint32(28, dstRate * 2, true); // byte rate (sampleRate * blockAlign)
  view.setUint16(32, 2, true);  // block align (1 channel * 2 bytes)
  view.setUint16(34, 16, true); // bits per sample = 16
  writeString(36, 'data');
  view.setUint32(40, size, true);
  return new Blob([header, ...chunks], { type: 'audio/wav' });
}

const shouldRetryWithWorker = (res: Response): boolean => {
  if (res.status === 404 || res.status === 405) return true;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  return contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
};

const postSttMultipart = async (
  localProxyPath: string,
  workerPath: string,
  buildFormData: () => FormData,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> => {
  const workerUrl = `${getProxyWorkerUrl()}${workerPath}`;
  const post = (url: string) => {
    throwIfAborted(signal);
    return fetch(url, { method: 'POST', headers, body: buildFormData(), signal });
  };
  if (isNative() || useStaticWorker()) return post(workerUrl);

  let res: Response;
  try {
    res = await post(localProxyPath);
  } catch {
    return post(workerUrl);
  }
  return shouldRetryWithWorker(res) ? post(workerUrl) : res;
};

const extractApiErrorDetail = (rawText: string): string => {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return '';
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(trimmed)) {
    return summarizeHtmlErrorBody(trimmed).headline.slice(0, 180);
  }
  try {
    const parsed = JSON.parse(trimmed);
    const extracted = formatUnknownError(parsed, '');
    if (extracted) return extracted.slice(0, 180);
  } catch {
    // plain text
  }
  return trimmed.slice(0, 180);
};

const formatSttHttpError = (providerLabel: string, status: number, rawText: string): string => {
  const detail = extractApiErrorDetail(rawText);
  const lower = `${rawText || ''}\n${detail}`.toLowerCase();
  if (status === 402 || lower.includes('insufficient_balance') || lower.includes('quota') || lower.includes('credits') || lower.includes('payment')) {
    return `${providerLabel} 账户余额或配额不足`;
  }
  if (lower.includes('unusual_activity') || lower.includes('free tier')) {
    return `${providerLabel} 触发风控或免费额度限制${detail ? `（${detail}）` : ''}`;
  }
  if (status === 401 || lower.includes('invalid api key') || lower.includes('invalid_api_key') || lower.includes('unauthorized') || lower.includes('authorized_error')) {
    return `${providerLabel} API Key 无效或未开通语音识别权限，请前往「设置 → 语音与写歌」检查`;
  }
  if (status === 403) {
    return `${providerLabel} 拒绝访问，请检查 Key 权限${detail ? `（${detail}）` : ''}`;
  }
  if (status === 429 || lower.includes('rate_limit') || lower.includes('too many requests')) {
    return `${providerLabel} 请求过于频繁，请稍后再试`;
  }
  return `${providerLabel} 语音转写失败 (HTTP ${status})${detail ? `：${detail}` : ''}`;
};

/**
 * Strip Fish Audio `transcribe-1-pro` speaker turn prefixes such as `<|speaker:0|>`.
 */
export const cleanFishAsrText = (raw: string): string =>
  (raw || '').replace(/<\|speaker:\d+\|>/gi, '').replace(/\s+/g, ' ').trim();

/**
 * Send a recorded WAV blob to the specified paid STT provider and return the transcript.
 */
export async function transcribeAudioWithProvider(
  wavBlob: Blob,
  provider: 'minimax' | 'fishaudio' | 'elevenlabs',
  lang: string,
  apiConfig?: Partial<APIConfig> | null,
  signal?: AbortSignal,
): Promise<string> {
  const normalizedLang = (lang || '').trim().toLowerCase();

  if (provider === 'minimax') {
    const apiKey = resolveMiniMaxSttApiKey(apiConfig);
    if (!apiKey) {
      throw new Error('未配置官方 MiniMax API Key，请在「设置 → 语音与写歌」填写，或切换至 ElevenLabs / 鱼声 Fish');
    }
    const region = normalizeMinimaxRegion(apiConfig?.minimaxRegion || getMinimaxRegion());
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      'X-MiniMax-Region': region,
    };
    if (normalizedLang === 'yue') {
      headers['language'] = 'yue';
    }

    const res = await postSttMultipart(
      '/api/minimax/stt',
      `/minimax/stt?region=${encodeURIComponent(region)}`,
      () => {
        const form = new FormData();
        form.append('model', 'asr-1.0');
        form.append('response_format', 'json');
        form.append('file', wavBlob, 'speech.wav');
        return form;
      },
      headers,
      signal,
    );

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(formatSttHttpError('MiniMax ASR', res.status, rawText));
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error('MiniMax ASR 返回格式异常');
    }
    if (data?.type === 'error' || data?.error) {
      throw new Error(formatSttHttpError('MiniMax ASR', Number(data?.error?.http_code) || 400, rawText));
    }
    if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) {
      throw new Error(formatSttHttpError('MiniMax ASR', 400, rawText));
    }
    return String(data?.text || '').trim();
  }

  if (provider === 'fishaudio') {
    const apiKey = resolveFishAudioSttApiKey(apiConfig);
    if (!apiKey) {
      throw new Error('未配置鱼声 Fish Audio API Key，请在「设置 → 语音与写歌」填写');
    }
    const model = 'transcribe-1-pro';
    const res = await postSttMultipart(
      '/api/fishaudio/stt',
      `/fishaudio/stt?model=${encodeURIComponent(model)}`,
      () => {
        const form = new FormData();
        form.append('audio', wavBlob, 'speech.wav');
        form.append('ignore_timestamps', 'true');
        form.append('tag_audio_events', 'false');
        if (normalizedLang === 'yue') {
          form.append('language', 'yue');
        }
        return form;
      },
      {
        Authorization: `Bearer ${apiKey}`,
        model,
      },
      signal,
    );

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(formatSttHttpError('鱼声 Fish ASR', res.status, rawText));
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error('鱼声 Fish ASR 返回格式异常');
    }
    return cleanFishAsrText(String(data?.text || ''));
  }

  // provider === 'elevenlabs'
  const apiKey = resolveElevenLabsSttApiKey(apiConfig);
  if (!apiKey) {
    throw new Error('未配置 ElevenLabs API Key，请在「设置 → 语音与写歌」填写');
  }

  const res = await postSttMultipart(
    '/api/elevenlabs/stt',
    '/elevenlabs/stt',
    () => {
      const form = new FormData();
      form.append('model_id', 'scribe_v2');
      form.append('tag_audio_events', 'false');
      if (normalizedLang === 'yue') {
        form.append('language_code', 'yue');
      }
      form.append('file', wavBlob, 'speech.wav');
      return form;
    },
    {
      'xi-api-key': apiKey,
    },
    signal,
  );

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(formatSttHttpError('ElevenLabs Scribe', res.status, rawText));
  }

  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error('ElevenLabs Scribe 返回格式异常');
  }
  return String(data?.text || '').trim();
}

const MAX_RECORDING_MS = 60_000;
const MIN_RECORDING_SAMPLES_AT_16K = 3200; // ~0.2s
const MIC_READY_TIMEOUT_MS = 3000;

/**
 * 云端 STT 走 WebView 的 getUserMedia。排查记录：RECORD_AUDIO 已由 speech-recognition 插件
 * 声明、用户在系统设置里也授了、Capacitor 的 BridgeWebChromeClient.onPermissionRequest 也会
 * grant AUDIO_CAPTURE —— 三样都齐，但部分机型 WebView 首次 getUserMedia 仍会秒拒
 * NotAllowedError。根因是那一刻 App 进程并没真正握住 RECORD_AUDIO（系统里显示“已允许”≠
 * 运行时已授予）。这里在录音前用原生插件主动请求一次 RECORD_AUDIO，把权限当场落到进程上，
 * 再交给 getUserMedia。非原生环境（普通浏览器）直接跳过，交给浏览器自身的权限流程。
 */
const ensureNativeMicPermission = async (signal?: AbortSignal): Promise<void> => {
  try {
    const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
    if (signal?.aborted) return;
    let st: string | undefined;
    try { st = (await SpeechRecognition.checkPermissions())?.speechRecognition; } catch { st = undefined; }
    if (!signal?.aborted && st !== 'granted') {
      // 请求本身失败也不拦（个别 ROM 返回非标准状态），继续交给 getUserMedia 实测
      try { await SpeechRecognition.requestPermissions(); } catch { /* noop */ }
    }
  } catch { /* 插件缺失/加载失败都不拦，让 getUserMedia 去实测 */ }
};

const startApiStt = async (
  provider: 'minimax' | 'fishaudio' | 'elevenlabs',
  lang: string,
  apiConfig: Partial<APIConfig> | null | undefined,
  cb: SttCallbacks,
): Promise<SttSession> => {
  if (!isAudioRecordingSupported()) {
    cb.onError?.(IS_PACKAGED_APP ? '当前设备无法使用麦克风录音' : '当前环境不支持麦克风录音，请检查浏览器权限或改用 HTTPS 访问');
    cb.onEnd?.();
    return { stop: () => {} };
  }

  const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    cb.onError?.('当前环境不支持录音');
    cb.onEnd?.();
    return { stop: () => {} };
  }

  // 必须趁还在点按的手势里建好并 resume：iOS（尤其 Edge 等第三方浏览器）等麦克风授权弹窗过后
  // 再建，AudioContext 常停在 suspended，整段录音一帧都收不到，松手只得到「录音时间太短」。
  const audioCtx: AudioContext = new AudioCtx();
  audioCtx.resume().catch(() => {});
  const closeContext = () => { void audioCtx.close(); };
  cb.signal?.addEventListener('abort', closeContext, { once: true });
  // 原生 App：录音前先把 RECORD_AUDIO 真正落到进程上（见 ensureNativeMicPermission 注释）
  if (isNative()) await ensureNativeMicPermission(cb.signal);
  if (cb.signal?.aborted) return { stop() {} };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (e: any) {
    if (cb.signal?.aborted) return { stop() {} };
    cb.signal?.removeEventListener('abort', closeContext);
    closeContext();
    cb.onError?.(microphoneError(e?.name || e?.message || 'unknown'));
    cb.onEnd?.();
    return { stop: () => {} };
  }
  cb.signal?.removeEventListener('abort', closeContext);
  if (cb.signal?.aborted) {
    stream.getTracks().forEach(track => track.stop());
    return { stop() {} };
  }
  // 授权弹窗、开麦切换音频会话都可能把它打断。不 await：处于打断状态时 resume 可能一直不返回。
  if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
  const upload = new AbortController();
  let timer: number;
  let stopped = false;
  let finishWaiting: ((flowing: boolean) => void) | undefined;
  let disconnect: (() => void) | undefined;
  const release = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    finishWaiting?.(false);
    stream.getTracks().forEach(track => track.stop());
    closeContext();
    disconnect?.();
  };
  const cancel = () => {
    cb.signal?.removeEventListener('abort', cancel);
    upload.abort();
    release();
  };
  cb.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(4096, 1, 1);
    disconnect = () => {
      processor.onaudioprocess = null;
      processor.disconnect();
      source.disconnect();
    };
    const track = stream.getAudioTracks()[0];
    const recordedChunks: Float32Array[] = [];
    let totalSamples = 0;
    let markFlowing: (() => void) | undefined;

    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (stopped) return;
      const input = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      if (cb.onLevel) {
        let peak = 0;
        for (const sample of input) peak = Math.max(peak, Math.abs(sample));
        cb.onLevel(peak);
      }
      recordedChunks.push(copy);
      totalSamples += copy.length;
      markFlowing?.();
    };

    source.connect(processor);
    processor.connect(audioCtx.destination);

    // 收到第一帧真实声音才告诉界面「在录了」，免得用户对着一条没在收音的管线说完一整段。
    const flowing = await new Promise<boolean>((resolve) => {
      finishWaiting = resolve;
      timer = window.setTimeout(() => resolve(false), MIC_READY_TIMEOUT_MS);
      markFlowing = () => {
        // iOS 音频会话被打断后可能交出静音或已结束的轨道，帧照样会来，但全是空的。
        if (track?.readyState !== 'live' || track.muted) return;
        window.clearTimeout(timer);
        markFlowing = undefined;
        resolve(true);
      };
    });
    finishWaiting = undefined;
    if (upload.signal.aborted) return { stop() {} };
    if (!flowing) {
      console.warn('[STT] 麦克风没有送来声音', { context: audioCtx.state, track: track?.readyState, muted: track?.muted });
      cancel();
      cb.onError?.('麦克风未开始收音，请重试');
      cb.onEnd?.();
      return { stop: () => {} };
    }
    const stopRecordingAndTranscribe = async () => {
      if (stopped) return;
      const sampleRate = audioCtx.sampleRate || 48000;
      release();

      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const chunk of recordedChunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }

      const estimated16kSamples = Math.round((totalSamples / sampleRate) * 16000);
      if (estimated16kSamples < MIN_RECORDING_SAMPLES_AT_16K) {
        cb.signal?.removeEventListener('abort', cancel);
        cb.onError?.('录音时间过短，请重新录音');
        cb.onEnd?.();
        return;
      }

      cb.onTranscribing?.(true);
      try {
        const wavBlob = encodeWavFromFloat32(merged, sampleRate, 16000);
        const transcript = await transcribeAudioWithProvider(wavBlob, provider, lang, apiConfig, upload.signal);
        if (upload.signal.aborted) return;
        if (transcript) {
          cb.onRecording?.(wavBlob);
          if (!upload.signal.aborted) cb.onFinal?.(transcript);
        } else {
          cb.onError?.('未能识别语音，请靠近麦克风后重试');
        }
      } catch (err: any) {
        if (!upload.signal.aborted) cb.onError?.(err?.message || '语音转写失败');
      } finally {
        cb.signal?.removeEventListener('abort', cancel);
        if (!upload.signal.aborted) {
          cb.onTranscribing?.(false);
          cb.onEnd?.();
        }
      }
    };

    timer = window.setTimeout(() => {
      void stopRecordingAndTranscribe();
    }, MAX_RECORDING_MS);
    cb.onListening?.();

    return {
      cancel,
      stop: () => {
        void stopRecordingAndTranscribe();
      },
    };
  } catch (error) {
    cancel();
    throw error;
  }
};

export const startStt = async (
  lang: string,
  cb: SttCallbacks,
  apiConfig?: Partial<APIConfig> | null,
): Promise<SttSession> => {
  if (cb.signal?.aborted) return { stop() {} };
  const language = lang || 'zh-CN';
  const provider = resolveSttProvider(apiConfig);
  if (provider === 'doubao') {
    if (!apiConfig?.companionStt?.apiKey.trim()) throw new Error('请先在「设置 → 语音与写歌」填写豆包语音 Key');
    // The call microphone is push-to-talk. Keep confirmed segments plus the current
    // partial in one editable draft until the user stops, including between pauses.
    let confirmed = '';
    let partial = '';
    let ended = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const chunks: ArrayBuffer[] = [];
    function end() {
      ended = true;
      clearTimeout(timer);
      cb.signal?.removeEventListener('abort', cancel);
    }
    function cancel() {
      if (ended) return;
      end();
      release();
    }
    const complete = (snapshot?: string) => {
      if (ended) return;
      end();
      const text = (snapshot || confirmed + partial).trim();
      if (text && (!cb.onRecording || chunks.length)) {
        if (cb.onRecording) cb.onRecording(pcmWave(chunks, 16000));
        cb.onFinal?.(text);
      } else if (cb.onRecording) cb.onError?.('未能识别语音，请重试');
      cb.onEnd?.();
    };
    const publish = () => cb.onPartial?.(confirmed + partial);
    const release = startDoubaoListening(apiConfig.companionStt, {
      speech() {},
      state(label) { if (!ended && label === '豆包正在听') cb.onListening?.(); },
      partial(text) { if (!ended) { partial = text; publish(); } },
      final(text) { if (!ended) { confirmed += text; publish(); } },
      error(message) {
        if (ended) return;
        end(); cb.onError?.(message); cb.onEnd?.();
      },
    }, cb.onRecording ? { onPcm: bytes => chunks.push(bytes), onFinished: complete } : undefined);
    const stop = () => {
      if (ended) return;
      if (cb.onRecording) { cb.onTranscribing?.(true); release.finish(); }
      else { release(); complete(); }
    };
    if (cb.onRecording) timer = setTimeout(stop, MAX_RECORDING_MS);
    cb.signal?.addEventListener('abort', cancel, { once: true });
    return { stop, cancel };
  }
  if (!provider) throw new Error('请先在「语音与写歌」填写平台 Key，并选择通话语音转文字平台');
  return startApiStt(provider, language, apiConfig, cb);
};

// ─────────────────────────────────────────────────────────────────────────────
// Fork：通用云端 STT（OpenAI 兼容 /v1/audio/transcriptions）
// 上游走官方三厂商模型；这条是 fork 面试语音练习（JobHuntApp / CallApp sttOverride）的
// 通道——任意兼容端点（SiliconFlow SenseVoice / Groq Whisper / OpenAI Whisper）都行，
// 并额外提供 onLevel（波形）与 onAudioBlob（完整音频给说话状态分析）两个回调。
// ─────────────────────────────────────────────────────────────────────────────

const resolveTranscriptionUrl = (baseUrl: string): string => {
  const b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  if (/\/audio\/transcriptions$/i.test(b)) return b;
  if (/\/v\d+$/i.test(b)) return `${b}/audio/transcriptions`;
  return `${b}/v1/audio/transcriptions`;
};

const DEFAULT_CLOUD_STT_BASE = 'https://api.siliconflow.cn/v1';

export const startCloudStt = async (lang: string, cb: SttCallbacks, cfg: SttProviderConfig): Promise<SttSession> => {
  if (cb.signal?.aborted) return { stop() {} };
  // Base URL 留空 → 默认 SiliconFlow（与设置页文案一致）
  const url = resolveTranscriptionUrl(cfg.baseUrl?.trim() || DEFAULT_CLOUD_STT_BASE);
  if (!cb.captureOnly && !cfg.apiKey) throw new Error('先在设置→其他 API 里填云端 STT 的 API Key');
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持录音（MediaRecorder 不可用）');
  }

  // 关键修复：录音前先确保原生 RECORD_AUDIO 真正落到进程上，规避“设置里已允许、
  // getUserMedia 仍秒拒 NotAllowed”的机型坑（见 ensureNativeMicPermission 注释）。
  if (isNative()) await ensureNativeMicPermission(cb.signal);
  if (cb.signal?.aborted) return { stop() {} };

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((err: any) => {
    if (cb.signal?.aborted) return null;
    // 不能把所有失败都说成"权限被拒绝"。按错误名区分，给准确可操作文案；
    // 附 [错误名/平台/安全上下文] 诊断尾巴，别再掩盖真因。
    const name = err?.name || '';
    const secure = typeof window !== 'undefined' && (window as any).isSecureContext === false ? '/insecure' : '';
    const diag = ` [${name || 'Unknown'}${isNative() ? '/native' : '/web'}${secure}]`;
    if (/NotAllowed|Security/i.test(name)) throw new Error('麦克风权限被拒绝，去系统设置里允许一下' + diag);
    if (/NotFound|Overconstrained/i.test(name)) throw new Error('没找到可用麦克风（设备无麦风/被禁用）' + diag);
    if (/NotReadable|AbortError/i.test(name)) throw new Error('麦克风被其它应用占用了，关掉那边再试' + diag);
    throw new Error(`无法开启录音（${name || '未知错误'}）` + diag);
  });
  if (!stream) return { stop() {} };

  // ── 实时音量：AnalyserNode 取时域 RMS，~100ms 一次推给 UI 画波形 ──
  let audioCtx: AudioContext | null = null;
  if (cb.signal?.aborted) {
    stream.getTracks().forEach(track => track.stop());
    return { stop() {} };
  }
  let levelTimer: ReturnType<typeof setInterval> | null = null;
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      const srcNode = audioCtx!.createMediaStreamSource(stream);
      const analyser = audioCtx!.createAnalyser();
      analyser.fftSize = 512;
      srcNode.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      levelTimer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        // RMS 平时说话大概 0.02~0.2，放大到 0..1 好看些
        const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        cb.onLevel?.(level);
      }, 100);
    }
  } catch { /* 波形是锦上添花，失败不影响录音 */ }

  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', '']
    .find(m => !m || (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m))) ?? '';

  const chunks: Blob[] = [];
  const upload = new AbortController();
  let released = false;
  let stopped = false;
  const releaseMic = () => {
    if (released) return;
    released = true;
    if (levelTimer) { clearInterval(levelTimer); levelTimer = null; }
    try { audioCtx?.close(); } catch { /* ignore */ }
    audioCtx = null;
    try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
  };

  let recorder: MediaRecorder;
  let timer: ReturnType<typeof setTimeout>;
  const discard = () => {
    if (upload.signal.aborted) return;
    cb.signal?.removeEventListener('abort', discard);
    upload.abort();
    if (released) return;
    stopped = true;
    clearTimeout(timer);
    recorder.onstop = null;
    recorder.ondataavailable = null;
    try { if (recorder.state !== 'inactive') recorder.stop(); }
    finally { releaseMic(); }
  };
  try {
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch (error) {
    releaseMic();
    throw error;
  }
  recorder.ondataavailable = (e: BlobEvent) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    stopped = true;
    clearTimeout(timer);
    releaseMic();
    if (upload.signal.aborted) return;
    // 录音结束 → 进入「识别中」，UI 据此显示思考态而不是瞎等
    cb.onRecognizing?.();
    if (upload.signal.aborted) return;
    try {
      const blob = new Blob(chunks, { type: mime || 'audio/webm' });
      if (blob.size < 1024) {
        cb.onError?.('没录到声音，再试一次？');
        return;
      }
      // 把完整音频交给调用方（面试场景后台分析说话状态）；不影响下方 STT 转写
      cb.onAudioBlob?.(blob);
      if (cb.captureOnly || upload.signal.aborted) return;
      const fd = new FormData();
      const ext = /mp4/.test(mime) ? 'm4a' : 'webm';
      fd.append('file', blob, `voice.${ext}`);
      fd.append('model', cfg.model?.trim() || 'FunAudioLLM/SenseVoiceSmall');
      const resp = await fetch(url, {
        signal: upload.signal,
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        body: fd,
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`识别接口返回 ${resp.status}：${body.slice(0, 160) || '无详情'}`);
      }
      const data = await resp.json().catch(() => ({}));
      if (upload.signal.aborted) return;
      const text = typeof data?.text === 'string' ? data.text.trim() : '';
      if (text) cb.onFinal?.(text);
      else cb.onError?.('没有识别到内容，再说一次？');
    } catch (e: any) {
      if (upload.signal.aborted) return;
      const raw = (e && (e.message || String(e))) || '识别失败';
      cb.onError?.(typeof raw === 'string' ? raw : String(raw));
    } finally {
      cb.signal?.removeEventListener('abort', discard);
      if (!upload.signal.aborted) cb.onEnd?.();
    }
  };

  // timeslice：定期落盘，录很长也不丢数据
  try {
    recorder.start(250);
  } catch (error) {
    releaseMic();
    throw error;
  }
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    try { recorder.stop(); }
    catch {
      cb.signal?.removeEventListener('abort', discard);
      releaseMic();
      cb.onError?.('结束录音失败，请重新录制');
      cb.onEnd?.();
    }
  };
  timer = setTimeout(stop, MAX_RECORDING_MS);
  cb.signal?.addEventListener('abort', discard, { once: true });
  cb.onListening?.();
  return { stop, cancel: discard };
};
