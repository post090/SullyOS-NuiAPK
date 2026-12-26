import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { CallCapture } from './callCapture';
import { analyzeAnswerAudio } from './interviewAudioAnalysis';
import { fetchWithTimeout } from './resilientFetch';
import { prepareUserCameraSnapshot } from './userCameraSnapshot';

vi.mock('./resilientFetch', () => ({ fetchWithTimeout: vi.fn() }));
vi.mock('./safeApi', () => ({
  safeResponseJson: (response: Response) => response.json(),
  extractCompleteContent: (data: unknown) => JSON.stringify(data),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const source = readFileSync('apps/CallApp.tsx', 'utf8').replace(/\r\n/g, '\n');
const audio = new Blob(['audio'], { type: 'audio/wav' });
const api = { baseUrl: 'https://example.invalid', apiKey: 'fixture', model: 'fixture' };

it('keeps the transcript, audio and camera in the same interview turn', () => {
  const from = source.indexOf('const snapshotHistory = prepareUserCameraSnapshot');
  const code = source.slice(from, source.indexOf('const characterContext =', from));
  const prepare = new Function('prepareUserCameraSnapshot', 'messages', 'userCameraSnapshot', 'audioBlob',
    ts.transpile(code + 'return snapshotHistory.messages;', { target: ts.ScriptTarget.ES2022 }));
  const content = [{ type: 'text', text: '回答' }, { type: 'input_audio', input_audio: { format: 'wav', data: 'YWJj' } }];
  const url = 'data:image/jpeg;base64,YWJj';
  const messages = [{ role: 'user', content }];
  expect(prepare(prepareUserCameraSnapshot, messages, url, audio)[0].content)
    .toEqual([...content, { type: 'image_url', image_url: { url } }]);
  expect(messages[0].content).toHaveLength(2);
});

it('aborts during audio preparation without posting and closes the failed decoder', async () => {
  const close = vi.fn();
  const controller = new AbortController();
  vi.stubGlobal('window', { AudioContext: class {
    close = close;
    async decodeAudioData() { controller.abort(); throw Error('decode'); }
  } });
  vi.stubGlobal('FileReader', class {
    result = 'data:audio/webm;base64,YWJj';
    onload!: () => void;
    readAsDataURL() { this.onload(); }
  });
  await expect(analyzeAnswerAudio(new Blob(['audio'], { type: 'audio/webm' }), api, true, controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(close).toHaveBeenCalledOnce();
  expect(fetchWithTimeout).not.toHaveBeenCalled();
});

it('does not fabricate a review for an empty model result', async () => {
  vi.stubGlobal('FileReader', class {
    result = 'data:audio/wav;base64,YWJj';
    onload!: () => void;
    readAsDataURL() { this.onload(); }
  });
  vi.mocked(fetchWithTimeout).mockResolvedValueOnce(new Response('{}'));
  const { signal } = new AbortController();
  await expect(analyzeAnswerAudio(audio, api, false, signal)).rejects.toThrow('评分');
  expect(fetchWithTimeout).toHaveBeenCalledOnce();
  expect(vi.mocked(fetchWithTimeout).mock.calls[0][1]?.signal).toBe(signal);
});

it.each([false,true])('普通通话的音频转写只请求一个模型，保留草稿，取消后不回填 %s', async cancelled => {
  const code = source.slice(source.indexOf('  const discardTake ='), source.indexOf('  useEffect(() => () => {\n    callEpoch.current++'))
    + source.slice(source.indexOf('  const toggleStt ='), source.indexOf('  // 下载某条通话语音'));
  let complete!: (value:string)=>void;
  const transcript = new Promise<string>(resolve=>{complete=resolve;});
  const state = {
    activeScene: null, callTranscriber:api, hasCallTranscriber:true, audioOnly:true, draftInput:'原来',
    capture: new CallCapture(), processingSpeech: false, isListeningRef: { current: false },
    utterRef: { current: null }, editVersion: { current: 0 },
    setSttPhase: vi.fn(), setSttLevels: vi.fn(), setSttRecognizing: vi.fn(), setIsTranscribing: vi.fn(),
    setIsListening: vi.fn(), trackEvent: vi.fn(), addToast: vi.fn(), setDraftInput:vi.fn(),
    isAudioRecordingSupported: () => true, sttSupported: true, apiConfig: {}, sttCfg: { provider: 'system' },
    startCloudStt: vi.fn().mockResolvedValue({ stop: vi.fn() }), startStt:vi.fn(),
    transcribeCallRecording:vi.fn(()=>transcript), analyzeAnswerAudio:vi.fn(), handleTurn: vi.fn(),
  };
  const js = ts.transpile(code + 'return toggleStt;', { target: ts.ScriptTarget.ES2022 });
  await new Function(...Object.keys(state), js)(...Object.values(state))();
  const callbacks = state.startCloudStt.mock.calls[0][1];
  expect(callbacks.captureOnly).toBe(true);
  callbacks.onAudioBlob(audio);
  callbacks.onAudioBlob(audio);
  callbacks.onEnd();
  if (cancelled) state.capture.discard();
  complete('回答');
  await transcript;
  await Promise.resolve();
  expect(state.transcribeCallRecording).toHaveBeenCalledOnce();
  expect(state.startStt).not.toHaveBeenCalled();
  expect(state.analyzeAnswerAudio).not.toHaveBeenCalled();
  expect(state.handleTurn).not.toHaveBeenCalled();
  if (cancelled) expect(state.setDraftInput).not.toHaveBeenCalled();
  else expect(state.setDraftInput).toHaveBeenCalledWith('原来 回答');
});

it('does not count a completed analysis when transcription fails', async () => {
  const code = source.slice(source.indexOf('  const discardTake ='), source.indexOf('  useEffect(() => () => {\n    callEpoch.current++'))
    + source.slice(source.indexOf('  const toggleStt ='), source.indexOf('  // 下载某条通话语音'));
  const state = {
    activeScene: { audioAnalysis: { enabled: true, api, mode: 'dedicated', transcribeMode: 'stt' } },
    capture: new CallCapture(), processingSpeech: false, isListeningRef: { current: false },
    utterRef: { current: null }, editVersion: { current: 0 }, analysisResultsRef: { current: [] },
    setSttPhase: vi.fn(), setSttLevels: vi.fn(), setSttRecognizing: vi.fn(), setIsTranscribing: vi.fn(),
    setIsListening: vi.fn(), setAnalysisBar: vi.fn(), trackEvent: vi.fn(), addToast: vi.fn(),
    isAudioRecordingSupported: () => true, sttSupported: true, apiConfig: {}, sttCfg: { provider: 'cloud', ...api }, audioOnly: false,
    resolveSttProvider: () => null, startCloudStt: vi.fn().mockResolvedValue({ stop: vi.fn() }),
    analyzeAnswerAudio: vi.fn().mockResolvedValue({ clarity: 4, confidence: 4, pace: 'normal', note: '清楚' }),
    handleTurn: vi.fn(),
  };
  const js = ts.transpile(code + 'return toggleStt;', { target: ts.ScriptTarget.ES2022 });
  await new Function(...Object.keys(state), js)(...Object.values(state))();
  const callbacks = state.startCloudStt.mock.calls[0][1];
  callbacks.onAudioBlob(audio);
  await Promise.resolve();
  callbacks.onError('识别失败');
  callbacks.onEnd();
  expect(state.analyzeAnswerAudio).toHaveBeenCalledOnce();
  expect(state.analysisResultsRef.current).toEqual([]);
  expect(state.setAnalysisBar).not.toHaveBeenCalled();
  expect(state.handleTurn).not.toHaveBeenCalled();
  expect(callbacks.signal.aborted).toBe(true);
});
