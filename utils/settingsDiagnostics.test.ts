// @vitest-environment jsdom
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import SystemErrorDiagnosticDetails from '../components/SystemErrorDiagnosticDetails';
import DatabaseDiagnosticDetails from '../components/DatabaseDiagnosticDetails';
import StartupDiagnosticDetails from '../components/StartupDiagnosticDetails';

vi.mock('../context/OSContext', () => ({ useOS: () => ({ systemLogs: [], clearLogs: vi.fn() }) }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('./databaseOpenDiagnostics', () => ({ databaseDiagnosticReport: vi.fn(() => '本机测试记录') }));

it('诊断行按需读取本机记录，保留键盘可展开的摘要、计数和复制入口', async () => {
  const { databaseDiagnosticReport } = await import('./databaseOpenDiagnostics');
  const root = createRoot(document.createElement('div'));
  const panel = React.createRef<HTMLDivElement>();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => root.render(createElement('div', { ref: panel },
      createElement(SystemErrorDiagnosticDetails), createElement(DatabaseDiagnosticDetails), createElement(StartupDiagnosticDetails))));
    const rows = [...panel.current!.querySelectorAll('details')];
    expect(rows.map(row => row.querySelector('summary')!.textContent)).toEqual(['运行错误记录0 条', '本地数据库诊断', '网页启动诊断']);
    expect(rows.every(row => !row.open)).toBe(true);
    expect(databaseDiagnosticReport).not.toHaveBeenCalled();
    await act(async () => { rows[1].open = true; rows[1].dispatchEvent(new Event('toggle')); });
    expect(rows[1].querySelector('textarea')!.value).toBe('本机测试记录');
    expect(rows[1].querySelector('button')!.textContent).toBe('复制诊断');
    expect(rows[2].open).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
