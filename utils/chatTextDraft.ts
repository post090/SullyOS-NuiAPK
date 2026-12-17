import type { Message } from '../types';
import { isVisibleChatMessage } from './chatMessageVisibility';

type Draft = { input: string; replyTarget: Message | null; replyId?: number };
type StoredDraft = { input: string; replyId?: number };
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const retained = new Map<string, ChatTextDraft>();
const empty = (): Draft => ({ input: '', replyTarget: null });
const pack = ({ input, replyTarget, replyId }: Draft): StoredDraft => ({ input, replyId: replyTarget?.id ?? replyId });

function unpack(value: StoredDraft): Draft {
    if (typeof value.input !== 'string' || (value.replyId !== undefined && !Number.isSafeInteger(value.replyId))) {
        throw new Error('草稿格式错误');
    }
    const draft = { input: value.input, replyTarget: null };
    return value.replyId === undefined ? draft : { ...draft, replyId: value.replyId };
}

export function chatTextDraft(key: string) {
    return retained.get(key) ?? new ChatTextDraft(key);
}

export class ChatTextDraft {
    private current = empty();
    private stored: Draft | null = null;
    private pending = 0;
    private others: Draft[] = [];
    private recovered = false;
    private restoredReply?: number;
    private hasRecovery = false;
    private listeners = new Set<() => void>();
    private recoveryKey: string;
    private storage?: DraftStorage;
    private mirror = '';
    storageWarning = '';
    replyError = '';

    constructor(private key: string, storage?: DraftStorage) {
        this.recoveryKey = key.replace(/^chat_draft_/, 'chat_recovery_');
        try {
            storage ??= localStorage;
            this.mirror = storage.getItem(key) ?? '';
            this.current.input = this.mirror;
            const raw = storage.getItem(this.recoveryKey);
            if (raw !== null) {
                const drafts: Draft[] = JSON.parse(raw).map(unpack);
                if (!drafts.length) throw new Error('草稿列表为空');
                const [active, ...others] = drafts;
                // 桌宠在聊天未打开时也会向纯文本键追加一行。
                if (!active.input || this.mirror.startsWith(active.input + '\n')) active.input = this.mirror;
                this.current = active;
                this.others = others;
                this.hasRecovery = this.recovered = true;
            }
            this.storage = storage;
        } catch {
            this.storageWarning = '草稿读取失败，新内容仅在本页保留';
        }
    }

    static forget(charId: string) {
        const key = 'chat_draft_' + charId;
        const active = retained.get(key);
        if (active) {
            active.storage = undefined;
            active.others = [];
            active.stored = null;
            active.restoredReply = undefined;
            active.update(empty());
            retained.delete(key);
        }
        localStorage.removeItem(key);
        localStorage.removeItem('chat_recovery_' + charId);
    }

    snapshot = () => this.current;
    get count() { return this.others.length; }
    get replyToCheck() { return this.current.replyId ?? this.restoredReply; }
    subscribe = (listener: () => void) => {
        if (!this.listeners.size && retained.get(this.key) === this) this.reload();
        this.listeners.add(listener);
        retained.set(this.key, this);
        return () => {
            this.listeners.delete(listener);
            this.release();
        };
    };

    private release() {
        if (!this.listeners.size && !this.pending && !this.recovered && !this.storageWarning && retained.get(this.key) === this) {
            retained.delete(this.key);
        }
    }

    private update(next: Draft, persist = false) {
        this.current = next;
        const error = persist && this.persist();
        this.listeners.forEach(listener => listener());
        return error;
    }

    setReplyTarget = (value: Draft['replyTarget'] | ((previous: Draft['replyTarget']) => Draft['replyTarget'])) => {
        const replyTarget = typeof value === 'function' ? value(this.current.replyTarget) : value;
        if (typeof value === 'function' && replyTarget === this.current.replyTarget) return;
        this.restoredReply = undefined;
        this.replyError = '';
        this.update({ input: this.current.input, replyTarget }, this.recovered || this.others.length > 0);
    };

