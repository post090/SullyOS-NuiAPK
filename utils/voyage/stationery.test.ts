// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import VoyageApp from '../../apps/VoyageApp';
import { AppID } from '../../types';
import { appShortcutLaunch } from '../appShortcutLaunch';
import { handleLocalBack } from '../localBackHandlers';
import { DB } from '../db';
import * as invitations from './invitations';
import { VOYAGE_CONTEXT_PREFIX, type VoyageMood } from './letter';

const theme = vi.hoisted(() => ({ darkMode: false }));
const navigation = vi.hoisted(() => ({openApp:vi.fn(),setActiveCharacterId:vi.fn()}));

vi.mock('../../context/OSContext', () => ({
    useOS: () => ({
        characters: [
            { id: 'reader', name: '收件人', avatar: '', systemPrompt: '第一位的主提示词' },
            { id: 'guest', name: '旅伴', avatar: '', systemPrompt: '第二位的主提示词' },
        ],
        theme, activeCharacterId: 'reader', ...navigation,
    }),
}));

it('returns from the exact invitation to the chat message that opened it',async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    const origin = {characterId:'reader',messageId:712};
    vi.spyOn(invitations,'listInvitations').mockResolvedValue([{id:'original',charId:'reader',occasion:'birthday',sentAt:1,note:'生日快乐！'}]);
    appShortcutLaunch.request({appId:AppID.Voyage,resourceId:'original',characterId:'reader',returnToChat:origin});
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(React.createElement(VoyageApp)));
        await act(async () => {expect(handleLocalBack()).toBe(true);});
        expect(navigation.openApp).toHaveBeenCalledWith(AppID.Chat);
        expect(appShortcutLaunch.consume(AppID.Chat)?.returnToChat).toEqual(origin);
    } finally { await act(async () => root.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it.each([false, true])('keeps each traveller’s settings on the same stationery as the invitation (dark mode %s)', async darkMode => {
    theme.darkMode = darkMode;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(invitations, 'listInvitations').mockResolvedValue([]);
    vi.spyOn(DB, 'getAsset').mockImplementation(async key => key === VOYAGE_CONTEXT_PREFIX + 'guest'
        ? JSON.stringify({ mode: 'custom', prompt: '第二位的手写资料', extraNote: '', worldbookIds: [] }) : null);
    const host = document.createElement('div');
    const root = createRoot(host);
    const sheet = document.createElement('style');
    sheet.textContent = ['components/voyage/paperPalette.css', 'components/voyage/VoyageInvitation.css', 'apps/voyage.css']
        .map(file => readFileSync(resolve(__dirname, '../..', file), 'utf8')).join('\n');
    document.head.append(sheet);
    document.body.append(host);
    function fill(selector: string) {
        const style = getComputedStyle(host.querySelector(selector)!);
        // jsdom preserves background shorthand when its value is a CSS variable.
        return style.background || style.backgroundColor;
    }
    try {
        await act(async () => root.render(React.createElement(VoyageApp)));
        const open = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '策划资料')!;
        await act(async () => open.click());
        const ticket = host.querySelector<HTMLSelectElement>('select[aria-label="选择角色"]')!;
        expect(ticket.value).toBe('reader');
        expect(host.querySelector('.voyage-ticket-name strong')?.textContent).toBe('收件人');
        expect(host.querySelector('pre')?.textContent).toBe('【角色主提示词】\n第一位的主提示词');
        await act(async () => {
            ticket.value = 'guest';
            ticket.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(host.querySelector('.voyage-ticket-name strong')?.textContent).toBe('旅伴');
        expect(host.querySelector<HTMLInputElement>('input[type=radio]:checked')?.value).toBe('custom');
        expect(host.querySelector('textarea')?.value).toBe('第二位的手写资料');
        expect(host.querySelector('pre')?.textContent).toBe('【自定义提示词】\n第二位的手写资料');
        expect(host.textContent).not.toContain('·');
        expect(host.querySelector('.voyage-app')?.classList.contains('voyage-dark')).toBe(darkMode);
        const paper = fill('.voyage-ticket');
        const selected = fill('input[type=radio]:checked + span');
        expect(fill('.voyage-note')).toBe(paper);
        expect(selected).not.toBe(paper);
        expect(host.querySelector('.voyage-reference button')).toBeNull();
        const icons = host.querySelectorAll('.voyage-index-icon');
        expect(icons).toHaveLength(2);
        for (const icon of icons) {
            expect(getComputedStyle(icon).color).toBe(getComputedStyle(host.querySelector('.voyage-note-title svg')!).color);
            expect(getComputedStyle(icon).backgroundColor).toBe('rgba(0, 0, 0, 0)');
        }
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!.click());
        expect(host.querySelector('h1')?.textContent).toBe('旅迹');
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="写旅行邀请"]')!.click());
        expect(fill('.voyage-invite-panel')).toBe(paper);
        expect(fill('.voyage-switch [aria-pressed="true"]')).toBe(selected);
        expect(fill('main > button')).toContain('--voyage-honey');
        expect(fill('main > button')).not.toBe(selected);
        expect(host.querySelector('.voyage-invite-letter')?.getAttribute('data-occasion')).toBe('gift');
        const companions = host.querySelector('.voyage-companions')!;
        expect(companions.querySelector('[aria-pressed=true]')?.textContent).toBe('让你决定');
        const solo = Array.from(companions.querySelectorAll('button')).find(b => b.textContent === '这次不同行')!;
        await act(async () => solo.click());
        expect(solo.getAttribute('aria-pressed')).toBe('true');
        expect(host.querySelector('.voyage-invite-panel p')?.textContent).toContain('这次我不同行');
        const cutEdge = () => getComputedStyle(host.querySelector('.voyage-invite-panel')!).getPropertyValue('--invite-cut');
        const ticketEdge = cutEdge();
        expect(ticketEdge).toContain('radial-gradient');
        await act(async () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === '生日赠礼')!.click());
        expect(host.querySelector('.voyage-invite-letter')?.getAttribute('data-occasion')).toBe('birthday');
        expect(host.querySelector('.voyage-invite-script')?.textContent).toBe('Happy Birthday');
        expect(fill('.voyage-invite-panel')).toBe(paper);
        expect(cutEdge()).toContain('radial-gradient');
        expect(cutEdge()).not.toBe(ticketEdge);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        sheet.remove();
        theme.darkMode = false;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it('turns a page on a tap, respects reduced motion, and opens a linked letter without an entrance animation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let reduceMotion = false;
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: no-preference)' && !reduceMotion }));
    const oldAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    vi.spyOn(invitations, 'listInvitations').mockResolvedValue([{
        id: 'letter', charId: 'reader', occasion: 'gift', sentAt: 1, note: '',
    }]);
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        appShortcutLaunch.request({ appId: AppID.Voyage, characterId: 'reader', resourceId: 'letter' });
        await act(async () => root.render(React.createElement(VoyageApp)));
        expect(host.querySelector('h1')?.textContent).toBe('邀请详情');
        expect(animate).not.toHaveBeenCalled();
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!.click());
        expect(host.querySelector('h1')?.textContent).toBe('旅迹');
        expect(animate).toHaveBeenCalledOnce();
        reduceMotion = true;
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="写旅行邀请"]')!.click());
        expect(host.querySelector('h1')?.textContent).toBe('写邀请');
        expect(animate).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        if (oldAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', oldAnimate);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it('uses the same paper in a chat card, a detached reading sheet and the travel album in both themes', () => {
    const host = document.createElement('div');
    const sheet = document.createElement('style');
    sheet.textContent = readFileSync(resolve(__dirname, '../../components/voyage/paperPalette.css'), 'utf8');
    document.head.append(sheet);
    document.body.append(host);
    try {
        for (const dark of [false, true]) {
            const mode = dark ? ' voyage-dark' : '';
            host.innerHTML = `<div class="voyage-app${mode}"></div><div data-voyage-theme="${dark ? 'dark' : ''}">
                <button class="voyage-invite-message"></button><button class="voyage-share"></button><button class="voyage-receipt-note"></button></div>
                <section class="voyage-app voyage-plan-preview${mode}"></section><header class="voyage-album-bar${mode}"></header>
                <section class="voyage-photo-album${mode}"></section>`;
            const surfaces = host.querySelectorAll('[class]');
            for (const surface of surfaces) {
                const palette = getComputedStyle(surface);
                expect(palette.getPropertyValue('--voyage-face').trim()).toBe(dark ? '#33302c' : '#fffdf8');
                expect(palette.getPropertyValue('--voyage-text').trim()).toBe(dark ? '#f3ede1' : '#33302b');
            }
        }
    } finally { host.remove(); sheet.remove(); }
});

