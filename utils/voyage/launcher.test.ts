// @vitest-environment jsdom
import React, { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import Launcher from '../../apps/Launcher';
import AppIcon from '../../components/os/AppIcon';
import { INSTALLED_APPS } from '../../constants';
import { OSPreviewProvider } from '../../context/OSContext';
import { AppID, type CharacterProfile, type OSTheme } from '../../types';
import { DB } from '../db';
import { sendInvitation } from './invitations';

vi.mock('../../context/OSContext', async () => {
    const { createContext, useContext } = await import('react');
    const context = createContext<unknown>(null);
    return { OSPreviewProvider: context.Provider, useOS: () => useContext(context), useOSOptional: () => useContext(context), isPaperWallpaper: () => false };
});

const Voyage = React.lazy(() => import('../../apps/VoyageApp'));

function clickFromTouch(element: HTMLElement) {
    for (const type of ['pointerdown', 'pointerup']) {
        const pointer = new MouseEvent(type, { bubbles: true });
        Object.defineProperties(pointer, { pointerType: { value: 'touch' }, pointerId: { value: 1 } });
        element.dispatchEvent(pointer);
    }
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(click, 'sourceCapabilities', { value: { firesTouchEvents: true } });
    element.dispatchEvent(click);
}

it('opens the desktop Voyage icon and renders saved letters after a previous desktop swipe', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({
        matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }));
    const traveler: CharacterProfile = { id: 'desktop-traveler', name: '测试旅人', description: '', avatar: '', memories: [], systemPrompt: '' };
    await DB.saveCharacter(traveler);
    await sendInvitation('desktop-test-letter', traveler.id, 'gift', '去看看海。');
    const theme: Partial<OSTheme> = { launcherAppOrder: [AppID.Voyage], launcherMusicVisible: false };
    const context = {
        characters: [traveler], customIcons: {}, theme, unreadMessages: {}, isDataLoaded: false,
        updateTheme: vi.fn(), addToast: vi.fn(), registerBackHandler: () => () => {},
        handleBack: vi.fn(), virtualTime: { hours: 10, minutes: 30 }, userProfile: { name: '旅伴' },
    };
    function TestPhone() {
        const [activeApp, openApp] = useState(AppID.Launcher);
        const value = { ...context, activeApp, openApp, closeApp: () => openApp(AppID.Launcher) };
        return createElement(OSPreviewProvider, { value: value as React.ComponentProps<typeof OSPreviewProvider>['value'] },
            activeApp === AppID.Launcher ? createElement(Launcher) :
                createElement(React.Suspense, { fallback: null }, createElement(Voyage)));
    }
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(TestPhone)));
        const icon = Array.from(host.querySelectorAll('button')).find(button => button.textContent === '旅迹');
        expect(icon).toBeDefined();
        const pages = host.querySelector('.launcher-pages');
        expect(pages).not.toBeNull();
        // jsdom does not track pointer capture for synthetic pointer events.
        Object.defineProperty(host.querySelector('.launcher-desktop'), 'hasPointerCapture', { value: () => false });
        await act(async () => {
            pages!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 20 }));
            pages!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 80 }));
            pages!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 80 }));
            clickFromTouch(icon!);
        });
        await vi.waitFor(() => expect(host.querySelector('h1')?.textContent).toBe('旅迹'));
        await vi.waitFor(() => expect(host.textContent).toContain('测试旅人'));
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});

it('uses the current icon action after leaving desktop editing', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    const app = INSTALLED_APPS.find(item => item.id === AppID.Voyage)!;
    const open = vi.fn();
    // The same context value lets AppIcon use its memo comparison, as in a layout-only update.
    const value = { customIcons: {}, theme: {} } as React.ComponentProps<typeof OSPreviewProvider>['value'];
    const render = (editing: boolean) => createElement(OSPreviewProvider, { value },
        createElement(AppIcon, { app, onClick: editing ? () => {} : open }));
    try {
        await act(async () => root.render(render(true)));
        await act(async () => root.render(render(false)));
        await act(async () => host.querySelector('button')!.click());
        expect(open).toHaveBeenCalledTimes(1);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
    }
});
