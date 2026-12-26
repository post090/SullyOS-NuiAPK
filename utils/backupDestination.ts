import type { CloudBackupConfig } from '../types';

export function sameBackupDestination(before: CloudBackupConfig, now: CloudBackupConfig) {
    if ((before.provider ?? 'webdav') !== (now.provider ?? 'webdav')) return false;
    if (now.provider === 'github') return before.githubOwner === now.githubOwner && before.githubRepo === now.githubRepo;
    return before.webdavUrl === now.webdavUrl && before.remotePath === now.remotePath && before.username === now.username;
}

export function canContinueUpload(before: CloudBackupConfig, now: CloudBackupConfig) {
    if (!now.enabled || !sameBackupDestination(before, now)) return false;
    return now.provider === 'github'
        ? before.githubToken === now.githubToken && before.githubUseProxy === now.githubUseProxy
            && before.githubProxyConsentVersion === now.githubProxyConsentVersion
        : before.password === now.password;
}

export function mergeBackupPreferences(previous: CloudBackupConfig, changes: Partial<CloudBackupConfig>) {
    const next = { ...previous, ...changes };
    if (!sameBackupDestination(previous, next)) {
        delete next.lastBackupTime;
        delete next.lastBackupSize;
    }
    return next;
}
