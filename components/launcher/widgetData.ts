import { useWidgetRead } from './widgetData/useWidgetRead';
/**
 * 桌面信息组件的取数 Hook。桌面是热路径（docs/performance.md）：每个 Hook 只读自己要的那一点，
 * effect 只依赖角色 id 这类原始值，不依赖整个角色数组，别的角色改个字段不会触发重查。
 * staticPreview（美化分享预览，renderToStaticMarkup）时不跑 effect，直接同步返回示例数据。
 */
import { useCallback, useMemo } from 'react';
import { useOS } from '../../context/OSContext';
import { AppID, type CharacterProfile, type Message } from '../../types';
import { DB, openDB } from '../../utils/db';
import { readLocalCursor } from '../../utils/localRead';
import { isChatPreviewMessage } from '../../utils/chatMessageVisibility';
import { chatPreviewText } from '../../utils/chatPreviewText';
import { useDesktopSchedule } from '../../hooks/useDesktopSchedule';
import { getCurrentScheduleSlotIndex } from '../../utils/scheduleTime';
import { isScheduleFeatureOn } from '../../utils/scheduleFeature';
import { homeEmotionEnabled } from '../../utils/homeEmotion';
import { useLocalDateKey } from '../../hooks/useLocalDateKey';
import { useBlobRefUrl } from '../../utils/blobRef';
import {
    PREVIEW_LEDGER,
    PREVIEW_MOOD,
    PREVIEW_SCHEDULE,
    PREVIEW_UNREAD,
    buildWidgetTemplateValues,
    monthLedgerTotals,
    pickAnniversary,
    previewAnniversary,
    previewMessage,
    resolveWidgetCharacter,
    scheduleCurrentAndNext,
    type AnniversaryPick,
    type WidgetMonthLedger,
} from '../../utils/launcherWidgetData';
import type { Anniversary, ScheduleSlot } from '../../types';

export { WIDGET_TEMPLATE_KEYS, type WidgetTemplateKey } from '../../utils/launcherWidgetData';

/** 实例对应的角色（规则见 resolveWidgetCharacter）。没有角色返回 null。 */
export function useWidgetCharacter(config: Readonly<Record<string, string>>): CharacterProfile | null {
    const { characters, activeCharacterId } = useOS();
    return useMemo(
        () => resolveWidgetCharacter(characters, config.charId, activeCharacterId),
        [characters, config.charId, activeCharacterId],
    );
}

/** 打开某个角色的聊天：先切当前角色，再开聊天 App。 */
export function useOpenCharacterChat(): (charId: string) => void {
    const { setActiveCharacterId, openApp } = useOS();
    return useCallback((charId: string) => {
        setActiveCharacterId(charId);
        openApp(AppID.Chat);
    }, [setActiveCharacterId, openApp]);
}

/** 未读数，只在内存里，刷新后清零。预览时给示例值。 */
export function useWidgetUnread(charId: string | undefined, staticPreview: boolean): number {
    const { unreadMessages } = useOS();
    if (staticPreview) return PREVIEW_UNREAD;
    return (charId && unreadMessages[charId]) || 0;
}

export type WidgetLastMessage = { text: string; timestamp: number };

/**
 * 角色私聊的末条消息（与聊天页同一套来源过滤）。charId 为空时不读。
 * 返回 undefined = 还在读，null = 没有消息。新消息的信号是 lastMsgTimestamp。
 */
export function useLastChatMessage(charId: string | undefined, staticPreview: boolean): WidgetLastMessage | null | undefined {
    const { lastMsgTimestamp } = useOS();
    const value = useWidgetRead(staticPreview || !charId ? null : charId, async () => {
        const [last] = await readLocalCursor<Message>(await openDB(), 'messages', {
            index:'charId', query:charId!, direction:'prev', limit:1, accept:isChatPreviewMessage,
        });
        return last ? { text: chatPreviewText(last), timestamp: last.timestamp } : null;
    }, { trigger: lastMsgTimestamp });
    const preview = useMemo(() => staticPreview ? previewMessage() : null, [staticPreview]);
    return staticPreview ? preview : value;
}

export type WidgetScheduleState =
    | { status: 'noChar' | 'off' | 'empty' }
    | { status: 'notice'; label: string }
    | { status: 'ready'; current: ScheduleSlot | null; next: ScheduleSlot | null };

/**
 * 角色此刻的日程项和下一项。「现在」按角色时区算；跨午夜（角色那边的午夜）自动换成新一天的日程。
 * 日程功能没开时不读库。char 传 null 时不读。
 */
