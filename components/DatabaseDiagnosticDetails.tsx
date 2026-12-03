import { Database } from '@phosphor-icons/react';
import DiagnosticRow from './settings/DiagnosticRow';
import React, { useState } from 'react';
import type { DatabaseFailure } from '../utils/databaseHealth';
import { databaseDiagnosticReport } from '../utils/databaseOpenDiagnostics';
import { trackEvent } from '../utils/analytics';

/** History is read only when opened/copied, including after the archive recovers. */
export default function DatabaseDiagnosticDetails({ failure, initiallyOpen = false }: {
  failure?: DatabaseFailure; initiallyOpen?: boolean;
}) {
  const [diagnostic, setDiagnostic] = useState(() => initiallyOpen ? databaseDiagnosticReport(failure) : '');
  const [copyStatus, setCopyStatus] = useState('');
  return <DiagnosticRow title="本地数据库诊断" icon={<Database size={18}/>} open={initiallyOpen || undefined} onToggle={event => {
    if (!event.currentTarget.open) return;
    setDiagnostic(databaseDiagnosticReport(failure));
    // 观察期埋点：只数设置页里手动展开的，故障页默认展开不算
    if (!initiallyOpen) trackEvent('展开本地数据库诊断');
  }}>
    <p className="mt-2 leading-relaxed">记录仅保存在本机，不含聊天、角色或密钥。恢复后仍可复制。</p>
    <textarea aria-label="数据库诊断" readOnly value={diagnostic}
      className="mt-2 h-44 w-full select-text rounded-lg border border-slate-200 bg-white p-2 font-mono font-normal text-xs" />
    <button type="button" className="mt-2 rounded-lg border border-slate-200 px-3 py-2" onClick={async () => {
      const latest = databaseDiagnosticReport(failure);
      setDiagnostic(latest);
      trackEvent('复制本地数据库诊断', { 位置: initiallyOpen ? '数据库故障页' : '设置页' });
      try { await navigator.clipboard.writeText(latest); setCopyStatus('已复制，可发给开发者排查'); }
      catch { setCopyStatus('请长按或选中上方文字复制'); }
    }}>复制诊断</button>
    <span role="status" className="mt-2 block">{copyStatus}</span>
  </DiagnosticRow>;
}
