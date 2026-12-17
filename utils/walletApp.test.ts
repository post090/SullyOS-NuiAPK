// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import WalletApp from '../apps/WalletApp';
import type { CharWalletProfile, WalletTransaction } from '../types';
import { DB } from './db';
import { markModalOpen, MODAL_OPEN_ATTR } from './modalOpenMarker';
import { WALLET_USER_ID } from './walletOps';

vi.mock('../context/OSContext', () => ({
    useOS: () => ({
        characters: [{ id: 'a', name: '小甲' }, { id: 'b', name: '小乙' }],
        registerBackHandler: () => undefined,
        addToast: vi.fn(),
    }),
}));
vi.mock('./assetGen', () => ({ generateWalletProfile: vi.fn() }));
vi.mock('./voyage/finance', () => ({ walletCurrency: () => 'CNY', hasVoyageReserve: () => false }));

const profile: CharWalletProfile = {
    charId: 'a', generatedAt: 1, visibility: 'summary', intuition: '手头宽裕',
    accounts: [], properties: [], loans: [], valuables: [],
};
const row: WalletTransaction = {
    id: 't', charId: 'a', category: 'transfer', note: '车票', amount: -123, timestamp: 1, dateStr: '1970-01-01',
};

const node = document.createElement('div');
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function mount(visibility: CharWalletProfile['visibility'] = 'summary') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let current = { ...profile, visibility };
    const ids = vi.spyOn(DB, 'getWalletProfileIds').mockResolvedValue(new Set(['a']));
    const read = vi.spyOn(DB, 'getWalletProfile').mockImplementation(async id =>
        id === WALLET_USER_ID ? { ...profile, charId: id } : id === 'a' ? current : null);
    vi.spyOn(DB, 'saveWalletProfile').mockImplementation(async next => { current = next; });
    const transactions = vi.spyOn(DB, 'getWalletTransactions').mockResolvedValue([row]);
    const app = root = createRoot(node);
    await act(async () => app.render(createElement(WalletApp)));
    return { ids, read, transactions };
}

function button(label: string) {
    return Array.from(node.querySelectorAll('button')).find(b =>
        b.getAttribute('aria-label') === label || b.textContent?.includes(label));
}

async function click(label: string) {
    await act(async () => button(label)!.click());
}

it('摘要不取流水，切回摘要清掉明细，再开明细按需重读', async () => {
    const { transactions } = await mount();
    await click('小甲');
    expect(node.textContent).toContain('手头宽裕');
    expect(button('流水')).toBeUndefined();
    expect(transactions).not.toHaveBeenCalled();
    await click('浏览范围');
    expect(transactions).not.toHaveBeenCalled();
    await click('流水');
    expect(transactions).toHaveBeenCalledWith('a');
    expect(node.textContent).toContain('车票');
    await click('浏览范围');
    expect(button('流水')).toBeUndefined();
    expect(node.textContent).not.toMatch(/车票|1970-01-01|123/);
    expect(transactions).toHaveBeenCalledTimes(1);
    await click('浏览范围');
    expect(node.textContent).not.toContain('车票');
    await click('流水');
    expect(transactions).toHaveBeenCalledTimes(2);
});

it('切为摘要后丢弃迟到流水，我的钱包仍能查看并重试', async () => {
    const { transactions } = await mount('full');
    let finish!: (rows: WalletTransaction[]) => void;
    transactions.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click('小甲');
    await click('流水');
    await click('浏览范围');
    await act(async () => finish([row]));
    expect(node.textContent).toContain('手头宽裕');
    expect(node.textContent).not.toContain('车票');
    await click('返回');
    await click('我的钱包');
    expect(button('浏览范围')).toBeUndefined();
    transactions.mockRejectedValueOnce(new Error()).mockResolvedValue([{ ...row, charId: WALLET_USER_ID, note: '餐费' }]);
    await click('流水');
    expect(node.textContent).not.toContain('还没有流水');
    await click('重试');
    expect(transactions.mock.calls).toEqual([['a'], [WALLET_USER_ID], [WALLET_USER_ID]]);
    expect(node.textContent).toContain('餐费');
});

it('钱包角标一次只查主键', async () => {
    await DB.saveWalletProfile(profile);
    const keys = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys');
    const all = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');
    expect(await DB.getWalletProfileIds()).toEqual(new Set(['a']));
    expect(keys).toHaveBeenCalledTimes(1);
    expect(all).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
});

it('列表每次进入查一次，快速进出不被旧角标覆盖，失败可重试', async () => {
    const { ids, read, transactions } = await mount();
    expect(ids).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(button('小甲')?.textContent).toContain('已建档');
    expect(button('小乙')?.textContent).toContain('还没建档');
    await click('小乙');
    expect(button('流水')).toBeUndefined();
    expect(transactions).not.toHaveBeenCalled();
    let finish!: (keys: Set<IDBValidKey>) => void;
    ids.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click('返回');
    await click('小甲');
    ids.mockRejectedValueOnce(new Error());
    await click('返回');
    expect(node.textContent).not.toContain('还没建档');
    await click('重试');
    await act(async () => finish(new Set(['b'])));
    expect(button('小甲')?.textContent).toContain('已建档');
    expect(button('小乙')?.textContent).toContain('还没建档');
    expect(ids).toHaveBeenCalledTimes(4);
    expect(read.mock.calls).toEqual([['b'], ['a']]);
});

it('档案失败可重试，重建弹层与其他弹层全部关闭才解除悬浮球标记', async () => {
    const { read } = await mount();
    read.mockRejectedValueOnce(new Error());
    await click('小甲');
    expect(button('一键生成')).toBeUndefined();
    await click('重试');
    const marked = () => document.documentElement.hasAttribute(MODAL_OPEN_ATTR);
    await click('重Roll');
    expect(marked()).toBe(true);
    const close = markModalOpen();
    try {
        await click('算了');
        expect(marked()).toBe(true);
    } finally { close(); }
    expect(marked()).toBe(false);
    await click('重Roll');
    await act(async () => root!.unmount());
    root = undefined;
    expect(marked()).toBe(false);
});