export function useCharSchedule(char: CharacterProfile | null, staticPreview: boolean): WidgetScheduleState {
    const { virtualTime } = useOS();
    const enabled = !!char && isScheduleFeatureOn(char);
    const { schedule, notice } = useDesktopSchedule(enabled && !staticPreview ? char : null);

    // virtualTime 每分钟变一次，当前时段跟着往前走
    return useMemo<WidgetScheduleState>(() => {
        if (staticPreview) return { status: 'ready', ...PREVIEW_SCHEDULE };
        if (!char) return { status: 'noChar' };
        if (!enabled) return { status: 'off' };
        if (notice) return { status: 'notice', label: notice };
        if (!schedule?.slots.length) return { status: 'empty' };
        return { status: 'ready', ...scheduleCurrentAndNext(schedule.slots, getCurrentScheduleSlotIndex(schedule.slots, char)) };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [staticPreview, char, enabled, schedule, notice, virtualTime]);
}

/** 角色此刻的情绪：只有开了家园情绪的角色才有，取第一个 buff。 */
export function useCharMood(char: CharacterProfile | null, staticPreview: boolean) {
    if (staticPreview) return PREVIEW_MOOD;
    return char && homeEmotionEnabled(char) ? char.activeBuffs?.[0] ?? null : null;
}

/**
 * 本月收支（按设备时间的月份）。流水写入不派发事件，所以挂载时读一次、窗口 focus 时再读一次；
 * enabled 为 false 时不读。返回 undefined = 还在读。
 */
export function useMonthLedger(staticPreview: boolean, enabled = true): WidgetMonthLedger | undefined {
    const monthKey = useLocalDateKey().slice(0, 7);
    const ledger = useWidgetRead(staticPreview || !enabled ? null : monthKey, async () => {
        const [transactions, bank] = await Promise.all([DB.getAllTransactions(), DB.getBankState()]);
        return { currency: bank?.config?.currencySymbol || '¥', ...monthLedgerTotals(transactions, monthKey) };
    });
    return staticPreview ? PREVIEW_LEDGER : ledger;
}

/** 组件与设置面板共用；指定了 ID 时只从 IndexedDB 读那一条。 */
export function useWidgetAnniversaryList(enabled: boolean, pinnedId?: string): Anniversary[] | undefined {
    return useWidgetRead(enabled ? 'anniversary|' + (pinnedId ?? '') : null,
        () => DB.getAllAnniversaries(pinnedId), { events: ['time-contract-changed'] });
}

export function useWidgetAnniversary(staticPreview: boolean, enabled = true, pinnedId?: string): AnniversaryPick | null | undefined {
    const todayKey = useLocalDateKey();
    const list = useWidgetAnniversaryList(enabled && !staticPreview, pinnedId);
    return useMemo(() => {
        if (staticPreview) return previewAnniversary(todayKey);
        return list ? pickAnniversary(list, todayKey, pinnedId) : undefined;
    }, [staticPreview, list, todayKey, pinnedId]);
}

const CHARACTER_NEEDS = ['char', 'chat', 'schedule', 'mood'];

/**
 * 模板占位符的取值。needs 是模板里用到的占位符前缀集合（如 'char'、'bank'），没用到的那几类数据不去读。
 * 返回的键正好是 WIDGET_TEMPLATE_KEYS。时间类跟着 virtualTime 每分钟更新。
 */
export function useWidgetTemplateData(
    config: Readonly<Record<string, string>>,
    needs: ReadonlySet<string>,
    staticPreview: boolean,
): Record<string, string> {
    const { userProfile, virtualTime } = useOS();
    const resolved = useWidgetCharacter(config);
    const char = CHARACTER_NEEDS.some(prefix => needs.has(prefix)) ? resolved : null;
    const avatarUrl = useBlobRefUrl(needs.has('char') ? char?.avatar : undefined);
    const lastMessage = useLastChatMessage(needs.has('chat') ? char?.id : undefined, staticPreview);
    const unread = useWidgetUnread(char?.id, staticPreview);
    const schedule = useCharSchedule(needs.has('schedule') ? char : null, staticPreview);
    const mood = useCharMood(char, staticPreview);
    const ledger = useMonthLedger(staticPreview, needs.has('bank'));
    const anniversary = useWidgetAnniversary(staticPreview, needs.has('anniversary'));

    return useMemo(() => buildWidgetTemplateValues({
        now: new Date(),
        userName: userProfile?.name,
        charName: char?.name,
        avatarUrl,
        unread: char ? unread : undefined,
        lastMessage,
        schedule: schedule.status === 'ready' ? schedule : null,
        mood,
        ledger,
        anniversary,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [virtualTime, userProfile?.name, char, avatarUrl, unread, lastMessage, schedule, mood, ledger, anniversary]);
}
