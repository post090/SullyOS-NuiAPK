import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { CallCapture } from './callCapture';
import { getPendingReplyText } from './pendingReply';

const source = readFileSync('apps/CallApp.tsx', 'utf8').replace(/\r\n/g, '\n');
function section(start: string, end: string) {
  const from = source.indexOf(start);
  return source.slice(from, source.indexOf(end, from));
}

// 与 callInterview.test.ts 一样直接跑组件里的录音回调，替换设备、存储与网络边界。
const code = ts.transpile([
  section('const failReply =', 'const streamedCallAudio ='),
  section('const discardTake =', 'useEffect(() => () => {'),
  section('const toggleStt =', '// 下载某条通话语音'),
  section('const handleTurn =', 'const sendingBusy ='),
  section('const endCallMedia =', 'const resetCurrentCall ='),
  'function suspendAndResume() {',
  section('const suspendedBubbles =', 'suspendCall({'),
  'const suspendedCall = { bubbles: suspendedBubbles };',
  section('const pending = suspendedTurns.get', 'setBubbles(suspendedCall.bubbles)'),
  'return suspendedCall; }',
  'return { toggleStt, handleTurn, suspendAndResume, endCallMedia };',
].join('\n'), { target: ts.ScriptTarget.ES2022 });

const recording = new Blob(['fixture'], { type: 'audio/wav' });
const firstFrame = 'data:image/jpeg;base64,QQ==';
const nextFrame = 'data:image/jpeg;base64,Qg==';
type Bubble = { role: string; text: string; cameraSnapshotRef?: string };

async function failedTurn(mode: 'follow' | 'dedicated') {
  const api = { baseUrl: 'https://example.invalid', apiKey: 'fixture', model: 'fixture' };
  const audioAnalysis = { enabled: true, mode, api, transcribeMode: 'stt' };
  const bubbles: Bubble[] = [];
  const captureModeRef = { current: 'snapshot' as string | undefined };
  const state = {
    activeScene: { audioAnalysis }, audioAnalysis, apiConfig: {}, sttCfg: { provider: 'cloud', ...api },
    isAudioRecordingSupported: () => true, sttSupported: true, audioOnly: false, processingSpeech: false, capture: new CallCapture(),
    startCloudStt: vi.fn().mockResolvedValue({ stop: vi.fn() }), paceLabel: () => '正常',
    analyzeAnswerAudio: vi.fn().mockResolvedValue({ clarity: 4, confidence: 3, pace: 'normal', note: '清楚' }),
    isListeningRef: { current: false }, utterRef: { current: null }, editVersion: { current: 0 },
    setSttPhase: vi.fn(), setSttLevels: vi.fn(), setSttRecognizing: vi.fn(), setIsTranscribing: vi.fn(),
    setIsListening: vi.fn(), setAnalysisBar: vi.fn(), analysisResultsRef: { current: [] },
    selectedChar: { id: 'test' }, currentSessionId: 'session', callState: 'listening', callStartedAt: 1,
    callMode: 'video', userCameraMode: 'snapshot', captureModeRef,
    captureUserCameraSnapshotContext: vi.fn().mockReturnValueOnce(firstFrame).mockReturnValue(nextFrame),
    putImageBlob: vi.fn().mockResolvedValue('blobref:first'), dataUrlToBlob: vi.fn(),
    isBlobRef: (ref: string) => ref.startsWith('blobref:'), resolveRefToDataUrl: vi.fn().mockResolvedValue(firstFrame),
    DB: { saveMessage: vi.fn().mockResolvedValueOnce(11).mockResolvedValueOnce(12) },
    bubbles, setBubbles: (update: (rows: Bubble[]) => Bubble[]) => bubbles.splice(0, bubbles.length, ...update(bubbles)),
    turnStartingRef: { current: false }, pendingTurnRef: { current: undefined }, suspendedTurns: new WeakMap(), getPendingReplyText,
    pendingAvatarTouchesRef: { current: [] }, idleNudgeCountRef: { current: 0 }, callEpoch: { current: 0 },
    draftInput: '', setDraftInput: vi.fn(), setShowInputPanel: vi.fn(), setTraceId: vi.fn(),
    logShownInPlace: vi.fn(), describeGenerationError: () => ({ title: '中断' }), setReplyFailure: vi.fn(),
    addToast: vi.fn(), setErrorMessage: vi.fn(), setCallState: vi.fn(), trackEvent: vi.fn(),
    resolveMiniMaxApiKey: vi.fn(), resolveVoiceId: vi.fn(), isAudioPlaying: false, primeCallAudioFromGesture: vi.fn(),
    staleCall: () => false, formatTime: () => '10:00', markCallTurnDirty: vi.fn(), pruneCallSnapshots: vi.fn().mockResolvedValue(undefined),
    roleCamera: { view: 'avatar' }, DEFAULT_AVATAR_PERFORMANCE: {}, setAvatarEmotion: vi.fn(),
    setAvatarPerformance: vi.fn(), runCallMemoryPalaceHook: vi.fn(), callPreferences: { voiceAutoPlay: false },
    stopUserCamera: vi.fn(() => { captureModeRef.current = undefined; }),
    stopPlayback: vi.fn(), prefetchedCallAudioRef: { current: new Map() },
    callTextAbortRef: { current: null }, isOutputLimitError: () => false, prepareCallAssistantReply: (value: unknown) => value,
    requestAssistantReply: vi.fn().mockRejectedValueOnce(Error('中断')).mockResolvedValue({ text: '收到', performance: {} }),
  };
  const actions = new Function(...Object.keys(state), code)(...Object.values(state));
  await actions.toggleStt();
  const callbacks = state.startCloudStt.mock.calls[0][1];
  callbacks.onAudioBlob(recording);
  callbacks.onFinal('回答');
  callbacks.onEnd();
  await vi.waitFor(() => expect(state.setCallState).toHaveBeenCalledWith('error'));
  return { ...state, ...actions };
}

