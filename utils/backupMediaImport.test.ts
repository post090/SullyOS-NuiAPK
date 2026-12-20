// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import JSZip from 'jszip';
import { OSProvider, useOS } from '../context/OSContext';
import { DB, openDB } from './db';
import { releaseBackupBlob } from './backupArchive';
import { SAR_CLUB_STORAGE_KEY } from './vrWorld/sarClub';
import { FISHING_MARKET_STORAGE_KEY } from './vrWorld/fishingMarket';

// Capture Settings callbacks without starting background app jobs.
function settingsBackup() {
    let os!: ReturnType<typeof useOS>;
    function Capture() { os = useOS(); return null; }
    renderToString(createElement(OSProvider, { children: createElement(Capture) }));
    return os;
}

it('fills the matching photo from a pre-mode media archive and preserves memory progress, receipts and SAR saves', async () => {
    const photo = { id: 9, charId: 'c', type: 'image', role: 'user', timestamp: 100, content: '' };
    const text = { ...photo, id: 10, type: 'text', content: '本机正文' };
    const db = await openDB();
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').put(photo);
    tx.objectStore('messages').put(text);
    await new Promise<void>((ok, fail) => { tx.oncomplete = () => ok(); tx.onabort = () => fail(tx.error); });
    const saved = {
        mp_digestRounds_c: '35', mp_lastDigest_c: '125',
        os_mp_recall_receipts_c: '[{"ts":2,"ids":["node"]}]',
        mp_digestRounds_other: '14',
        [SAR_CLUB_STORAGE_KEY]: '{"version":1,"caianMet":true}',
        [FISHING_MARKET_STORAGE_KEY]: '{"version":1,"inventory":[{"id":"fish"}]}',
        vr_sar_session_theme_v1: 'dark',
    };
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
    const restored = { ...photo, content: 'data:image/png;base64,YQ==' };
    const { importSystem } = settingsBackup();
    const patch = { mediaAssets: [], messages: [restored, { ...restored, id: text.id }] };
    await importSystem(JSON.stringify(patch));
    expect(await DB.getRawStoreData('messages')).toEqual([restored, text]);
    for (const [key, value] of Object.entries(saved)) expect(localStorage.getItem(key), key).toBe(value);

    // Even a media backup carrying stale optional sections cannot replace current progress or SAR.
    await importSystem(JSON.stringify({ ...patch, memoryPalaceProgress: {},
        sarLocalState: { version: 1, club: {}, preferences: { vr_sar_session_theme_v1: 'light' } } }));
    for (const [key, value] of Object.entries(saved)) expect(localStorage.getItem(key), key).toBe(value);

    // An older full history still deliberately clears progress absent from that history.
    await importSystem(JSON.stringify({ characters: [], messages: [], mediaAssets: [] }));
    for (const key of Object.keys(saved)) expect(localStorage.getItem(key), key).toBeNull();
});

it('单用户媒体包不写入设置镜像，旧媒体包补图也不覆盖本机镜像', async () => {
    const mirror = { savedAt: 1, data: { os_api_config: JSON.stringify({ apiKey: 'fixture-api-key' }) } };
    await DB.saveAssetRaw('ls_mirror_v1', mirror);
    await DB.saveAssetRaw('font_library_fixture', 'fixture-font');
    const file = await settingsBackup().exportSystem('media_only', { includeApiKeys: true, includeBackendConnection: true });
    try {
        const zip = await JSZip.loadAsync(new Uint8Array(await file.arrayBuffer()), { checkCRC32: true });
        const json = (await Promise.all(zip.file(/\.json$/).map(entry => entry.async('string')))).join('\n');
        expect(json).toContain('fixture-font');
        expect(json).not.toContain('ls_mirror_v1');
        expect(json).not.toContain('fixture-api-key');
        expect(json).not.toContain('amsg2GlobalConfig');
    } finally {
        await releaseBackupBlob(file);
    }

    await DB.importFullData({ mediaAssets: [], assets: [
        { id: 'ls_mirror_v1', data: { savedAt: 2, data: { os_theme: 'other' } } },
        { id: 'font_library_second', data: 'second-font' },
    ] } as any);
    expect(await DB.getAssetRaw('ls_mirror_v1')).toEqual(mirror);
    expect(await DB.getAssetRaw('font_library_second')).toBe('second-font');
});
