// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it('keeps the APK chat at the native window height through focus, IME resize, hide and resume', async () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android WebView');
    vi.stubGlobal('innerHeight', 850);
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 16));
    const viewport = Object.assign(new EventTarget(), { height: 850, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const bar = document.createElement('div');
    bar.className = 'sully-chat-inputbar';
    const field = document.createElement('textarea');
    field.className = 'sully-chat-textarea';
    field.scrollIntoView = vi.fn();
    bar.append(field);
    document.body.append(bar);
    const expectHeight = (height: number) => {
        for (const key of ['--app-height', '--app-visible-height', '--visual-viewport-height']) {
            expect(document.documentElement.style.getPropertyValue(key), key).toBe(height + 'px');
        }
    };
    const keyboard = (event: string, keyboardHeight: number) =>
        window.dispatchEvent(Object.assign(new Event(event), { keyboardHeight }));
    const nativeResize = (height: number) => {
        window.innerHeight = height;
        window.dispatchEvent(new Event('resize'));
    };
    const visualResize = (height: number, offsetTop: number) => {
        Object.assign(viewport, { height, offsetTop });
        viewport.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('scroll'));
    };

    const { installIOSStandaloneWorkaround } = await import('./iosStandalone');
    installIOSStandaloneWorkaround({ nativeFitsIme: true });
    field.focus();
    keyboard('keyboardWillShow', 320);
    visualResize(530, 90); // The visual event can arrive before the WebView layout.
    expectHeight(850);
    nativeResize(530);
    keyboard('keyboardDidShow', 320);
    for (const staleHeight of [850, 510, 530]) {
        visualResize(staleHeight, 70);
        expectHeight(530);
    }
    expect(document.body.classList.contains('ios-keyboard-open')).toBe(true);
    nativeResize(490); // Candidate row opens while composing.
    expectHeight(490);
    vi.advanceTimersByTime(50);
    expect(field.scrollIntoView).not.toHaveBeenCalled();
    expect(window.scrollTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
    const readerSwipe = new Event('touchmove', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(readerSwipe);
    expect(readerSwipe.defaultPrevented).toBe(false);

    bar.remove(); // Pairing or navigating away can remove the focused field.
    keyboard('keyboardDidHide', 0);
    expectHeight(490);
    nativeResize(850);
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expectHeight(850);
    expect(document.body.classList.contains('ios-keyboard-open')).toBe(false);
    keyboard('keyboardDidShow', 0); // Floating keyboard without bottom overlap.
    expectHeight(850);
    expect(document.body.classList.contains('ios-keyboard-open')).toBe(false);

    // Android can dismiss the IME in the background without a JS hide event.
    keyboard('keyboardDidShow', 320);
    nativeResize(530);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    window.innerHeight = 850;
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expectHeight(850);
    expect(document.body.classList.contains('ios-keyboard-open')).toBe(false);
});
