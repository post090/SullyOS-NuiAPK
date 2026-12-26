import { describe, expect, it } from 'vitest';
import { canContinueUpload, mergeBackupPreferences, sameBackupDestination } from './backupDestination';

const web = { enabled: true, webdavUrl: 'https://test.invalid', remotePath: '/backup', username: 'a', password: 'fake', lastBackupTime: 100, lastBackupSize: 900 };
const git = { ...web, provider: 'github' as const, githubOwner: 'test', githubRepo: 'example', githubToken: 'fake' };

describe('云备份目标与回执', () => {
    it('更换目的地后只清除原目的地的时间和大小', () => {
        const moved = mergeBackupPreferences(git, { provider: 'webdav' });
        expect(moved.lastBackupTime).toBeUndefined();
        expect(moved.lastBackupSize).toBeUndefined();
        expect(moved.githubOwner).toBe(git.githubOwner);
        expect(sameBackupDestination(moved, web)).toBe(true);
        expect(sameBackupDestination(web, { ...web, remotePath: '/elsewhere' })).toBe(false);
        expect(sameBackupDestination(git, { ...git, githubRepo: 'other' })).toBe(false);
    });
    it('打包期间更换凭据、关闭中转或停用都阻止继续写入', () => {
        expect(canContinueUpload(git, { ...git, githubUseProxy: false })).toBe(false);
        expect(canContinueUpload(web, { ...web, password: 'other' })).toBe(false);
        expect(canContinueUpload(web, { ...web, enabled: false })).toBe(false);
        expect(canContinueUpload(git, { ...git, githubToken: 'other' })).toBe(false);
    });
    it('上传完成后不覆盖刚刚改动过的自动备份开关或间隔', () => {
        const configured = mergeBackupPreferences(git, { autoBackupEnabled: false, autoBackupIntervalHours: 48 });
        expect(canContinueUpload(git, configured)).toBe(true);
        expect(mergeBackupPreferences(configured, { lastBackupTime: 700 })).toMatchObject({ lastBackupTime: 700, autoBackupIntervalHours: 48, autoBackupEnabled: false });
    });
});
