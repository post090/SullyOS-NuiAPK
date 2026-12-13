import React, { useState } from 'react';
import Switch from '../os/Switch';
import { DEFAULT_FLOATBALL, loadFloatBallConfig, saveFloatBallConfig, type FloatBallConfig } from '../../utils/apiStations';
import { resetMusicBallPosition, setMusicBallEnabled, useMusicBallEnabled } from '../../utils/musicBallSettings';

export function BallSwitch({ label, hint, enabled, onChange }: {
  label: string; hint?: string; enabled: boolean; onChange: (enabled: boolean) => void;
}) {
  return <div className="flex min-h-11 items-center justify-between gap-4">
    <span className="min-w-0"><span className="block text-xs font-medium text-slate-700">{label}</span>
      {hint && <span className="mt-1 block text-xs leading-relaxed text-slate-500">{hint}</span>}</span>
    <Switch aria-label={label} checked={enabled} onChange={onChange}/>
  </div>;
}

export function MusicBallSettings() {
  const enabled = useMusicBallEnabled();
  const [reset, setReset] = useState(false);
  return <div className="space-y-4">
    <BallSwitch label="开启音乐悬浮球" enabled={enabled} onChange={setMusicBallEnabled}/>
    <div className="border-t border-slate-100 pt-4">
      <button type="button" onClick={() => { resetMusicBallPosition(); setReset(true); }}
        className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-medium text-slate-600">恢复默认位置</button>
      {reset && <p role="status" className="mt-2 text-xs text-slate-500">播放器已回到右下角。</p>}
    </div>
  </div>;
}

export function ApiBallSettings() {
  const [config, setConfig] = useState(loadFloatBallConfig);
  const update = (patch: Partial<FloatBallConfig>) => setConfig(saveFloatBallConfig(patch));
  return <div className="space-y-4">
    <BallSwitch label="开启 API 悬浮球" enabled={config.enabled} onChange={enabled => update({ enabled })}/>
    {config.enabled && <div className="space-y-4 border-t border-slate-100 pt-4">
      <button type="button" onClick={() => update({x:undefined,y:undefined,side:DEFAULT_FLOATBALL.side,yPct:DEFAULT_FLOATBALL.yPct})}
        className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200 focus-visible:ring-2 focus-visible:ring-primary/30">恢复默认位置</button>
      <label className="block text-xs text-slate-600">大小 <span className="float-right tabular-nums">{config.size}px</span>
        <input type="range" min="36" max="64" step="2" value={config.size} onChange={event => update({ size: event.target.valueAsNumber })} className="mt-2 w-full accent-primary"/></label>
      <label className="block text-xs text-slate-600">透明度 <span className="float-right tabular-nums">{Math.round(config.opacity * 100)}%</span>
        <input type="range" min="0.3" max="1" step="0.05" value={config.opacity} onChange={event => update({ opacity: event.target.valueAsNumber })} className="mt-2 w-full accent-primary"/></label>
      <BallSwitch label="颜色跟随主题" enabled={config.color === 'auto'} onChange={auto => update({ color: auto ? 'auto' : '#8b5cf6' })}/>
      {config.color !== 'auto' && <label className="flex items-center justify-between text-xs text-slate-600">自定义颜色
        <input type="color" value={config.color} onChange={event => update({ color: event.target.value })} className="h-9 w-12 rounded-lg border border-slate-200 bg-white p-1"/></label>}
    </div>}
  </div>;
}
