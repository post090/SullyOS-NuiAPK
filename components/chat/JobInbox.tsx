import React, {useEffect, useMemo, useState} from 'react';
import JobReview from './JobReview';
import {DB,openDB} from '../../utils/db';
import {chatPreviewText} from '../../utils/chatMessageVisibility';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';
import {canSubmit, targets, isPendingSource, useEditedSource, jobFieldLabels, type JobFact} from '../../utils/jobInbox';
import type {JobPosition,Message} from '../../types';
import type {JobSource} from '../../utils/jobInbox';
import {maskJobText} from '../../utils/jobDirectives';
import {readJobDocument} from '../../utils/jobDocument';
import {useBlobRefUrl} from '../../utils/blobRef';
import {changeJobQueue} from '../../utils/jobQueue';
import {useJobQueueState} from '../../hooks/useJobQueue';
import {jobMaterialSections} from '../../utils/jobSections';

type Draft = {name: string; text: string; error?: string; sent?: boolean; sentParts?:number; parts?:string[]; pages?:number; failed?:number[]; missing?: number[]};
type Props = {
    plan: string;
    files?: File[];
    role?: string;
    salaryOk?: boolean;
    related?:string;
    positions: JobPosition[];
    send?: (text: string) => Promise<number>;
    retry?: (ids: number[]) => Promise<void>;
    refresh?: () => Promise<void>;
    onDraft?: (pending: boolean, busy: boolean) => void;
    generating?: boolean;
    messages?: Message[];
    jump?: (id: number, role: string) => void;
};

const button = 'px-2.5 py-1.5 rounded-xl text-xs font-semibold hover:opacity-80 active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-sky-500';

function EvidencePiece({text,image}:{text:string;image?:string}){
    const url=useBlobRefUrl(image);
    return <div className="whitespace-pre-wrap break-words text-slate-700">{text}
        {image && (url?<img src={url} alt="备份原图" className="mt-1 max-w-full rounded-xl"/>:<span className="text-amber-800">　原图未载入</span>)}
    </div>;
}

function ArchivedEvidence({row}:{row:JobSource}){
    const [pieces,setPieces]=useState<{text:string;image?:string}[]>();
    const [error,setError]=useState('');
    useEffect(()=>{
        let live=true;
        import('../../utils/jobTransfer').then(m=>m.readJobEvidence(row)).then(rows=>{if(live)setPieces(rows);},e=>{if(live)setError(e.message);});
        return ()=>{live=false;};
    },[row]);
    return <section className="max-h-60 overflow-y-auto no-scrollbar rounded-xl bg-slate-50 p-2 space-y-2">
        {error||(!pieces?'读取中…':!pieces.length?'备份里没有原件':pieces.map((p,i)=><EvidencePiece key={i} {...p}/>))}
    </section>;
}

