import React, { useState } from 'react';
import type { APIConfig } from '../../types';
import { useStreamingVoice } from '../../hooks/useStreamingVoice';
import type { DialogueLine, StreamedVoice } from '../../utils/elevenLabsStream';
import { normalizeElevenLabsVoiceId } from '../../utils/elevenLabsTts';
import { shareOrDownloadBlob } from '../../utils/shareExport';
import Modal from '../os/Modal';
import StreamingVoiceBar from './StreamingVoiceBar';

export default function DialogueVoicePanel({ lines: initialLines, apiConfig, onClose }: {
  lines: DialogueLine[]; apiConfig: APIConfig; onClose: () => void;
}) {
  const [lines, setLines] = useState(initialLines);
  const [take, setTake] = useState<{ recording: StreamedVoice; lines: DialogueLine[] }>();
  const [exporting, setExporting] = useState(false);
  const [saved, setSaved] = useState('');
  const recording = take?.recording;
  const edited = take && lines.some((line, i) => line.text !== take.lines[i].text);
  const spoken = lines.filter(line => line.text.trim());
  const incomplete = spoken.some(line => !normalizeElevenLabsVoiceId(line.character.voiceProfile?.elevenLabsVoiceId));
  const [error, setError] = useState('');
  const voice = useStreamingVoice('dialogue');
  const busy = voice.state?.status === 'loading' || voice.state?.status === 'playing';
  const generate = async () => {
    setError(''); setSaved('');
    try { setTake({ recording: await voice.dialogue('dialogue', spoken, apiConfig), lines }); }
    catch (e) { if ((e as Error).name !== 'AbortError') setError((e as Error).message); }
  };
  const save = async (audio: StreamedVoice) => {
    setError(''); setSaved(''); setExporting(true);
    try {
      const result = await shareOrDownloadBlob({ blob: audio.blob, fileName: '多人配音.wav', shareTitle: '多人配音' });
      if (result !== 'cancelled') setSaved(result === 'shared' ? '已分享' : '已开始下载');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError('保存失败，可以重新保存');
    } finally { setExporting(false); }
  };
  return <Modal isOpen onClose={() => { voice.stop(); onClose(); }} title="多人配音" chatDialog="dialogue-voice">
    <div className="space-y-4">
      <div className="max-h-64 space-y-3 overflow-y-auto">
        {lines.map((line, index) => <label key={index} className="block rounded-xl bg-slate-50 p-3 sully-chat-dialog-item">
          <span className="mb-1 block text-xs font-semibold text-slate-600 sully-chat-dialog-item-title">{line.character.name}{line.text.trim() && !normalizeElevenLabsVoiceId(line.character.voiceProfile?.elevenLabsVoiceId) && <span className="ml-2 text-amber-700">未配置音色</span>}</span>
          <textarea aria-label={`${line.character.name}的台词 ${index + 1}`} disabled={busy} className="w-full resize-y rounded-lg border border-slate-200 bg-white p-2 text-sm focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-60 sully-chat-dialog-input" value={line.text} onChange={event => {
            const text = event.currentTarget.value;
            if (voice.state?.status === 'error') voice.stop();
            setError(''); setSaved('');
            setLines(previous => previous.map((item, i) => i === index ? { ...item, text } : item));
          }} />
        </label>)}
      </div>
      <StreamingVoiceBar state={voice.state} onStop={voice.stop} />
      {saved && <p role="status" className="text-xs text-primary-text">{saved}</p>}
      {error && error !== voice.state?.error && <p role="alert" className="text-xs text-red-600 sully-chat-dialog-note">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || exporting || !spoken.length || incomplete} onClick={() => void generate()} className="rounded-xl bg-primary-fill px-4 py-2 text-sm text-on-primary hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-40 sully-chat-dialog-primary">{voice.state?.status === 'loading' ? '准备中…' : recording ? '重新配音' : '生成并播放整段'}</button>
        {recording && <>
          <button type="button" disabled={busy || exporting} onClick={() => {
            setError('');
            void voice.replay('dialogue', recording).catch(e => { if (e.name !== 'AbortError') setError(e.message); });
          }} className="rounded-xl bg-slate-100 px-4 py-2 text-sm text-slate-700 hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-40 sully-chat-dialog-secondary">{edited ? '重播上次配音' : '重播'}</button>
          <button type="button" disabled={busy || exporting} onClick={() => void save(recording)} className="rounded-xl bg-slate-100 px-4 py-2 text-sm text-slate-700 hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-40 sully-chat-dialog-secondary">{exporting ? '保存中…' : edited ? '保存上次配音' : '保存整段音频'}</button>
        </>}
      </div>
    </div>
  </Modal>;
}
