import { expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Exercise the actual handler without mounting the call's audio/AI providers.
const source = readFileSync('apps/CallApp.tsx', 'utf8');
const handler = source.slice(source.indexOf('  const startUserCamera ='), source.indexOf('  const chooseFakeUserCameraImage ='));
function fixture(getUserMedia: any) {
    const old = { getTracks: () => [{ stop: vi.fn() }] };
    const stop = vi.fn(); old.getTracks = () => [{ stop }];
    const state: any = {
        userCameraLoading: false, userCameraFacing: 'user', navigator: { mediaDevices: { getUserMedia } },
        userCameraRequestRef: { current: 0 }, userCameraStreamRef: { current: old }, captureModeRef: { current: undefined },
        userCameraVideoRef: { current: { srcObject: old } }, setUserCameraLoading: vi.fn(),
        clearDetectedUserEmotion: vi.fn(), setReopenCamera: vi.fn(), setUserCameraFacing: vi.fn(), setUserCameraMode: vi.fn(),
        setShowUserCameraModePicker: vi.fn(), preloadUserCameraEmotionDetector: async () => {},
        releaseUserCameraEmotionDetector: vi.fn(), addToast: vi.fn(), stopUserCamera: vi.fn(),
    };
    const js = ts.transpile(handler + '\nreturn startUserCamera;', { target: ts.ScriptTarget.ES2022 });
    return { state, stop, run: new Function(...Object.keys(state), js)(...Object.values(state)) };
}
const stream = () => {
    const track = { stop: vi.fn(), getSettings: () => ({ facingMode: 'environment' }), addEventListener: vi.fn() };
    return { active: true, getTracks: () => [track], getVideoTracks: () => [track], track };
};
it('releases the old lens before opening the rear lens and preserves snapshot mode', async () => {
    const next = stream();
    const f = fixture(vi.fn(async () => { expect(f.stop).toHaveBeenCalledOnce(); return next; }));
    await f.run('snapshot', 'environment');
    expect(f.state.navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.objectContaining({ facingMode: { ideal: 'environment' } }) }));
    expect(f.state.setUserCameraFacing).toHaveBeenCalledWith('environment');
    expect(f.state.setUserCameraMode).toHaveBeenCalledWith('snapshot');
    expect(f.state.userCameraStreamRef.current).toBe(next);
    expect(f.state.setReopenCamera).toHaveBeenLastCalledWith(undefined);
    const ended = next.track.addEventListener.mock.calls.find(([type]) => type === 'ended')![1];
    ended();
    expect(f.state.stopUserCamera).toHaveBeenCalledOnce();
    expect(f.state.setReopenCamera).toHaveBeenLastCalledWith('snapshot');
});
it('ignores an old lens ending and offers reopening the selected mode after a current failure', async () => {
    const first = stream();
    const f = fixture(vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(stream()).mockRejectedValueOnce(Error('camera busy')));
    await f.run('snapshot', 'environment');
    await f.run('snapshot', 'user');
    first.track.addEventListener.mock.calls.find(([type]) => type === 'ended')![1]();
    expect(f.state.stopUserCamera).not.toHaveBeenCalled();
    await f.run('emotion', 'user');
    expect(f.state.setReopenCamera).toHaveBeenLastCalledWith('emotion');
});

it('stops a late stream after the call has invalidated its request', async () => {
    let finish: any;
    const f = fixture(() => new Promise(resolve => { finish = resolve; }));
    const pending = f.run('emotion', 'environment');
    f.state.userCameraRequestRef.current++;
    const next = stream(); finish(next); await pending;
    expect(next.track.stop).toHaveBeenCalledOnce();
    expect(f.state.setUserCameraMode).not.toHaveBeenCalled();
});
it('a stale rejection cannot shut down a newer camera', async () => {
    let reject: any;
    const f = fixture(() => new Promise((_, fail) => { reject = fail; }));
    const pending = f.run('snapshot', 'environment');
    f.state.userCameraRequestRef.current++; reject(Error('late')); await pending;
    expect(f.state.stopUserCamera).not.toHaveBeenCalled();
    expect(f.state.addToast).not.toHaveBeenCalled();
});

it('backgrounding during permission releases the late camera and keeps a manual reopen choice', async () => {
    let finish!: (value: ReturnType<typeof stream>) => void;
    const f = fixture(vi.fn(() => new Promise<ReturnType<typeof stream>>(resolve => { finish = resolve; })));
    const pending = f.run('snapshot');
    expect(f.state.setShowUserCameraModePicker).toHaveBeenCalledWith(false);
    const state = { ...f.state, document: { hidden: true }, isListeningRef: { current: false },
        setDetectedUserEmotion: vi.fn(), discardTake: vi.fn() };
    const stop = source.slice(source.indexOf('  const stopUserCamera ='), source.indexOf('  const startUserCamera ='));
    const hide = source.slice(source.indexOf('    const stopWhenHidden ='), source.indexOf("    document.addEventListener('visibilitychange', stopWhenHidden)"));
    delete state.stopUserCamera;
    const js = ts.transpile(stop + hide + 'return stopWhenHidden;', { target: ts.ScriptTarget.ES2022 });
    const background = new Function(...Object.keys(state), js)(...Object.values(state));
    background();
    const late = stream();
    finish(late);
    await pending;
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(state.setReopenCamera).toHaveBeenLastCalledWith('snapshot');
    background();
    expect(state.setReopenCamera).toHaveBeenLastCalledWith('snapshot');
    expect(state.navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce();
});