export default function JobInbox({plan, role, positions, files, send, jump, messages, retry, refresh, onDraft, generating, salaryOk=false, related}: Props) {
    const {requestConfirm,confirmDialog} = useConfirmDialog({portal:true});
    const {queue:current}=useJobQueueState(role);
    const queue=current?.plan===plan?current:undefined;
    const [items,setItems] = useState<JobSource[]>([]);
    const [error,setError] = useState('');
    const [evidence,setEvidence]=useState<string>();
    const [showAll,setShowAll] = useState(false);
    const [review,setReview]=useState<{id:string;manual?:{from:string;to:string}}>();
    const [filter,setFilter]=useState('');
    const [limit,setLimit] = useState(8);
    const [drafts,setDrafts] = useState<Draft[]>([]);
    const [unfinished, setUnfinished] = useState<number[]>([]);
    const [chosen, setChosen] = useState<number[]>();
    const [busy,setBusy] = useState(false);
    const [version,reload] = useState(0);
    useEffect(() => {
        let version = 0;
        const load = () => {
            const request = ++version;
            DB.getJobInbox(plan,role).then(rows => {
                if (request === version) setItems(rows);
            }, e => { if (request === version) setError(e.message); });
        };
        load();
        window.addEventListener('sully-job-updated',load);
        return () => { version++; window.removeEventListener('sully-job-updated',load); };
    }, [plan,role,version]);
    const handleFiles = async (files: File[]) => {
        setBusy(true);
        const next: Draft[] = [];
        for (const file of files) {
            try {
                const {rawText,emptyPages,failedPages,pageCount} = await readJobDocument(file,true);
                const text = maskJobText(rawText,positions,salaryOk);
                next.push({name:file.name,text,missing:emptyPages,failed:failedPages,pages:pageCount});
            } catch (e: any) { next.push({name:file.name,text:'',error:e.message}); }
        }
        setDrafts(prev => [...prev,...next]);
        setBusy(false);
    };
    const receivedFiles = React.useRef<File[]>();
    useEffect(() => {
        if (!send || !files || receivedFiles.current === files) return;
        receivedFiles.current = files;
        void handleFiles(files);
    }, [files, !!send]);
    const ready = drafts.filter(d => d.text.trim() && !d.sent && !d.missing);
    const incomplete = drafts.some(d=>!d.sent && (!d.text.trim() || d.missing));
    const dirty = drafts.some(d=>!d.sent && !!d.text) || !!chosen?.length;
    useEffect(() => { onDraft?.(dirty,busy); },[dirty,busy,onDraft]);
    const submit = async (organize: boolean) => {
        setBusy(true);
        setError('');
        const delivered: number[] = [];
        let sentAll = false;
        try {
            for (const draft of ready) {
                const parts=draft.parts ?? jobMaterialSections(maskJobText(draft.text,positions,salaryOk));
                let current=draft;
                for(let i=draft.sentParts ?? 0;i<parts.length;i++){
                    delivered.push(await send!(parts[i]));
                    const prior=current;
                    const sent=i+1===parts.length;
                    current={...draft,parts:sent?undefined:parts,sentParts:i+1,sent};
                    const updated=current;
                    setDrafts(prev=>prev.map(d=>d===prior?updated:d));
                }
            }
            sentAll = true;
            setUnfinished([]);
            if (organize) {
                const requested = new Set([...unfinished,...delivered]);
                const available = (await DB.getJobInbox(plan,role)).filter(row=>requested.has(row.message) && isPendingSource(row)).reverse();
                if (available.length) await retry!(available.map(row=>row.message));
                else setError('资料已收过，请核对重复件');
            }
        } catch (e: any) { setError(e.message); }
        finally {
            setBusy(false);
            reload(n => n+1);
            if (organize && !sentAll && delivered.length) setUnfinished([...unfinished,...delivered]);
            if (delivered.length) await refresh?.();
        }
    };
    const retryItems = async (ids:number[]) => {
        setBusy(true);
        setError('');
        try { await retry!(ids); }
        catch (e: any) { setError(e.message); }
        finally { setBusy(false); }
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
    const byId = useMemo(()=>new Map(positions.map(p => [p.id,p])),[positions]);
    const pending = items.filter(row => !row.skipped && (row.review || !row.position || targets(row).some(id=>!byId.has(id))));
    const rows = related ? items.filter(row=>targets(row).includes(related)) : showAll ? filter && byId.has(filter) ? items.filter(row=>targets(row).includes(filter)) : items : pending;
    const rest = pending.filter(isPendingSource);
    const failed = rest.filter(row=>row.issue);
    const unprocessed = rest.filter(row=>!row.issue);
    const upcomingBatches = [
        {label:'整理新资料',rows:unprocessed},
        {label:'只重整未成功的资料',rows:failed},
    ].filter(group=>group.rows.length>0);
    const queued=rest.filter(row=>unfinished.includes(row.message)).reverse();
    const sendLabel=queued.length
        ? '补发 '+ready.length+' 份，整理 '+(queued.length+ready.length)+' 份'
        : '发送并整理 '+ready.length+' 份';
    const visibleMessages = new Map(messages?.map(m=>[m.id,m]));
    const acceptEdit = async(row:JobSource)=>{
        setError('');
        setBusy(true);
        try{
            const m=await DB.getMessageById(row.message);
            if(!m || !canSubmit(m,row.role)) throw new Error('原消息已删除或不可见');
            if(!await requestConfirm({title:'改用编辑后的原件？',message:chatPreviewText(m).slice(0,120),confirmText:'使用新版',variant:'warning'})) return;
            await useEditedSource(await openDB(),row,m);
            window.dispatchEvent(new CustomEvent('sully-job-updated'));
        }catch(e:any){setError(e.message);}
        finally{setBusy(false);}
    };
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
    if (!items.length && !send && !error && !related) return null;
    return <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-1">
            <span className="mr-auto font-bold text-slate-700">资料 {related ? rows.length : items.length} 份</span>
            {!related && <span className="rounded-xl bg-sky-50 px-2 py-1.5 text-sky-700">待核对 {pending.length}</span>}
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
                <button className={button+' text-slate-500 bg-slate-50'} disabled={busy} onClick={async () => {
                    if (!d.sent && d.text && !await requestConfirm({title:'移除未发的资料？',message:d.name,confirmText:'移除',variant:'danger'})) return;
                    setDrafts(prev => prev.filter(item => item !== d));
                }}>{d.sent ? '收起' : '移除'}</button>
            </div>
            {!!d.pages && <p className="text-slate-500">已读 {d.pages-(d.missing?.length ?? 0)}/{d.pages} 页</p>}
            {d.parts && <p className="text-sky-700">已发送 {d.sentParts}/{d.parts.length} 段</p>}
            {d.missing && <div className="flex items-center gap-2 rounded-xl bg-amber-50 text-amber-800 p-2">
                <span className="flex-1">
                    {d.missing.some(page=>!d.failed?.includes(page)) && <span className="block">第 {d.missing.filter(page=>!d.failed?.includes(page)).join('、')} 页没读到文字</span>}
                    {!!d.failed?.length && <span className="block">第 {d.failed.join('、')} 页读取失败</span>}
                </span>
                <button disabled={busy} className={button+' shrink-0 bg-white'} onClick={()=>setDrafts(prev=>prev.map(item=>item === d ? {...item,missing:undefined,pages:undefined} : item))}>已核对正文</button>
            </div>}
            {d.error ? <p className="text-rose-600">{d.error}</p> : !d.sent && <textarea className="w-full rounded-xl bg-slate-50 p-2 text-slate-700 outline-none focus:ring-2 focus:ring-sky-400 no-scrollbar" rows={4} disabled={busy || !!d.sentParts} value={d.text} aria-label="核对发给角色的正文" onChange={e => {
                const text=e.target.value; setDrafts(prev => prev.map(item => item === d ? {...item,text} : item));
            }} />}
        </div>)}
        {!!ready.length && send && <div className="flex flex-wrap gap-1.5">
            <button className={button+' flex-1 bg-slate-100 text-slate-700'} disabled={busy} onClick={()=>submit(false)}>只发送正文 {ready.length}</button>
            {retry && <button className={button+' flex-1 bg-sky-600 text-white'} disabled={busy || generating || incomplete || !!queue} onClick={()=>submit(true)}>{sendLabel}</button>}
        </div>}
        {queue && <div className="rounded-xl bg-sky-50 text-sky-800 px-3 py-2 space-y-1.5" aria-live="polite">
            <div className="flex items-center gap-2">
                <span className="flex-1">{queue.paused?'已暂停':'整理中'} {queue.total-queue.messages.length}/{queue.total}</span>
                <button className={button+' bg-white text-sky-700'} disabled={busy || (!!queue.paused && (!retry || generating))} onClick={()=>changeJobQueue(queue,queue.paused?'continue':'pause')}>
                    {queue.paused?'继续整理':queue.processing?'本批后暂停':'暂停'}
                </button>
                {queue.paused && <button disabled={busy} className={button+' text-slate-600 bg-white'} onClick={()=>changeJobQueue(queue,'stop')}>结束排队</button>}
            </div>
            {queue.problem && <div className="break-words text-amber-800">{queue.problem}</div>}
        </div>}
        {retry && !queue && upcomingBatches.map(({label,rows})=>{
            const batch=rows.map(row=>row.message).reverse();
            return <button key={label} className={button+' w-full bg-sky-50 text-sky-700'} disabled={busy || dirty || generating}
                onClick={()=>retryItems(batch)}>{generating ? '正在回复…' : label+' '+batch.length+' 份'}</button>;
        })}
        {!related && !!items.length && <div className="flex items-center justify-between">
            <span>已关联 {items.length - pending.length - items.filter(row => row.skipped).length}　跳过 {items.filter(row => row.skipped).length}</span>
            <button className={button + ' text-sky-600'} onClick={() => {setShowAll(!showAll);setFilter('');setReview(undefined);setLimit(8);}}>{showAll ? '只看待核对' : '查看全部'}</button>
        </div>}
        {showAll && positions.length>0 && <select value={filter} aria-label="按岗位看原资料" onChange={e=>{setFilter(e.target.value);setLimit(8);setReview(undefined);}}
            className="w-full rounded-xl bg-slate-50 text-slate-700 px-3 py-2 outline-none hover:bg-slate-100 focus:ring-2 focus:ring-sky-400">
            <option value="">所有资料</option>
            {positions.map(p=><option key={p.id} value={p.id}>{p.code} {p.title}</option>)}
        </select>}
        {(related || showAll) && !rows.length && <p className="text-center text-slate-500 py-2">暂无关联资料</p>}
        {rows.slice(0,limit).map(row => <div key={row.id} className="space-y-1.5 border-t border-slate-100 pt-2">
            {row.archived && evidence===row.id && <ArchivedEvidence row={row}/>}
            {visibleMessages.has(row.message) && row.kind === 'text' && <p className="truncate text-slate-600">{chatPreviewText(visibleMessages.get(row.message)!)}</p>}
            <div className="flex items-center gap-2">
            <button className={button+' min-w-0 text-left bg-slate-50'} disabled={(!row.archived&&!jump) || busy}
                aria-expanded={row.archived?evidence===row.id:undefined}
                onClick={()=>row.archived?setEvidence(evidence===row.id?undefined:row.id):jump?.(row.message,row.role)}>
                {row.archived?'备份 ':''}
                {row.kind === 'image' ? '图片' : row.kind === 'text' ? '文字' : row.kind === 'chat_forward' ? '转发' : '附件'} #{Math.abs(row.message)}
                <span className="block text-[10px] text-slate-500">{new Date(row.received).toLocaleDateString()}</span>
            </button>
            <div className="min-w-0 flex-1 space-y-1">
                {targets(row).map(id => {
                    const p = byId.get(id);
                    return <div key={id} className="flex items-center gap-1 rounded-xl bg-sky-50 pl-2 text-sky-800">
                        <span className="min-w-0 flex-1 break-words">{p ? [p.code,p.title,p.location].join(' ') : '岗位已删除'}
                            <span className="block text-[10px] text-slate-500">{row.evidence?.find(e=>e.position===id)?.fields.map((key:JobFact)=>jobFieldLabels[key]).join('、')}</span>
                        </span>
                        {!row.review && <button aria-label={'移除与'+(p?.title ?? '已删除岗位')+'的关联'} className={button+' shrink-0'} disabled={busy} onClick={()=>change(row,targets(row).filter(x=>x!==id && byId.has(x)))}>移除</button>}
                    </div>;
                })}
                {row.review ? <button className={button+' w-full text-amber-800 bg-amber-50'} disabled={busy} onClick={()=>setReview({id:row.id})}>{row.position ? '核对改归建议' : '核对新旧内容'}</button> : <>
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
                {targets(row).filter(id=>byId.has(id)).map(id=>positions.some(p=>!targets(row).includes(p.id)) && <select key={id} value="" aria-label={'从'+byId.get(id)!.title+'改归'} disabled={busy}
                    className="w-full rounded-xl px-2 py-1.5 bg-white text-sky-700 font-semibold hover:bg-sky-50 outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
                    onChange={e=>setReview({id:row.id,manual:{from:id,to:e.target.value}})}>
                    <option value="" disabled>{row.additional?.length ? '从'+byId.get(id)!.title+'改归…' : '改归其他岗位…'}</option>
                    {positions.filter(p=>!targets(row).includes(p.id)).map(p=><option key={p.id} value={p.id}>{p.code} {p.title} {p.location}</option>)}
                </select>)}
                </>}
            </div>
            </div>
            {review?.id===row.id && (row.review || review.manual) && <JobReview key={row.review ?? review.manual?.to} row={row} jobs={byId} manual={review.manual} close={()=>setReview(undefined)}/>}
            {row.duplicateOf && <div className="flex flex-wrap items-center gap-1 text-amber-700">
                <button disabled={!jump || busy} className={button+' bg-amber-50'} onClick={()=>jump?.(row.duplicateOf!,row.role)}>与 #{row.duplicateOf} 相同</button>
                <button className={button+' bg-slate-100 text-slate-700'} disabled={busy} onClick={()=>change(row,[])}>单独整理</button>
            </div>}
            {send && row.blocked==='changed' && <button disabled={busy} className={button+' text-sky-700 bg-sky-50'} onClick={()=>acceptEdit(row)}>核对新版</button>}
            {row.issue && <p className="text-amber-700">{row.issue}</p>}
            {retry && !queue && isPendingSource(row) && <button className={button+' text-sky-700 bg-sky-50'} disabled={busy || dirty || generating} onClick={()=>retryItems([row.message])}>只整理这份</button>}
        </div>)}
        {rows.length > limit && <button className={button+' w-full bg-slate-50'} onClick={() => setLimit(v => v+12)}>更多资料</button>}
    </div>;
}