it.each([undefined, '慢悠悠'] satisfies (VoyageMood | undefined)[])('shows only the sticker the recipient put on the reply (%s)', async moodSticker => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(invitations, 'listInvitations').mockResolvedValue([{
        id: 'letter', charId: 'reader', sentAt: 1, occasion: 'gift', note: '',
        reply: { at: 2, decision: 'accept', text: '我想去走走。', moodSticker },
        ...(moodSticker && { approvedPlan: { version: 1, digest: 'a'.repeat(64), content: {
            destination: '河口', outline: '沿河散步', weather: '出发前再核对预报', alternatives: '雨天可去展厅', sources: [],
        } } }),
    }]);
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(React.createElement(VoyageApp)));
        const letter = await vi.waitFor(() => {
            const row = Array.from(host.querySelectorAll('button')).find(button => button.querySelector('strong')?.textContent === '收件人');
            expect(row).toBeDefined();
            return row!;
        });
        await act(async () => letter.click());
        expect(host.textContent).toContain('我想去走走。');
        const sticker = host.querySelector('[data-mood]');
        expect(sticker?.textContent).toBe(moodSticker);
        expect(sticker?.getAttribute('aria-label')).toBe(moodSticker && '回信心情贴纸 ' + moodSticker);
        expect(host.textContent).not.toContain('·');
        if (moodSticker) {
            expect(host.querySelector('h1')?.textContent).toBe('旅途手帐');
            expect(host.querySelector('.voyage-book-title')?.textContent).toContain('出发前');
            const open = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('查看行程'));
            await act(async () => open!.click());
            expect(host.querySelector('h1')?.textContent).toBe('行程册');
            expect(host.querySelector('.voyage-weather')?.textContent).toContain('出发前再核对预报');
            await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!.click());
            expect(host.querySelector('h1')?.textContent).toBe('旅途手帐');
        }
    } finally {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});
