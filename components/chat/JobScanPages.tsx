import React, {useLayoutEffect, useRef, useState} from 'react';
import {useOS} from '../../context/OSContext';
import {isValidHttpApiUrl} from '../../utils/apiSlots';
import {updateJobPage} from '../../utils/jobDocument';
import type {JobScanInput} from '../../utils/jobScan';
import {resolveVisionApiEndpoint} from '../../utils/visionApi';

type Props = JobScanInput & {disabled?: boolean; onBusyChange?: (busy: boolean) => void};
const action = 'rounded-xl bg-white text-slate-700 px-2.5 py-1.5 text-xs font-semibold hover:opacity-80 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40';
const labels = {empty:'没读到文字', failed:'读取失败', recognized:'已识别', manual:'已补录', skipped:'已跳过', read:'已读'};

export default function JobScanPages(props: Props) {
    const {document: doc, role, plan, file, onChange, disabled, onBusyChange} = props;
    const {apiConfig, activeCharacterId} = useOS();
    const vision = apiConfig?.visionApi;
    const api = resolveVisionApiEndpoint(vision);
    const ready = api && isValidHttpApiUrl(api.baseUrl);
    const [editing, setEditing] = useState<number>();
    const [input, setInput] = useState('');
    const [page, setPage] = useState<number>();
    const [error, setError] = useState('');
    const running = useRef<AbortController>();
    useLayoutEffect(() => {
        setPage(undefined);
        setEditing(undefined);
        setInput('');
        setError('');
        const stop = () => running.current?.abort();
        window.addEventListener('pagehide', stop);
        return () => {
            window.removeEventListener('pagehide', stop);
            stop();
            running.current = undefined;
        };
    }, [doc.documentId, file, role, plan]);
    useLayoutEffect(() => () => { running.current?.abort(); }, [activeCharacterId, vision]);
    const scan = async (single?: number) => {
        if (!api || running.current) return;
        const controller = new AbortController();
        running.current = controller;
        onBusyChange?.(true);
        setError('');
        setPage(single ?? doc.pages.find(p => (p.status === 'empty' || p.status === 'failed') && !p.issue)?.page);
        try {
            const {scanJobPages} = await import('../../utils/jobScan');
            await scanJobPages({...props, onChange: next => {
                if (running.current === controller) onChange(next);
            }}, api, controller.signal, setPage, single);
        } catch (e) {
            if (!controller.signal.aborted) setError((e as Error).message);
        } finally {
            if (running.current === controller) {
                running.current = undefined;
                setPage(undefined);
            }
            onBusyChange?.(false);
        }
    };
    const missing = doc.emptyPages?.length ?? 0;
    const skipped = doc.pages.filter(p => p.status === 'skipped').length;
    const fresh = doc.pages.filter(p => (p.status === 'empty' || p.status === 'failed') && !p.issue);
    const locked = disabled || !!page;
    return <div className="space-y-1.5 text-xs text-slate-700">
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
            <span>已读 {doc.pageCount - missing - skipped}/{doc.pageCount} 页</span>
            {skipped > 0 && <span>已跳过 {skipped} 页</span>}
            {page ? <>
                <span>正在识别第 {page} 页</span>
                <button className={action+' border border-slate-200'} onClick={() => running.current?.abort()}>停止识别</button>
            </> : ready && fresh.length > 0 && <button className={action+' border border-primary'} disabled={disabled || !!editing}
                onClick={() => scan()}>识别缺页</button>}
        </div>
        {missing > 0 && <p className="text-amber-800 break-words">{api && ready
            ? '未脱敏页图可能含隐私，将逐页发给独立识图模型 '+api.model+'，每页可能计费。'
            : '独立识图未开启或配置不完整'}</p>}
        {error && <p role="alert" className="text-rose-600 break-words">{error}</p>}
        <div className="max-h-60 overflow-y-auto no-scrollbar space-y-1">
            {doc.pages.filter(p => p.status !== 'read').map(p => {
                const unresolved = p.status === 'empty' || p.status === 'failed';
                return <div key={p.page} className="rounded-xl bg-slate-50 p-2 flex flex-wrap gap-1.5 items-center">
                    <span className={unresolved ? 'text-amber-800' : 'text-slate-600'}>第 {p.page} 页{unresolved && p.issue || labels[p.status]}</span>
                    {editing === p.page ? <>
                        <textarea aria-label={'第 '+p.page+' 页正文'} rows={3} value={input} onChange={e => setInput(e.target.value)}
                            className="w-full rounded-xl bg-white p-2 text-slate-800 outline-none hover:ring-1 hover:ring-slate-200 focus:ring-2 focus:ring-primary no-scrollbar" />
                        <button className={action} disabled={locked || !input.trim()} onClick={() => {
                            onChange(updateJobPage(doc, p.page, {status:'manual', text:input.trim()}));
                            setEditing(undefined);
                            setInput('');
                        }}>保存此页</button>
                        <button className={action} onClick={() => { setEditing(undefined); setInput(''); }}>取消</button>
                    </> : unresolved && <>
                        {ready && (p.issue || fresh.length > 1) && <button className={action} disabled={locked || !!editing}
                            onClick={() => scan(p.page)}>{p.issue ? '重新识别此页' : '只识别此页'}</button>}
                        <button className={action} disabled={locked || !!editing} onClick={() => setEditing(p.page)}>手动补录</button>
                        <button className={action} disabled={locked || !!editing}
                            onClick={() => onChange(updateJobPage(doc, p.page, {status:'skipped', text:'', issue:p.issue}))}>跳过此页</button>
                    </>}
                    {p.status === 'skipped' && <button className={action} disabled={locked || !!editing}
                        onClick={() => onChange(updateJobPage(doc, p.page, {status:p.issue ? 'failed' : p.source, text:'', issue:p.issue}))}>撤销跳过</button>}
                </div>;
            })}
        </div>
    </div>;
}
