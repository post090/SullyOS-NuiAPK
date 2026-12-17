// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AppID } from '../types';
import { DB } from './db';
import * as reads from './launcherWidgetReads/archive';
import { useWidgetRead } from '../components/launcher/widgetData/useWidgetRead';
import { useMonthLedger } from '../components/launcher/widgetData';
import { useBankToday } from '../components/launcher/widgetData/life';
import { useStudyProgress, useApiUsageToday } from '../components/launcher/widgetData/archive';

const os = vi.hoisted(() => ({ activeApp: '' as AppID, isDataLoaded: true }));
vi.mock('../context/OSContext', () => ({ useOS: () => os }));
it('桌面常驻时暂停隐藏读取，返回后刷新收支、学习与用量，切人和旧结果不串读', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    const host = document.createElement('div');
    const root = createRoot(host);
    let n = 1;
    const transactions = vi.spyOn(DB,'getAllTransactions').mockResolvedValue([]);
    vi.spyOn(DB,'getBankState').mockImplementation(async () => ({ config:{ currencySymbol:'币'+n,dailyBudget:n } } as any));
    vi.spyOn(reads,'readLatestCourseDigest').mockImplementation(async () => [1,'课'+n,'',n,0,1] as const as import('./db').CourseWidgetDigest);
    vi.spyOn(reads,'readApiUsageDay').mockImplementation(async () => ({calls:n,tokens:0,failures:0}));
    let release!: (value: string) => void;
    let key = '甲';
    const pending = new Promise<string>(resolve => { release=resolve; });
    function Probe({preview}: {preview:boolean}) {
        const person = useWidgetRead(preview ? null : key, async () => n === 1 ? pending : key+n);
        return h('p',null,[useMonthLedger(preview)?.currency,useBankToday(preview)?.budget,
            useStudyProgress(preview)?.title,useApiUsageToday(preview)?.calls,person].join('/'));
    }
    const render = async (preview=false) => act(async () => root.render(h(Probe,{preview})));
    try {
        os.activeApp=AppID.Launcher;
        await render(true);
        expect(transactions).not.toHaveBeenCalled();
        await render();
        expect(host.textContent).toBe('币1/1/课1/1/');
        os.activeApp=AppID.Chat;
        await render();
        n=2;
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(transactions).toHaveBeenCalledTimes(2);
        os.activeApp=AppID.Launcher;
        await render();
        expect(host.textContent).toBe('币2/2/课2/2/甲2');
        n=1;
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        n=3;
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await act(async () => release('过时'));
        expect(host.textContent).toBe('币3/3/课3/3/甲3');
        key='乙';
        await render();
        expect(host.textContent).toBe('币3/3/课3/3/乙3');
    } finally {
        act(() => root.unmount());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
