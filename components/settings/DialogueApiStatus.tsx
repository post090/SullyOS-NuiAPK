import React, { useEffect, useRef, useState } from 'react';
import type { DialogueApiConfig } from '../../types';
import { isOutputLimitError, outputLimitTestMessage } from '../../utils/outputLimit';
import { describeDialogueApiFailure, dialogueApiIdentity, markDialogueApiVerified, testDialogueApi, useDialogueApiVerified } from '../../utils/dialogueApiStatus';

export default function DialogueApiStatus({ value, saved, allowTest = false }: { value: DialogueApiConfig; saved: DialogueApiConfig; allowTest?: boolean }) {
    const verified = useDialogueApiVerified(value);
    const identity = dialogueApiIdentity(value);
    const isSaved = identity === dialogueApiIdentity(saved)
        && (value.temperature ?? 0.85) === (saved.temperature ?? 0.85);
    const [testing, setTesting] = useState(false);
    const [result, setResult] = useState<{ identity: string; text: string } | null>(null);
    const abort = useRef<AbortController>();
    useEffect(() => {
        setTesting(false);
        return () => { abort.current?.abort(); };
    }, [identity]);
    const test = async () => {
        abort.current?.abort();
        const controller = new AbortController();
        abort.current = controller;
        setTesting(true); setResult(null);
        try {
            await testDialogueApi(value, controller.signal);
            if (controller.signal.aborted) return;
            markDialogueApiVerified(value);
            setResult({ identity, text: '连接成功，已验证当前配置' });
        } catch (error) {
            if (!controller.signal.aborted) setResult({ identity, text: isOutputLimitError(error) ? outputLimitTestMessage() : `连接失败，${describeDialogueApiFailure(error)}` });
        } finally { if (!controller.signal.aborted) setTesting(false); }
    };
    return <div className="space-y-2">
        <p role="status" className="text-xs leading-relaxed text-slate-500">
            <span className="flex flex-wrap gap-x-3 gap-y-1">
                <span>{!value.baseUrl || !value.model ? '尚未配置完整' : isSaved ? '已保存' : '有修改待保存'}</span>
                <span className={verified ? 'text-primary' : undefined}>{verified ? '本次打开已验证' : '尚未验证'}</span>
            </span>
            {allowTest && <span className="block mt-1 text-[11px] text-slate-500">测试请求可能产生费用</span>}
        </p>
        {allowTest && <button type="button" onClick={test} disabled={testing || !value.baseUrl.trim() || !value.model.trim()}
            aria-busy={testing} className="w-full py-2.5 rounded-xl border border-primary/30 text-primary text-xs font-bold transition-colors enabled:hover:bg-primary/5 enabled:active:bg-primary/10 focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-40">
            {testing ? '测试中…' : '测试连接'}
        </button>}
        {result?.identity === identity && <p role="status" className="text-xs text-slate-500 break-words">{result.text}</p>}
    </div>;
}
