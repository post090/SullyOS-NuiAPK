import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { MemoryNode } from './memoryPalace/types';
import { VOYAGE_PAIRING_KEY } from './voyage/letter';
import { DB, openDB } from './db';
import { MemoryNodeDB } from './memoryPalace/db';
import { sendInvitation, listInvitations } from './voyage/invitations';

// The APK workflow runs these reads against the exact two source trees it then packages.
// A regular single-tree unit run still exercises two separate module lifetimes.
async function loadPreview<T>(file: string, local: () => Promise<T>): Promise<T> {
  const directory = process.env.APK_CANARY_DIR;
  return directory ? import(/* @vite-ignore */ '/@fs/' + resolve(directory, file).replaceAll('\\', '/')) : local();
}

vi.resetModules();
const [preview, memories, letters, policy] = await Promise.all([
  loadPreview('utils/db.ts', () => import('./db')),
  loadPreview('utils/memoryPalace/db.ts', () => import('./memoryPalace/db')),
  loadPreview('utils/voyage/invitations.ts', () => import('./voyage/invitations')),
  loadPreview('utils/backupImportPolicy.ts', () => import('./backupImportPolicy')),
]);

it('reopens the same chat, memory, pairing and travel invitation in both directions', async () => {
  expect(policy.CANARY_BREAKING_BACKUP, 'This preview requires an incompatible storage format').toBe(false);
  const id = 'channel-test-traveler';
  const memory: MemoryNode = {
    id: 'channel-test-memory', charId: id, room: 'study', tags: [], content: '一起挑过一张地图',
    importance: 4, mood: '平静', embedded: false, createdAt: 1, addedAt: 2, lastAccessedAt: 1, accessCount: 0,
  };
  await DB.saveCharacter({ id, name: '旅人', description: '', avatar: '', memories: [], systemPrompt: '' });
  await MemoryNodeDB.save(memory);
  await DB.saveMessage({ charId: id, role: 'user', type: 'text', content: '出发前见。' });
  const letter = await sendInvitation('channel-test-letter', id, 'gift', '去看看海。');
  const date = '2026-12-17';
  const schedule = {
    id: id + '_' + date, charId: id, date, generatedAt: Date.parse(date + 'T08:00:00Z'),
    slots: [{ startTime: '09:00', activity: '去码头' }], coverImage: 'blobref:b_channel',
  };
  await DB.saveDailySchedule(schedule);
  localStorage.setItem(VOYAGE_PAIRING_KEY, 'test-device-pairing');
  const stable = await openDB();

  const reopened = await preview.openDB();
  expect(reopened.name).toBe(stable.name);
  expect(reopened.version).toBe(stable.version);
  expect(await preview.DB.getDailySchedule(id, date)).toMatchObject(schedule);
  await preview.DB.saveDailySchedule({ ...schedule, coverImage: '', slots: [{ startTime: '10:00', activity: '登船' }] });
  expect(await DB.getDailySchedule(id, date)).toMatchObject({
    coverImage: '', slots: [{ startTime: '10:00', activity: '登船' }],
  });
  expect(await preview.DB.getCharacter(id)).toMatchObject({ name: '旅人' });
  expect(await memories.MemoryNodeDB.getByCharId(id)).toContainEqual(memory);
  expect(await letters.listInvitations()).toContainEqual(letter);
  expect((await preview.DB.getMessagesByCharId(id)).map(row => row.content)).toContain('出发前见。');
  await letters.saveInvitationReply(letter.id, id, { decision: 'accept', text: '地图已经收好了。' });
  expect((await listInvitations()).find(item => item.id === letter.id)?.reply?.decision).toBe('accept');
  expect((await DB.getMessagesByCharId(id)).filter(row => row.content === '地图已经收好了。')).toHaveLength(1);
  expect(await MemoryNodeDB.getByCharId(id)).toContainEqual(memory);
  expect(localStorage.getItem(VOYAGE_PAIRING_KEY)).toBe('test-device-pairing');
});
