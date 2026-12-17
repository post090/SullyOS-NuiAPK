import React, {useEffect, useState} from 'react';
import {DB} from '../../utils/db';
import {chatPreviewText} from '../../utils/chatMessageVisibility';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';
import {canSubmit, targets} from '../../utils/jobInbox';
import type {JobPosition,Message} from '../../types';
import type {JobSource} from '../../utils/jobInbox';
import {redactPrivacy, codifyCompanies} from '../../utils/privacyRedact';
import {readJobDocument} from '../../utils/jobDocument';

type Draft = {name: string; text: string; error?: string; sent?: boolean};
type Props = {
    plan: string;
    role?: string;
    positions: JobPosition[];
    send?: (text: string) => Promise<void>;
    messages?: Message[];
    jump?: (id: number) => void;
};

const button = 'px-2.5 py-1.5 rounded-xl text-xs font-semibold hover:opacity-80 active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-sky-500';

export default function JobInbox({plan, role, positions, send, jump, messages}: Props) {
    const {requestConfirm,confirmDialog} = useConfirmDialog({portal:true});
    const [items,setItems] = useState<JobSource[]>([]);
    const [error,setError] = useState('');
    const [showAll,setShowAll] = useState(false);
    const [limit,setLimit] = useState(8);
    const [drafts,setDrafts] = useState<Draft[]>([]);
    const [chosen, setChosen] = useState<number[]>();
    const [busy,setBusy] = useState(false);
    const [version,reload] = useState(0);
    useEffect(() => {
        let live = true;
        const load = () => DB.getJobInbox(plan, role).then(rows => {
            if (live) setItems(rows);
        }, e => { if (live) setError(e.message); });
        load();
        window.addEventListener('sully-job-updated',load);
        return () => { live = false; window.removeEventListener('sully-job-updated',load); };
    }, [plan,role,version]);
    const handleFiles = async (files: File[]) => {
        setBusy(true);
        const next: Draft[] = [];
        for (const file of files) {
            try {
                const {rawText} = await readJobDocument(file);
                const text = codifyCompanies(redactPrivacy(rawText).text,positions);
                if (text.length > 16000) throw new Error('超过 16000 字，请分开发送');
                next.push({name:file.name, text});
            } catch (e: any) { next.push({name:file.name,text:'',error:e.message}); }
        }
        setDrafts(prev => [...prev,...next]);
        setBusy(false);
    };
    const ready = drafts.filter(d => d.text.trim() && !d.sent);
    const submit = async () => {
        setBusy(true);
        setError('');
        try {
            for (const draft of ready) {
                await send!('【求职资料】\n' + draft.text);
                setDrafts(prev => prev.map(d => d === draft ? {...d,sent:true} : d));
            }
        } catch (e: any) { setError(e.message); }
        finally { setBusy(false); reload(n => n+1); }
    };
    const include = async () => {
        setBusy(true);
        try {
            await DB.includeJobSources(plan,role!,chosen!);
            setChosen(undefined);
            setShowAll(false);
            reload(n => n+1);
        } catch (e: any) { setError(e.message); }
        finally { setBusy(false); }
    };
    const received = new Set(items.map(item => item.message));
    const available = chosen && role ? messages?.filter(m => canSubmit(m,role) && !received.has(m.id)).reverse() : [];
    const byId = new Map(positions.map(p => [p.id,p]));
    const pending = items.filter(row => !row.skipped && (!row.position || targets(row).some(id=>!byId.has(id))));
    const rows = showAll ? items : pending;
    const change = async (row: JobSource, action: 'undo' | 'skip' | string[]) => {
        const undo = action === 'undo';
        if (row.batch) {
            const batch = items.filter(item=>item.batch === row.batch);
            const names = [...new Set(batch.flatMap(targets))].map(id=>byId.get(id)?.title ?? '已删除岗位');
            if (!await requestConfirm({
                title: undo ? '撤销本批整理' : '改动资料归属',
                message: undo ? `将 ${batch.length} 份资料退回待核对，撤回本批新建和修改的岗位（${names.join('、')}）。` : '保留已写入的岗位内容，改动后不能再整批撤销。',
                confirmText: undo ? '撤销整理' : '确认改动', variant:'warning'
            })) return;
        }
        setBusy(true);
        setError('');
        try {
            if (undo) await DB.undoJobBatch(row);
            else await DB.assignJobSource(row,action === 'skip' ? undefined : action,action === 'skip');
            window.dispatchEvent(new CustomEvent('sully-job-updated'));
        } catch (e: any) { setError(e.message); }
        finally { setBusy(false); }
    };
    if (!items.length && !send && !error) return null;
    return <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-1">
            <span className="mr-auto font-bold text-slate-700">资料 {items.length} 份</span>
            <span className="rounded-xl bg-sky-50 px-2 py-1.5 text-sky-700">待核对 {pending.length}</span>
            {send && <label className={button+' relative bg-sky-500 text-white cursor-pointer focus-within:ring-2 focus-within:ring-sky-300'}>
                {busy ? '处理中…' : '选文件'}
                <input type="file" multiple disabled={busy} className="absolute inset-0 w-full opacity-0 cursor-pointer" accept=".pdf,.docx,.txt,.md" onChange={e => {
                    const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) void handleFiles(files);
                }}/>
            </label>}
        </div>
        {send && messages && <button className={button + ' w-full bg-slate-50 text-sky-700'} disabled={busy} onClick={() => setChosen(chosen ? undefined : [])}>{chosen ? '取消补选' : '从当前聊天补选'}</button>}
        {chosen && <div className="space-y-2">
            <div className="max-h-44 overflow-y-auto no-scrollbar space-y-1">
                {available?.map(m => <button key={m.id} disabled={busy} aria-pressed={chosen.includes(m.id)} className={button + ' flex gap-2 items-center w-full text-left ' + (chosen.includes(m.id) ? 'bg-sky-100 text-sky-700' : 'bg-slate-50')}
                    onClick={() => setChosen(chosen.includes(m.id) ? chosen.filter(id => id !== m.id) : [...chosen,m.id])}>
                    <span className="shrink-0">#{m.id}</span><span className="truncate">{chatPreviewText(m)}</span>
                </button>)}
                {!available?.length && <p className="text-center py-2 text-slate-500">没有未收录的消息</p>}
            </div>
            <button disabled={busy || !chosen.length} onClick={include} className={button + ' w-full bg-sky-500 text-white'}>加入本轮 {chosen.length} 份</button>
        </div>}
        {confirmDialog}
        {error && <p role="alert" className="text-rose-600">{error}</p>}
        {send && drafts.map((d,i) => <div key={i} className="space-y-1">
            <div className="flex items-center gap-2"><span className="truncate flex-1">{d.name}</span>
                {d.sent && <span className="text-teal-600">已发送</span>}
                <button className={button+' text-slate-500 bg-slate-50'} disabled={busy} onClick={() => setDrafts(prev => prev.filter(item => item !== d))}>{d.sent ? '收起' : '移除'}</button>
            </div>
            {d.error ? <p className="text-rose-600">{d.error}</p> : !d.sent && <textarea className="w-full rounded-xl bg-slate-50 p-2 text-slate-700 outline-none focus:ring-2 focus:ring-sky-400 no-scrollbar" rows={4} maxLength={16000} disabled={busy} value={d.text} aria-label="核对发给角色的正文" onChange={e => {
                const text=e.target.value; setDrafts(prev => prev.map(item => item === d ? {...item,text} : item));
            }} />}
        </div>)}
        {!!ready.length && send && <button className={button+' w-full bg-sky-500 text-white'} disabled={busy} onClick={submit}>将 {ready.length} 份正文发进单聊</button>}
        {!!items.length && <div className="flex items-center justify-between">
            <span>已关联 {items.length - pending.length - items.filter(row => row.skipped).length}　跳过 {items.filter(row => row.skipped).length}</span>
            <button className={button + ' text-sky-600'} onClick={() => {setShowAll(!showAll);setLimit(8);}}>{showAll ? '只看待核对' : '查看全部'}</button>
        </div>}
        {rows.slice(0,limit).map(row => <div key={row.id} className="flex items-center gap-2">
            <button className={button+' min-w-0 text-left bg-slate-50'} disabled={!jump} onClick={() => jump?.(row.message)}>
                {row.kind === 'image' ? '图片' : row.kind === 'text' ? '文字' : '附件'} #{row.message}
                <span className="block text-[10px] text-slate-500">{new Date(row.received).toLocaleDateString()}</span>
            </button>
            <div className="min-w-0 flex-1 space-y-1">
                {targets(row).map(id => {
                    const p = byId.get(id);
                    return <div key={id} className="flex items-center gap-1 rounded-xl bg-sky-50 pl-2 text-sky-800">
                        <span className="min-w-0 flex-1 break-words">{p ? [p.code,p.title,p.location].join(' ') : '岗位已删除'}</span>
                        <button className={button} disabled={busy} onClick={()=>change(row,targets(row).filter(x=>x!==id))}>移除关联</button>
                    </div>;
                })}
                <div className="flex items-center gap-1">
                    <select aria-label={'资料 '+row.message+' 归属'} disabled={busy} className="min-w-0 flex-1 rounded-xl bg-slate-50 px-2 py-2 text-xs font-semibold text-slate-600 outline-none hover:bg-slate-100 disabled:opacity-50 focus:ring-2 focus:ring-sky-300" value={row.skipped ? 'skip' : row.position ? 'add' : ''} onChange={e => {
                        const dest=e.target.value;
                        change(row,dest==='skip' ? 'skip' : dest ? [...targets(row).filter(id=>byId.has(id)),dest] : []);
                    }}>
                        {row.position && <option value="add" disabled>再关联岗位</option>}
                        <option value="">待核对</option>
                        {positions.filter(p=>!targets(row).includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.code} {p.title} {p.location}</option>)}
                        <option value="skip">跳过</option>
                    </select>
                    {row.batch && <button className={button+' shrink-0 text-rose-600'} disabled={busy} onClick={()=>change(row,'undo')}>撤销本批</button>}
                </div>
            </div>
        </div>)}
        {rows.length > limit && <button className={button+' w-full bg-slate-50'} onClick={() => setLimit(v => v+12)}>更多资料</button>}
    </div>;
}
