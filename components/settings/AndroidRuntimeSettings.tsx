import React, { useCallback, useEffect, useRef, useState } from 'react';
import Switch from '../os/Switch';
import {
  getNativeChatRuntimeUserEnabled, getNativeRuntimeUserEnabled, getNativeSystemStatus,
  getPersistentNativeRuntimeUserEnabled, isNativeRuntimeAvailable, openBatterySettings,
  openNativeNotificationSettings, requestBatteryOptimizationExemption, requestNativeNotificationPermission,
  setNativeChatRuntimeUserEnabled, setNativeRuntimeUserEnabled, setPersistentNativeRuntimeUserEnabled,
  type NativeSystemStatus,
} from '../../utils/runtime/nativeRuntime';

const action = 'shrink-0 rounded-full bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-50';

export default function AndroidRuntimeSettings({ addToast }: {
  addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}) {
  const [enabled, setEnabled] = useState(getPersistentNativeRuntimeUserEnabled);
  const [chat, setChat] = useState(getNativeChatRuntimeUserEnabled);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [available, setAvailable] = useState<boolean>();
  const [status, setStatus] = useState<NativeSystemStatus | null>(null);
  const request = useRef(0);
  const refresh = useCallback(async (probe = false) => {
    const id = ++request.current;
    setChecking(true);
    const [connected, snapshot] = await Promise.all([isNativeRuntimeAvailable(probe), getNativeSystemStatus()]);
    if (id !== request.current) return;
    setEnabled(getPersistentNativeRuntimeUserEnabled());
    setChat(getNativeChatRuntimeUserEnabled());
    setAvailable(connected);
    setStatus(snapshot);
    setChecking(false);
    return snapshot;
  }, []);
  useEffect(() => {
    const onReturn = () => { if (!document.hidden) void refresh(true); };
    void refresh(true);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('sully-persistent-runtime-changed', onReturn);
    return () => {
      ++request.current;
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('sully-persistent-runtime-changed', onReturn);
    };
  }, [refresh]);

  const askBattery = async () => {
    if (!(await requestBatteryOptimizationExemption())) addToast('请在电池设置中允许后台运行', 'info');
  };
  const toggleService = async (next: boolean) => {
    setBusy(true);
    try {
      await setPersistentNativeRuntimeUserEnabled(next);
      setEnabled(next);
      if (!next) return;
      if (!(await requestNativeNotificationPermission())) {
        addToast('后台运行已开启，通知尚未授权', 'info');
        return;
      }
      const current = await refresh();
      if (current && !current.batteryOptimizationIgnored && !document.hidden) await askBattery();
    } catch {
      addToast(next ? '后台运行未开启，请检查系统状态' : '后台运行未关闭，请刷新后再试', 'error');
    } finally {
      setBusy(false);
      void refresh();
    }
  };
  const notifications = status?.notificationsEnabled && status.postNotificationGranted;
  const mismatch = status && status.persistentEnabled !== enabled;
  return <div className="space-y-3 text-sm text-slate-700">
    <div className="divide-y divide-slate-100">
      <div className="flex items-center justify-between gap-4 py-3">
        <div>
          <p className="font-semibold">允许后台运行</p>
          {busy && <p role="status" className="mt-1 text-xs text-primary-text">正在切换</p>}
        </div>
        <Switch aria-label="允许后台运行" checked={enabled} disabled={busy || !available} onChange={toggleService} />
      </div>
      <div className="flex items-center justify-between gap-4 py-3">
        <span className="font-semibold">主聊天原生请求</span>
        <Switch aria-label="主聊天原生请求" checked={chat} disabled={!available} onChange={next => {
          try {
            setNativeChatRuntimeUserEnabled(next);
            setChat(next);
          } catch { addToast('聊天请求设置未保存', 'error'); }
        }} />
      </div>
    </div>
    <div className="space-y-3 rounded-2xl border border-slate-100 bg-slate-50/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">系统状态</h3>
        <button type="button" disabled={checking || busy} className={action} onClick={() => void refresh(true)}>{checking ? '检查中' : '刷新'}</button>
      </div>
      {available === false && <div className="flex items-center justify-between gap-2 text-xs text-amber-700" role="alert">
        {getNativeRuntimeUserEnabled() ? '未连接安卓服务' : <>安卓服务已停用<button type="button" className={action} onClick={() => {
          try { setNativeRuntimeUserEnabled(true); void refresh(true); }
          catch { addToast('未能启用安卓服务', 'error'); }
        }}>启用服务</button></>}
      </div>}
      {mismatch && !busy && <div className="flex items-center justify-between gap-2 text-xs text-amber-700" role="alert">
        后台设置尚未生效
        <button type="button" className={action} disabled={!available} onClick={() => void toggleService(enabled)}>重新应用</button>
      </div>}
      {!status && !checking && <p role="status" className="text-xs text-amber-700">未能读取系统状态</p>}
      <div className="flex items-center justify-between gap-2">
        <div>
          <p>系统通知</p>
          {status && <span className={notifications ? 'text-xs text-slate-500' : 'text-xs text-amber-700'}>
            {!status.postNotificationGranted ? '未授权' : notifications ? '已开启' : '已关闭'}
          </span>}
        </div>
        <button type="button" className={action} onClick={() => void openNativeNotificationSettings().catch(() => addToast('未能打开通知设置', 'error'))}>通知设置</button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <div>
          <p>电池优化</p>
          {status && <span className={status.batteryOptimizationIgnored ? 'text-xs text-slate-500' : 'text-xs text-amber-700'}>
            {status.batteryOptimizationIgnored ? '不受限制' : '可能延迟后台消息'}
          </span>}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {status && !status.batteryOptimizationIgnored && <button type="button" className={action} onClick={askBattery}>申请忽略</button>}
          <button type="button" className={action} onClick={() => void openBatterySettings().catch(() => addToast('未能打开电池设置', 'error'))}>电池设置</button>
        </div>
      </div>
    </div>
    <details className="rounded-xl px-1 text-xs leading-relaxed text-slate-500">
      <summary className="cursor-pointer rounded-lg py-2 font-semibold text-primary-text hover:underline focus-visible:ring-2 focus-visible:ring-primary-text">锁屏后哪些功能能继续运行？</summary>
      <p>后台运行可让主动消息、彼方和家园定时任务在锁屏后继续。开启主聊天原生请求，支持的对话接口可由安卓接收回复。省电和自启动限制可能让通知延迟。</p>
    </details>
  </div>;
}