    async resolveReply(id: number, lookup: (id: number) => Promise<Message | null>, hideSystemLogs: boolean) {
        let message: Message | null = null;
        let reason = '找不到原引用';
        try {
            message = await lookup(id);
        } catch {
            reason = '引用读取失败';
        }
        if (this.replyToCheck !== id) return;
        if (message?.id === id && 'chat_draft_' + message.charId === this.key && isVisibleChatMessage(message, hideSystemLogs)) {
            this.setReplyTarget(message);
        } else {
            this.replyError = reason;
            this.update({ input: this.current.input, replyTarget: null, replyId: id });
        }
    }

    edit(input: string) {
        this.stored = null;
        if (!input && !this.current.replyTarget && this.replyToCheck === undefined) this.recovered = false;
        const warned = this.storageWarning;
        const error = this.update({ ...this.current, input }, true);
        if (error && !warned) throw error;
    }

    private persist() {
        if (!this.storage) return;
        const active = this.stored ?? this.current;
        const keep = this.recovered || this.others.length > 0;
        try {
            // 切换时先整组写入，再同步桌宠使用的纯文本键。
            if (keep) {
                this.storage.setItem(this.recoveryKey, JSON.stringify([active, ...this.others].map(pack)));
                this.hasRecovery = true;
            }
            const text = active.input.trim() ? active.input : '';
            if (text !== this.mirror) {
                if (text) this.storage.setItem(this.key, text);
                else this.storage.removeItem(this.key);
                this.mirror = text;
            }
            if (!keep && this.hasRecovery) {
                this.storage.removeItem(this.recoveryKey);
                this.hasRecovery = false;
            }
            this.storageWarning = '';
        } catch (error) {
            this.storageWarning = '草稿未能同步到本机，请勿关闭页面';
            return error;
        }
    }

    private readInsertion() {
        if (!this.storage) return;
        let text: string;
        try {
            text = this.storage.getItem(this.key) ?? '';
        } catch {
            this.storage = undefined;
            this.storageWarning = '草稿读取失败，新内容仅在本页保留';
            return;
        }
        if (text === this.mirror) return;
        const prefix = this.mirror ? this.mirror + '\n' : '';
        this.mirror = text;
        this.stored = null;
        const input = text.startsWith(prefix) ? [this.current.input, text.slice(prefix.length)].filter(Boolean).join('\n') : text;
        return { ...this.current, input };
    }

    reload() {
        const next = this.readInsertion();
        if (next) this.update(next, true);
        else if (this.storageWarning) this.update({ ...this.current });
    }

    cycle() {
        if (!this.others.length) return;
        if (this.current.input || this.current.replyTarget || this.current.replyId !== undefined) this.others.push(this.current);
        this.stored = null;
        this.update(this.restoreNext(), true);
    }

    private restoreNext() {
        const next = this.others.shift()!;
        if ((next.replyId ?? next.replyTarget?.id) !== this.replyToCheck) this.replyError = '';
        this.recovered = true;
        this.restoredReply = next.replyTarget?.id;
        return { ...next };
    }

    async submit(draft: Draft, save: () => Promise<number>, onSaved: () => void) {
        if (draft !== this.current || !draft.input.trim() || draft.replyId !== undefined) return;
        this.pending++;
        this.restoredReply = undefined;
        this.recovered = false;
        this.stored = draft;
        this.update(empty());
        try {
            let id: number;
            try {
                id = await save();
            } catch (error) {
                this.others.push(draft);
                throw error;
            }
            onSaved();
            return id;
        } finally {
            this.pending--;
            const warning = this.storageWarning;
            const previous = this.current;
            if (this.stored === draft) {
                this.current = this.readInsertion() ?? this.current;
                this.stored = null;
            }
            if (!this.pending && !this.current.input && !this.current.replyTarget && this.current.replyId === undefined && this.others.length) {
                this.current = this.restoreNext();
            }
            this.persist();
            if (previous !== this.current || this.others.length || warning !== this.storageWarning) this.update({ ...this.current });
            this.release();
        }
    }
}
