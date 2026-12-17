import React, { useEffect, useState } from 'react';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { AMSG_INSTANT_CHAT_PENDING_EVENT, AMSG_INSTANT_CHAT_PENDING_LS_KEY, listInstantChatReconciliations } from '../../utils/instantChatPending';
import { abandonInstantChatQuery } from '../../utils/amsgInstantChat';
import { CONFIRM_CANCEL_BUTTON_CLASS } from '../os/ConfirmDialog';

function outstanding(charId: string) {
    return listInstantChatReconciliations().filter(item =>
        item.charId === charId && (item.queryFailed || item.unconfirmed || item.stopped || item.superseded));
}

export default function InstantChatReview({ charId, enabled }: { charId: string; enabled: boolean }) {
    const [items, setItems] = useState(() => outstanding(charId));
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    useEffect(() => {
        const refresh = () => setItems(outstanding(charId));
        const external = (event: StorageEvent) => { if (event.key === AMSG_INSTANT_CHAT_PENDING_LS_KEY) refresh(); };
        window.addEventListener(AMSG_INSTANT_CHAT_PENDING_EVENT, refresh);
        window.addEventListener('storage', external);
        refresh();
        return () => {
            window.removeEventListener(AMSG_INSTANT_CHAT_PENDING_EVENT, refresh);
            window.removeEventListener('storage', external);
        };
    }, [charId]);
    const check = async () => {
        setChecking(true);
        setError('');
        try {
            const { runInstantChatStatusCheck } = await import('../../utils/activeMsgRuntime');
            await runInstantChatStatusCheck();
        } catch {
            setError('暂时无法核对，原任务已保留');
        } finally { setChecking(false); }
    };
    const leave = async (uuid: string) => {
        if (!await requestConfirm({
            title: '放弃核对这条回复？',
            message: '本机会忽略迟来的回复。后台仍可能执行，再次生成可能重复计费。',
            confirmText: '放弃核对',
        })) return;
        try { abandonInstantChatQuery(charId, uuid); }
        catch { setError('未能保存，请重新核对'); }
    };
    if (!items.length) return null;
    const link = 'shrink-0 px-2 py-2 text-xs font-medium rounded-lg text-slate-500 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50';
    return <div className="amsg-character-instant pb-2" aria-label="待核对的回复" role="region">
        <div className="amsg-overview-control">
            <h4>待核对的回复</h4>
            {enabled && <button type="button" className={CONFIRM_CANCEL_BUTTON_CLASS + ' focus-visible:ring-2 focus-visible:ring-primary'}
                onClick={() => void check()} disabled={checking}>{checking ? '核对中…' : '核对进度'}</button>}
        </div>
        {items.map(item => <div className="flex items-center justify-between gap-2 text-xs text-slate-600" key={item.uuid}>
            <div className="flex flex-wrap items-center gap-x-2">
                <span>{new Date(item.acceptedAt).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</span>
                <span>{item.stopped ? '停止结果待确认' : item.queryFailed ? '暂未连上后台' : item.unconfirmed ? '接收待确认' : '等待较早的回复'}</span>
            </div>
            <button type="button" className={link} disabled={checking} onClick={() => void leave(item.uuid)}>放弃核对</button>
        </div>)}
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        {confirmDialog}
    </div>;
}
