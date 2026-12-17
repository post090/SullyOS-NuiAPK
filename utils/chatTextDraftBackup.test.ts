import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { canMigrateLocalKey } from './independentUserRemap';
import { exportUserSpaces, privateLocalExcluded } from './userSpaceBackup';
import { isSharedSpaceKey, saveUserSpaces } from './userSpaces';

it('失败稿列表只留在本机，当前输入框仍按原范围随多用户导出', async () => {
    saveUserSpaces([{ id: 'default', name: '测试用户' }]);
    const draft = 'chat_draft_a', recovery = 'chat_recovery_a';
    for (const key of [draft, recovery]) expect(isSharedSpaceKey(key)).toBe(false);
    expect(privateLocalExcluded(recovery)).toBe(true);
    expect(canMigrateLocalKey(recovery)).toBe(false);
    expect(privateLocalExcluded(draft)).toBe(false);
    expect(canMigrateLocalKey(draft)).toBe(true);
    localStorage.setItem(draft, '当前输入');
    localStorage.setItem(recovery, '仅本机草稿');
    const file = await exportUserSpaces('text_only', 'all');
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const manifest = JSON.parse(await zip.file('user-spaces.json')!.async('string'));
    expect(manifest.spaces[0].local[recovery]).toBeUndefined();
    expect(manifest.settings[recovery]).toBeUndefined();
    expect(manifest.spaces[0].local[draft]).toBe('当前输入');
    expect(localStorage.getItem(recovery)).toBe('仅本机草稿');
});
