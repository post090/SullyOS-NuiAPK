import { useMemo, useSyncExternalStore, type SetStateAction } from 'react';
import { chatTextDraft } from '../utils/chatTextDraft';

// One store per mounted conversation. A late group send can clear its own
// draft without touching the new group's composer, even if the text matches.
export function useChatDraft(conversationId: string | null | undefined) {
    return useMemo(() => {
        let text = '';
        const listeners = new Set<() => void>();
        return {
            read: () => text,
            hasText: () => !!text.trim(),
            set(next: SetStateAction<string>) {
                const value = typeof next === 'function' ? next(text) : next;
                if (value === text) return;
                text = value;
                listeners.forEach(notify => notify());
            },
            subscribe(notify: () => void) {
                listeners.add(notify);
                return () => { listeners.delete(notify); };
            },
        };
    }, [conversationId]);
}

export type ChatDraft = ReturnType<typeof useChatDraft>;
export type ChatDraftSource = Omit<ChatDraft, 'set'>;

export function usePrivateChatDraft(activeCharacterId: string | null | undefined) {
    const composer = useMemo(() => chatTextDraft(`chat_draft_${activeCharacterId}`), [activeCharacterId]);
    const draft = useMemo(() => ({
        subscribe: composer.subscribe,
        read: () => composer.snapshot().input,
        hasText: () => !!composer.snapshot().input.trim(),
    }), [composer]);
    const { setReplyTarget, replyToCheck } = composer;
    const replyTarget = useSyncExternalStore(composer.subscribe, () =>
        composer.replyToCheck === undefined ? composer.snapshot().replyTarget : null);
    // 输入文字只更新输入栏，引用和恢复栏状态变化才刷新聊天页。
    useSyncExternalStore(composer.subscribe, () =>
        composer.count || composer.storageWarning || composer.replyToCheck !== undefined
            ? JSON.stringify([
                composer.count, composer.storageWarning, composer.replyToCheck, composer.replyError,
                composer.count > 0 && !!draft.read(),
            ])
            : '');
    return { composer, draft, replyTarget, replyToCheck, setReplyTarget };
}

const noSubscription = () => () => {};

/** Decoration previews still pass a controlled string without a draft. */
export function useChatDraftText(source: ChatDraftSource | string) {
    const read = typeof source === 'string' ? () => source : source.read;
    return useSyncExternalStore(typeof source === 'string' ? noSubscription : source.subscribe, read, read);
}