it.each(['follow', 'dedicated'] as const)('重试 %s 复用首帧和原音或标注，不重复识别、分析和写入', async mode => {
  const f = await failedTurn(mode);
  const suspended = f.suspendAndResume();
  expect(JSON.stringify(suspended)).not.toMatch(/audioBlob|statusNote|data:image|清楚/);
  f.captureModeRef.current = 'snapshot';
  await f.handleTurn({ retry: true });
  const [first, retry] = f.requestAssistantReply.mock.calls;
  expect(first[0]).toEqual(mode === 'follow' ? '回答' : expect.stringMatching(/^回答\n\n.*清楚/));
  expect(first[1]).toEqual([11]);
  expect(first[4]).toBe(firstFrame);
  expect(first[5]).toBe(mode === 'follow' ? recording : undefined);
  expect(retry).toEqual(first);
  expect(retry[5]).toBe(first[5]);
  expect(f.captureUserCameraSnapshotContext).toHaveBeenCalledOnce();
  expect(f.putImageBlob).toHaveBeenCalledOnce();
  expect(f.startCloudStt).toHaveBeenCalledOnce();
  expect(f.analyzeAnswerAudio).toHaveBeenCalledTimes(mode === 'follow' ? 0 : 1);
  expect(f.analysisResultsRef.current).toHaveLength(mode === 'follow' ? 0 : 1);
  expect(f.bubbles.map((b: Bubble) => b.text)).toEqual(['回答', '收到']);
  expect(f.DB.saveMessage).toHaveBeenCalledTimes(2);
  expect(f.pendingTurnRef.current).toBeUndefined();
});

it.each(['停止共享', '删除图片'])('%s 后重试不再发图，也不取新帧', async reason => {
  const f = await failedTurn('follow');
  if (reason === '停止共享') f.captureModeRef.current = undefined;
  else f.resolveRefToDataUrl.mockResolvedValue('');
  await f.handleTurn({ retry: true });
  expect(f.requestAssistantReply.mock.calls[1][4]).toBe('');
  expect(f.captureUserCameraSnapshotContext).toHaveBeenCalledOnce();
});

it('挂断释放未得到回复的录音', async () => {
  const f = await failedTurn('follow');
  expect(f.pendingTurnRef.current.audioBlob).toBe(recording);
  f.endCallMedia();
  expect(f.pendingTurnRef.current).toBeUndefined();
  expect(f.utterRef.current).toBeNull();
});

it('主动发送相同文字属于新一轮，不附带旧录音', async () => {
  const f = await failedTurn('follow');
  await f.handleTurn('回答');
  expect(f.requestAssistantReply.mock.calls[1].slice(4)).toEqual([nextFrame, undefined]);
  expect(f.bubbles.map((b: Bubble) => b.text)).toEqual(['回答', '回答', '收到']);
});
