import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (relative: string): string => readFileSync(
    fileURLToPath(new URL(relative, import.meta.url)),
    'utf8',
).replace(/\r\n?/g, '\n');

const between = (source: string, start: string, end: string): string => {
    const from = source.indexOf(start);
    expect(from, start).toBeGreaterThanOrEqual(0);
    const to = source.indexOf(end, from + start.length);
    expect(to, end).toBeGreaterThan(from);
    return source.slice(from, to);
};

describe('私聊 / 群聊会话归属与连点', () => {
    const chat = read('../apps/Chat.tsx');
    const group = read('../apps/GroupChat.tsx');
    const hook = read('../hooks/useChatAI.ts');

    it('群聊发送在写库之前清空输入框，写库失败把字还回去', () => {
        const send = between(group, 'const handleSendMessage = async', 'const handleImageFile');
        const clear = send.indexOf("setInput(current => current === content ? '' : current)");
        const save = send.indexOf('await DB.saveMessage(newMessage)');
        expect(clear).toBeGreaterThanOrEqual(0);
        expect(save).toBeGreaterThan(clear);
        expect(send.slice(save)).toContain('setInput(current => current || content)');
    });

    it('群聊触发在第一个 await 之前按群同步占位，停止句柄按群存', () => {
        const trigger = between(group, 'const triggerGroupAI = async', '// --- Renderers ---');
        const acquire = trigger.indexOf('acquireChatReply(replyKey)');
        expect(acquire).toBeGreaterThanOrEqual(0);
        expect(trigger.indexOf('await ')).toBeGreaterThan(acquire);
        expect(trigger).toContain('stopGroupRound(group.id)');
        expect(trigger).toContain('const abort = beginGroupRound(group.id)');
        expect(group).toContain('const groupReplyKey = (groupId: string) => `group:${groupId}`');
        expect(group).not.toContain('abortRef');
        expect(group).not.toContain('const [isTyping, setIsTyping]');
    });

    it('群聊「已停止生成」只在触发入口的收尾提示一次，停在哪一步都有', () => {
        const trigger = between(group, 'const triggerGroupAI = async', '// --- Renderers ---');
        const fin = trigger.slice(trigger.lastIndexOf('} finally {'));
        expect(fin).toContain("if (abort.signal.aborted) roundToastFor(group)('已停止生成', 'info')");
        // 导演、轮询各自不再提示，免得同一次停止弹两条或某条路漏掉
        expect(group.match(/'已停止生成'/g)?.length).toBe(1);
    });

    it('群聊一轮落库后经模块通知刷新当前挂着的页面，不走发起那一页闭包里的刷新', () => {
        const rounds = between(group, 'const triggerDirector = async', '// --- Renderers ---');
        expect(rounds).not.toContain('refresh: () => refreshMessages(');
        expect(rounds.match(/refresh: \(\) => notifyGroupMessagesSaved\(/g)?.length).toBe(2);
        expect(group).toContain('useEffect(() => subscribeGroupMessages(groupId => refreshMessagesRef.current(groupId)), []);');
        // 从群列表点回同一个群也要重读库
        expect(group).toContain('if (activeGroup && view === \'chat\') {');
        expect(group).toContain('}, [activeGroup, view]);');
    });

    it('群聊 token 用量按群存，生成时切到别的群不显示这一轮的用量', () => {
        expect(group).toContain('const tokenBreakdown = (activeGroup && tokenUsages[activeGroup.id]) || null;');
        expect(group).not.toContain('setLastTokenUsage');
        expect(group).not.toContain('setTokenBreakdown');
        // 一轮的提示条弹在别的群时带群名
        expect(group).toContain('addToast(viewingGroupId === group.id ? text : `「${group.name}」${text}`, type)');
        const rounds = between(group, 'const triggerDirector = async', '// --- Renderers ---');
        expect(rounds).not.toMatch(/\baddToast\(/);
        expect(rounds).not.toMatch(/\baddToast,/);
    });

    it('群聊发送文字有同步锁，同一个任务里连点两下只存一条', () => {
        const send = between(group, 'const handleSendMessage = async', 'const handleImageFile = async');
        const lock = send.indexOf('if (textSendingRef.current) return;');
        expect(lock).toBeGreaterThan(0);
        expect(send.indexOf('textSendingRef.current = true;')).toBeGreaterThan(lock);
        expect(send.indexOf('textSendingRef.current = true;')).toBeLessThan(send.indexOf('await '));
        expect(send.slice(send.lastIndexOf('} finally {'))).toContain('textSendingRef.current = false');
    });

    it('群聊流式预览（含交接截止 id）和进度文字按群取，不会画到别的群', () => {
        expect(group).toContain('const streamPreview = (activeGroup && streamPreviews[activeGroup.id]) || null;');
        expect(group).toContain("const mcpStatus = (activeGroup && mcpStatuses[activeGroup.id]) || '';");
        expect(group).not.toContain('useState<GroupStreamPreview | null>');
    });

    it('私聊的正在输入和流式预览按角色取，没配 API 不用原生弹窗', () => {
        expect(hook).toContain('const isTyping = useSyncExternalStore(subscribeChatReplies, () => isChatReplyActive(char?.id), () => false);');
        expect(hook).toContain('streamingByChar[char.id]');
        expect(hook).not.toContain('localTyping');
        expect(hook).not.toMatch(/\balert\(/);
    });

    it('私聊工具进度文字（回忆 / 搜索 / 日记 / 小红书）按角色存，只清本轮角色那份', () => {
        for (const name of ['recall', 'search', 'diary', 'xhs']) {
            const Name = name[0].toUpperCase() + name.slice(1);
            expect(hook).toContain(`const ${name}Status = (char?.id && ${name}StatusByChar[char.id]) || '';`);
            expect(hook).toContain(`set${Name}StatusByChar(all => setSessionEntry(all, replyCharId, text || null))`);
            expect(hook).not.toContain(`const [${name}Status, set${Name}Status] = useState`);
        }
    });

    it('私聊消息列表只依赖「有没有预览」，不随预览气泡每次更新重算', () => {
        const memo = between(chat, 'const renderedMessages = useMemo(', 'const segmentByDay');
        expect(memo).toContain('[displayMessages, streamPreviewActive, streamingHandoverIds, selectionMode]');
        expect(memo).not.toMatch(/\[[^\]]*streamingBubbles[^\]]*\]/);
    });

    it('私聊写库失败时保留整份输入和引用，写入后续失败不会误导用户重发', () => {
        const send = between(chat, 'const sendText = async', 'const handleSendText = async');
        expect(send).toContain('const snapshot = composer.snapshot()');
        expect(send).toContain('const save = () => DB.saveMessage(msgPayload');
        expect(send).toContain('typed ? await composer.submit(snapshot, save, onSaved) : await save()');
        const recovery = between(chat, 'const handleSendText = async', 'const handleResolveTransfer');
        expect(recovery).toContain('finish(saved)');
        expect(recovery).toContain('发送失败，已保留草稿');
        expect(recovery).toContain('消息已保存，后续处理失败，请勿重发');
        const draft = read('./chatTextDraft.ts');
        expect(draft).toContain('this.others.push(draft)');
        expect(draft).toContain('this.current = this.restoreNext()');
    });

    it('输入框的同一份草稿在写入前同步占位，发送完成不阻塞后续链接转换', () => {
        const send = between(chat, 'const sendText = async', 'const handleSendText = async');
        const submit = send.indexOf('await composer.submit(');
        expect(submit).toBeGreaterThan(0);
        expect(send.indexOf('if (savedUserMsgId === undefined) return;')).toBeGreaterThan(submit);
        expect(send.indexOf("decideLinkCard('xhsCards')")).toBeGreaterThan(submit);
        const draft = read('./chatTextDraft.ts').split('async submit(')[1];
        const check = draft.indexOf('draft !== this.current');
        const lock = draft.indexOf('this.update(empty())');
        expect(check).toBeGreaterThanOrEqual(0);
        expect(lock).toBeGreaterThan(check);
        expect(draft.indexOf('await ')).toBeGreaterThan(lock);
        expect(draft.indexOf('this.pending--')).toBeGreaterThan(draft.indexOf('await save()'));
    });

    it('私聊「开始归档」在第一个 await 之前同步占位', () => {
        const archive = between(chat, 'const handleFullArchive = async', 'const handleDeleteMessage = async');
        const lock = archive.indexOf('fullArchiveLockRef.current = true');
        expect(lock).toBeGreaterThanOrEqual(0);
        expect(archive.indexOf('if (fullArchiveLockRef.current) return;')).toBeGreaterThanOrEqual(0);
        expect(archive.indexOf('await ')).toBeGreaterThan(lock);
        expect(archive.indexOf('fullArchiveLockRef.current = false;')).toBeGreaterThan(archive.lastIndexOf('finally'));
    });
});
