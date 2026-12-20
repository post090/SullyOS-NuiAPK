// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import MemoryMigrationChunks from '../../components/MemoryMigrationChunks';

it('旧记忆的月份预览保留折叠区的选择，短列表不用展开', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const div = document.createElement('div');
    const root = createRoot(div);
    const chunks = ['2002-06', '2026-09', '2026-10', '2026-11'].map(month => ({ key: month + ' 上旬', count: 1 }));
    function Picker({ start }: { start: number }) {
        const [selected, setSelected] = useState(new Set<string>());
        return React.createElement(MemoryMigrationChunks, { chunks: chunks.slice(start), selected, onChange: setSelected, disabled: false });
    }
    const toggle = () => act(() => div.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click());
    const old = () => div.querySelector<HTMLButtonElement>('[aria-label="2002-06"] button');
    try {
        act(() => root.render(React.createElement(Picker, { start: 1 })));
        expect(div.querySelector('[aria-expanded]')).toBeNull();
        act(() => root.render(React.createElement(Picker, { start: 0 })));
        expect(div.textContent).toContain('全部月份');
        expect(div.textContent).toContain('2026-11');
        expect(old()).toBeNull();
        toggle();
        act(() => old()!.click());
        toggle();
        expect(old()).toBeNull();
        expect(div.textContent).toContain('已选 1 个分块（含已折叠的 1 块）');
        toggle();
        expect(old()!.getAttribute('aria-pressed')).toBe('true');
        toggle();
        act(() => div.querySelector('button')!.click());
        expect(div.textContent).toContain('全部月份');
    } finally {
        act(() => root.unmount());
        vi.unstubAllGlobals();
    }
});
