// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import XhsStockApp from '../apps/XhsStockApp';

const read = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ DB: { getXhsStockImages: read } }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));
vi.mock('../context/OSContext', () => ({ useOS: () => ({ registerBackHandler: () => undefined }) }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    read.mockReset();
    host = document.createElement('div');
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
});

it('图库首次读取失败和重试期间不显示空库，成功读取空数组才显示', async () => {
    let finish!: (rows: []) => void;
    read.mockRejectedValueOnce(new Error()).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await act(async () => root.render(React.createElement(XhsStockApp)));
    expect(host.textContent).toContain('图库读取失败');
    expect(host.textContent).not.toContain('还没有囤图');
    await act(async () => host.querySelector<HTMLButtonElement>('[role=status] button')!.click());
    expect(host.textContent).toContain('正在读取图库');
    expect(host.textContent).not.toContain('还没有囤图');
    await act(async () => finish([]));
    expect(host.textContent).toContain('还没有囤图');
    expect(read).toHaveBeenCalledTimes(2);
});

it('重试读到图片时按入库时间倒序恢复', async () => {
    read.mockRejectedValueOnce(new Error()).mockResolvedValueOnce([1, 2].map(id => ({
        id: String(id), addedAt: id, tags: ['测试'], url: '/fixture-' + id, usedCount: 0,
    })));
    await act(async () => root.render(React.createElement(XhsStockApp)));
    await act(async () => host.querySelector<HTMLButtonElement>('[role=status] button')!.click());
    expect(Array.from(host.querySelectorAll('img'), img => img.getAttribute('src'))).toEqual(['/fixture-2', '/fixture-1']);
    expect(host.querySelector('[role=status]')).toBeNull();
});
