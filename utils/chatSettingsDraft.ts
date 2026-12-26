import type { CharacterProfile, GroupProfile } from '../types';
import { resolveContextRangeMode } from './chatContextRange';
import { DEFAULT_MEMBER_TIMELINE_CAP } from './groupChat/timeline';

export const chatOptions = (char: CharacterProfile) => ({
    contextLimit: char.contextLimit || 500,
    contextRangeMode: resolveContextRangeMode(char),
    hideSystemLogs: !!char.hideSystemLogs,
    htmlModeCustomPrompt: char.htmlModeCustomPrompt ?? '',
});

export const groupOptions = (group: GroupProfile) => ({
    name: group.name,
    privateContextCap: group.privateContextCap ?? 80,
    memberTimelineCap: group.memberTimelineCap ?? DEFAULT_MEMBER_TIMELINE_CAP,
    replyMode: group.replyMode ?? 'director',
    memberBubbleIndependent: !!group.memberBubbleIndependent,
    psycheEnabled: !!group.psycheEnabled,
    translationEnabled: !!group.translationEnabled,
    voiceEnabled: !!group.voiceEnabled,
    userBubbleThemeId: group.userBubbleThemeId || undefined,
    npcs: group.npcs ?? [],
});
