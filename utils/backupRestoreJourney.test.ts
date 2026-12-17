import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { openBackupZip } from './backupZipReader';
import { commitSpaceRows, readSpaceStore } from './userSpaceData';
import { CANARY_BOOT_ATTEMPTS_KEY, RELEASE_CHANNEL_STORAGE_KEY } from './releaseChannel';

vi.mock('./backupTempFile', async importOriginal => ({
    ...await importOriginal<typeof import('./backupTempFile')>(),
    isBackupTempFileSupported: async () => true,
    createBackupTempFile: async () => {
        const chunks: BlobPart[] = [];
        return {
            name: 'journey.tmp',
            async openWritable() {
                return new WritableStream<Uint8Array>({ write(chunk) { chunks.push(chunk.slice()); } });
            },
            async getFile() { return new File(chunks, 'journey.tmp'); },
            async remove() { chunks.length = 0; },
        };
    },
}));

afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
});

it('同一份整合包在空库恢复后可独立迁入，切回本机仍可按原编号读取历史和原件', async () => {
    const charId = 'journey';
    const avatar = 'blobref:img_journey';
    const bytes = new Uint8Array([0, 255, 4, 8]);
    const character = {
        id: charId, name: '样例角色', avatar, jobHuntEnabled: true,
        activeMsg2Config: { enabled: true, instantChatEnabled: true, tasks: [{ id: 'scheduled' }] },
    };
    const message = { id: 7, charId, type: 'text', role: 'assistant', timestamp: 70, content: '纸巾用完了' };
    const photo = { ...message, id: 9, type: 'image', timestamp: 90, content: avatar };
    const home = {
        charId, generatedAt: 1, rooms: [], supplies: [], autoSupplySince: 30,
        reviewProgress: { through: 9, pending: [7] },
        recentEvents: [{ id: 'paper', messageId: 7, occurredOn: '2026-12-17' }],
    };
    const task = {
        id: 'read', title: '读书', supervisorId: charId, type: 'recurring', frequency: 'daily',
        rewardCoins: 5, penaltyCoins: 2, reminderEnabled: false, archived: false, createdAt: 1,
        history: [{ date: '2026-12-17', status: 'done', settledAt: 2 }],
    };
    const plans = { id: 'plans', active: 'main', entries: [{ id: 'main', roles: { [charId]: { enabled: true, revision: 3 } } }] };
    const source = { id: 'source/main/7', message: 7, role: charId, position: 'post', planId: 'main' };
    const queue = 'sully_job_queue/' + charId;

    const { DB: original, openDB } = await import('./db');
    const { saveUserSpaces } = await import('./userSpaces');
    const { exportUserSpaces, lastUserSpaceExport } = await import('./userSpaceBackup');
    saveUserSpaces([{ id: 'default', name: '原用户' }, { id: 'u_other', name: '其他用户' }]);
    localStorage.setItem('os_api_config', JSON.stringify({ model: 'example', apiKey: 'fixture-source' }));
    localStorage.setItem(RELEASE_CHANNEL_STORAGE_KEY, 'canary');
    localStorage.setItem(CANARY_BOOT_ATTEMPTS_KEY, '2');
    localStorage.setItem(queue, 'fixture-queued');
    await original.putBlobAsset('img_journey', new Blob([bytes], { type: 'image/png' }));
    await commitSpaceRows(await openDB(), {
        characters: [character], messages: [message, photo], char_homes: [home], tasks_v2: [task],
        job_positions: [{ id: 'post', charId, planId: 'main', title: '示例岗位' }], job_profile: [plans, source],
    });
    const file = await exportUserSpaces('full', 'current', undefined, { includeApiKeys: false, includeBackendConnection: false });
    expect(lastUserSpaceExport()?.onDisk).toBe(true);
    expect(await original.getHomeProfile(charId)).toEqual(home);

    // 换一台空设备，连共享图片池也不能从导出端借用。
    vi.resetModules();
    vi.stubGlobal('indexedDB', new IDBFactory());
    localStorage.clear();
    localStorage.setItem('os_api_config', JSON.stringify({ apiKey: 'fixture-local' }));
    localStorage.setItem(RELEASE_CHANNEL_STORAGE_KEY, 'stable');
    const { DB, openSpaceDB } = await import('./db');
    const { importUserSpaces } = await import('./userSpaceBackup');
    const { listUserSpaces, selectUserSpace } = await import('./userSpaces');
    const local = await openSpaceDB('default');
    expect(await DB.getBlobAsset('img_journey')).toBeNull();
    expect(await readSpaceStore(local, 'characters')).toEqual([]);

    const restore = async (asNewUsers: boolean) => {
        const reader = await openBackupZip(file);
        try { return await importUserSpaces(reader, false, { asNewUsers }); }
        finally { await reader.close(); }
    };
    const checkOriginal = async () => {
        expect(await DB.getCharacter(charId)).toMatchObject(character);
        expect(await DB.getHomeProfile(charId)).toEqual(home);
        expect(await DB.getMessageById(home.reviewProgress.pending[0])).toEqual(message);
        expect(await DB.getMessageById(home.reviewProgress.through)).toEqual(photo);
        expect(await DB.getAllTaskV2()).toEqual([task]);
        expect(await readSpaceStore(local, 'job_profile')).toEqual([plans, source]);
        expect(await (await DB.getBlobAsset('img_journey'))!.arrayBuffer()).toEqual(bytes.buffer);
        expect(JSON.parse(localStorage.getItem('os_api_config')!)).toMatchObject({ model: 'example', apiKey: 'fixture-local' });
        expect(localStorage.getItem(queue)).toBeNull();
        expect(localStorage.getItem(RELEASE_CHANNEL_STORAGE_KEY)).toBe('stable');
        expect(localStorage.getItem(CANARY_BOOT_ATTEMPTS_KEY)).toBeNull();
    };
    await restore(false);
    await checkOriginal();

    const localOnly = { ...message, id: 10, timestamp: 100, content: '导出之后的本机记录' };
    await commitSpaceRows(local, { messages: [localOnly] });
    const [copy] = await restore(true);
    expect(listUserSpaces().map(space => space.id)).toEqual(['default', copy.id]);
    selectUserSpace(copy.id);
    vi.resetModules();
    const session = await import('./userSpaces');
    expect(session.SESSION_SPACE_ID).toBe(copy.id);
    const migrated = await openSpaceDB(session.SESSION_SPACE_ID);
    const [person] = await readSpaceStore(migrated, 'characters');
    expect(person.id).not.toBe(charId);
    expect(person).toMatchObject({ jobHuntEnabled: false, activeMsg2Config: { enabled: false, instantChatEnabled: false, tasks: [] } });
    const [profile] = await readSpaceStore(migrated, 'char_homes');
    expect(profile.charId).toBe(person.id);
    expect(profile).not.toHaveProperty('autoSupplySince');
    expect(profile).not.toHaveProperty('reviewProgress');
    const messages = await readSpaceStore(migrated, 'messages');
    expect(messages).toHaveLength(2);
    const [text, image] = messages;
    expect(text).toEqual({ ...message, charId: person.id, id: profile.recentEvents[0].messageId });
    expect(image).toEqual({ ...photo, charId: person.id, content: person.avatar });
    expect(person.avatar).not.toBe(avatar);
    const blob = await DB.getBlobAsset(person.avatar.slice('blobref:'.length));
    expect(blob?.type).toBe('image/png');
    expect(await blob!.arrayBuffer()).toEqual(bytes.buffer);
    expect(await readSpaceStore(migrated, 'tasks_v2')).toEqual([{ ...task, supervisorId: person.id }]);
    const [directory, origin] = await readSpaceStore(migrated, 'job_profile');
    expect(directory.entries[0].roles).toEqual({ [person.id]: { enabled: false, revision: 3 } });
    expect(origin).toEqual({ ...source, role: person.id, message: text.id });
    expect(await readSpaceStore(migrated, 'job_positions')).toMatchObject([{ id: origin.position, charId: person.id }]);

    session.selectUserSpace('default');
    vi.resetModules();
    const returned = await import('./userSpaces');
    expect(returned.SESSION_SPACE_ID).toBe('default');
    expect(await openSpaceDB(returned.SESSION_SPACE_ID)).toBe(local);
    expect(await DB.getMessageById(localOnly.id)).toEqual(localOnly);
    await checkOriginal();
}, 30_000);
