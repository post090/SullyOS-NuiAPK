// @vitest-environment jsdom
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import InstantChatReview from '../components/chat/InstantChatReview';
import { clearInstantChatPending, getInstantChatRound, setInstantChatPending } from './instantChatPending';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const dialog = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useConfirmDialog', () => ({ useConfirmDialog: () => ({ requestConfirm:dialog, confirmDialog:null }) }));
vi.mock('./amsgInstantChat', async () => {
    const pending = await import('./instantChatPending');
    return { abandonInstantChatQuery: pending.clearInstantChatPending };
});
vi.mock('./activeMsgRuntime', () => ({ runInstantChatStatusCheck: vi.fn() }));

it('显示当前角色的待查轮次，核对不重发，取消放弃不丢记录，确认只影响原轮', async () => {
    const runtime = await import('./activeMsgRuntime');
    const container = document.createElement('div');
    const root = createRoot(container);
    const btn = (text:string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent === text)!;
    setInstantChatPending('other','hidden',200,'乙',undefined,{ unconfirmed:true });
    setInstantChatPending('one','old',201,'甲',undefined,{ unconfirmed:true });
    setInstantChatPending('one','new',202,'甲');
    try {
        await act(async () => root.render(createElement(InstantChatReview, { charId:'one', enabled:true })));
        expect(container.querySelectorAll('button')).toHaveLength(2);
        await act(async () => btn('核对进度').click());
        expect(runtime.runInstantChatStatusCheck).toHaveBeenCalledOnce();
        dialog.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await act(async () => btn('放弃核对').click());
        expect(dialog.mock.calls[0][0].message).toContain('重复计费');
        expect(getInstantChatRound('one','old')).toBeTruthy();
        await act(async () => btn('放弃核对').click());
        expect(getInstantChatRound('one','old')).toBeUndefined();
        expect(container.textContent).toBe('');
        expect(getInstantChatRound('one','new')).toBeTruthy();
        expect(getInstantChatRound('other','hidden')).toBeTruthy();
    } finally {
        act(() => root.unmount());
        clearInstantChatPending('one','new');
        clearInstantChatPending('other','hidden');
    }
});
