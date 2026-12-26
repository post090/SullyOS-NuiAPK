import {jobAction,isOpenJob} from '../../utils/jobActions';
import {maskJobText} from '../../utils/jobDirectives';
import JobInbox from './JobInbox';
import {useConfirmDialog} from '../../hooks/useConfirmDialog';
import {useLocalBackHandler} from '../../hooks/useLocalBackHandler';
import type {JobDocumentReceipt} from '../../types';
import type {JobDelivery, JobChatTask} from '../../utils/jobInbox';
import Switch from '../os/Switch';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { activePlan, accessFor, canOrganize, type JobPlan, type JobAccess } from '../../utils/jobPlans';
import Modal from '../os/Modal';
import { DB } from '../../utils/db';
import { CharacterProfile, Message, JobPosition, JobNote, JobResume, JobStage } from '../../types';
import { JobHuntSettings, loadJhSettings } from '../../utils/jobHuntSettings';

const STAGE_LABEL: Record<JobStage, string> = {
    watching: '观望中', applied: '已投递', written: '笔试中', interview: '面试中', offer_talk: '沟通Offer', offer: '已接受Offer', rejected: '已结束',
};
const STAGE_STYLE: Record<JobStage, string> = {
    watching: 'bg-violet-100 text-violet-600',
    applied: 'bg-slate-100 text-slate-600',
    written: 'bg-amber-100 text-amber-700',
    interview: 'bg-sky-100 text-sky-700',
    offer_talk: 'bg-teal-100 text-teal-700',
    offer: 'bg-emerald-100 text-emerald-700',
    rejected: 'bg-slate-100 text-slate-400',
};
const NOTE_KIND_LABEL: Record<string, string> = {
    eval: '面试评价', resume_advice: '简历建议', analysis: '岗位分析', note: '随手记',
};

interface JobHuntPanelModalProps {
    drop?: JobDelivery & {files?: File[]};
    onReceived: (files:File[])=>void;
    isOpen: boolean;
    onClose: () => void;
    char: CharacterProfile;
    /** 写 char.jobHuntEnabled（Chat.tsx 用 updateCharacter 落库） */
    onToggleJobHunt: (enabled: boolean) => void;
    /** 把一份脱敏简历文本发进聊天 */
    onSendResume: (resume: JobResume) => void;
    /** 跳转上岸计划工作台 */
    onOpenApp: () => void;
    messages: Message[];
    onSendPhoto: (file:File, delivery:JobDelivery) => Promise<number>;
    onSendMaterial: (text: string, delivery:JobDelivery, receipt:JobDocumentReceipt) => Promise<number>;
    onTask: (task: JobChatTask, request:string) => Promise<void>;
    onRefresh: () => Promise<void>;
    generating: boolean;
    onJump: (id: number) => void;
}

const JobHuntPanelModal: React.FC<JobHuntPanelModalProps> = ({
    isOpen, onClose, char, drop, onReceived, onToggleJobHunt, onSendResume, onOpenApp, onSendMaterial, onSendPhoto, onJump, messages, onTask, onRefresh, generating,
}) => {
    const [positions, setPositions] = useState<JobPosition[]>([]);
    const [notes, setNotes] = useState<JobNote[]>([]);
    const [resumes, setResumes] = useState<JobResume[]>([]);
    const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
    const [plan, setPlan] = useState<JobPlan>();
    const requestId=useRef(0);
    const [access, setAccess] = useState<JobAccess>();
    const [preview, setPreview] = useState<JobResume>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const {requestConfirm,confirmDialog} = useConfirmDialog({portal:true});
    const [dirty,setDirty] = useState(false);
    const [sending,setSending] = useState(false);
    const onDraft = useCallback((modified:boolean, loading:boolean)=>{
        setDirty(modified);
        setSending(loading);
    },[]);
    const leave = async (action?:()=>void) => {
        if (busy || sending) return;
        if (!action && preview) { setPreview(undefined); return; }
        if (dirty && !await requestConfirm({title:'放弃未发送的资料？',message:'已发送的内容会保留。',confirmText:'放弃',cancelText:'继续整理',variant:'warning'})) return;
        onClose();
        action?.();
    };
    useLocalBackHandler(()=>{ void leave(); return true; }, 55, isOpen);

    useEffect(() => {
        if (!isOpen) return;
        setExpandedNoteId(null);
        setDirty(false);
        setSending(false);
        setPlan(undefined);
        setPreview(undefined);
        setError('');
    }, [isOpen, char.id]);
    useEffect(()=>{
        if (!isOpen) return;
        const refresh = async (request:number) => {
            const current = activePlan(await DB.getJobPlans());
            const [p,n,r] = await Promise.all([DB.getJobPositions(current.id), DB.getJobNotes(current.id), DB.getJobResumes(current.id)]);
            if (request !== requestId.current) return;
            setPositions(p);
            setNotes(n);
            setResumes(r);
            setAccess(accessFor(current, char.id, !!char.jobHuntEnabled, loadJhSettings()));
            setPlan(current);
        };
        const load = () => {
            const request = ++requestId.current;
            refresh(request).catch(e => { if (request===requestId.current) setError(e.message); });
        };
        load();
        window.addEventListener('sully-job-updated',load);
        return () => { requestId.current++; window.removeEventListener('sully-job-updated',load); };
    }, [isOpen, char.id, char.jobHuntEnabled]);

    const advanceStage = useCallback(async (pos: JobPosition, stage: JobStage) => {
        setBusy(true);
        try {
            await DB.changeJobPositions(pos.planId ?? 'main',[pos],stage);
            window.dispatchEvent(new CustomEvent('sully-job-updated'));
        } catch (e:any) { setError(e.message); }
        finally { setBusy(false); }
    }, []);

    if (!isOpen) return null;

    if (!plan || !access) return <Modal chatDialog="jobhunt-panel" isOpen onClose={onClose} title="上岸计划"><p className="text-sm text-slate-500">{error || '读取中…'}</p></Modal>;
    const { enabled, inject, aiPerms } = access;
    const scope = {plan:plan.id,role:char.id,revision:access.revision ?? 0};
    const staleDrop = drop && (!enabled || !access.collect || drop.plan !== plan.id || drop.role !== char.id || drop.revision !== scope.revision);
    const practice = async (p:JobPosition) => {
        setBusy(true);
        try { await onTask({...scope,kind:'practice',position:p.id}, '针对「'+maskJobText(p.code+' '+p.title,positions,aiPerms.posSalary)+'」陪我练一道面试题，等我回答再点评。'); }
        catch (e:any) { setError(e.message); }
        finally { setBusy(false); }
    };
    const patch = async (update: Partial<JobAccess>) => {
        setBusy(true);
        setError('');
        try {
            const changed = activePlan(await DB.changeJobPlan(plan.id, {role: char.id, access: {...access, ...update}, legacyEnabled: !!char.jobHuntEnabled}));
            requestId.current++;
            setPlan(changed);
            setAccess(changed.roles[char.id]);
            if (update.enabled !== undefined) onToggleJobHunt(update.enabled);
        } catch (e: any) { setError(e.message); }
        finally { setBusy(false); }
    };
    const patchInject = (p: Partial<typeof inject>) => patch({inject: {...inject, ...p}});
    const patchAiPerms = (p: Partial<typeof aiPerms>) => patch({aiPerms: {...aiPerms, ...p}});
    const activePositions = positions.filter(p => p.stage !== 'rejected');
    const recentNotes = notes.slice(0, 8);

    return (
        <Modal chatDialog="jobhunt-panel" isOpen={isOpen} onClose={()=>leave()} title="上岸计划">
            {confirmDialog}
             {error && <p role="alert" className="mb-2 text-xs text-rose-600">{error}</p>}
            {staleDrop && <p role="alert" className="mb-2 text-xs text-rose-600">计划或授权已变更，请核对后重新拖入</p>}
            <fieldset className="space-y-4 min-w-0 disabled:opacity-60" disabled={busy}>
                {/* 求职模式开关 */}
                <div className={`rounded-2xl border p-4 transition-colors ${enabled ? 'bg-sky-50/80 border-sky-200' : 'bg-slate-50 border-slate-200'}`}>
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-black text-slate-700">委托 {char.name}</p>
                            <p className="mt-1 text-xs text-slate-500">{plan.title}</p>
                        </div>
                        <Switch checked={enabled} disabled={dirty || sending} onChange={value => patch({enabled:value})} aria-label="本轮委托" />
                    </div>
                    {enabled && (
                        <div className="mt-3 pt-3 border-t border-sky-200/60 space-y-2.5">
                            <div className="flex gap-3 items-center justify-between">
                                <span className="text-xs font-semibold text-slate-700">连续收件</span>
                                <Switch checked={!!access.collect} disabled={dirty || sending} onChange={value => patch({collect:value})} aria-label="连续收件" />
                            </div>
                            {canOrganize(access) && <div className="flex gap-3 items-center justify-between">
                                <div className="min-w-0">
                                    <p className="text-xs font-semibold text-slate-700">新资料自动整理</p>
                                    <p className="mt-1 text-xs text-slate-500">本轮新资料会发给模型，可能产生费用</p>
                                </div>
                                <Switch checked={!!access.autoOrganize} disabled={dirty || sending} onChange={autoOrganize => patch({autoOrganize})} aria-label="新资料自动整理" />
                            </div>}
                            {inject.positions && <div className="space-y-2">
                                <div className="flex items-center justify-between gap-3">
                                    <span className="text-xs font-semibold text-slate-700">单聊主动关心</span>
                                    <Switch checked={!!access.checkIn} disabled={sending || dirty} aria-label="单聊主动关心"
                                        onChange={checkIn=>patch({checkIn,pauseUntil:undefined})}/>
                                </div>
                                {access.checkIn && <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                                    <span className="mr-auto">跟随免打扰</span>
                                    <button disabled={sending || dirty} className="rounded-xl bg-white px-2.5 py-2 font-semibold text-sky-700 hover:bg-sky-100 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
                                        onClick={()=>patch({pauseUntil:(access.pauseUntil ?? 0)>Date.now() ? undefined : new Date().setHours(24,0,0,0)})}>
                                        {(access.pauseUntil ?? 0)>Date.now() ? '恢复关心' : '今天先不聊'}
                                    </button>
                                </div>}
                            </div>}
                            <JobInbox files={staleDrop ? undefined : drop?.files} onReceived={onReceived} salaryOk={aiPerms.posSalary} key={plan.id + '/' + char.id + (staleDrop ? '/stale' : '')} messages={messages} plan={plan.id} role={char.id} positions={positions}
                                sendImage={access.collect ? file=>onSendPhoto(file,scope) : undefined}
                                send={access.collect ? (text,receipt)=>onSendMaterial(text,scope,receipt) : undefined}
                                retry={canOrganize(access)
                                    ? ids => onTask({...scope,kind:'retry',messages:ids},'请只整理这 '+ids.length+' 份求职资料，告诉我缺了什么和下一步。') : undefined}
                                refresh={onRefresh} onDraft={onDraft} generating={generating}
                                jump={id => { void leave(()=>onJump(id)); }} />
                            <div>
                                <p className="text-[11px] font-bold text-slate-600 mb-1.5">可读取的简历</p>
                                <div className="flex gap-1.5">
                                    {([['none', '不读取'], ['digest', '摘要'], ['raw', '全文']] as const).map(([v, label]) => (
                                        <button key={v} aria-pressed={inject.resume===v} disabled={dirty || sending} onClick={() => patchInject({ resume: v })}
                                            className={`px-3 py-1.5 text-[11px] font-bold rounded-lg border transition-all hover:opacity-80 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50 active:scale-95 ${inject.resume === v ? 'bg-sky-100 text-sky-600 border-sky-300' : 'bg-white text-slate-400 border-slate-200'}`}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {([
                                ['profile', '竞争力档案', inject.profile] as const,
                                ['positions', '岗位摘要', inject.positions] as const,
                                ['notes', '笔记本条目', inject.notes] as const,
                            ]).map(([key, label, on]) => (
                                <div key={key} className="flex items-center justify-between gap-2 px-1">
                                    <span className="text-xs font-semibold text-slate-600">{label}</span>
                                    <Switch size="sm" aria-label={label} checked={on} disabled={dirty || sending} onChange={value=>patchInject({[key]:value})}/>
                                </div>
                            ))}
                            {/* 允许修改（纯人类授权，逐项勾选；关掉 = AI 发了指令也不会落库） */}
                            <div className="pt-2.5 border-t border-sky-200/60">
                                <p className="text-[11px] font-bold text-slate-600 mb-1">允许修改</p>
                                {([
                                    ['岗位', [
                                        ['posProgress', '建卡 / 改阶段进展 / 环节 / 面试时间'] as const,
                                        ['posFields', '改岗位名 / 项目 / JD / 地点 / 下一步'] as const,
                                        ['posSalary', '读写薪资'] as const,
                                    ]] as const,
                                    ['笔记', [
                                        ['noteCreate', '新建笔记'] as const,
                                        ['noteEdit', '改写已有笔记'] as const,
                                    ]] as const,
                                    ['档案', [
                                        ['profile', '改竞争力档案（竞争点 / 改进点 / 方向）'] as const,
                                    ]] as const,
                                ]).map(([group, items]) => (
                                    <div key={group} className="mb-1.5">
                                        <p className="text-[10px] font-bold text-slate-400 mb-1">{group}</p>
                                        <div className="space-y-1.5">
                                            {items.map(([key, label]) => {
                                                const on = aiPerms[key];
                                                return (
                                                    <div key={key} className="flex items-center justify-between gap-2 px-1">
                                                        <span className="text-xs text-slate-600">{label}</span>
                                                        <Switch size="sm" aria-label={label} checked={on} disabled={dirty || sending} onChange={value=>patchAiPerms({[key]:value})}/>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                {/* 岗位卡列表 */}
                <div>
                    <p className="text-xs font-black text-slate-700 mb-2">在推进的岗位</p>
                    {activePositions.length === 0 ? (
                        <p className="text-[11px] text-slate-400 px-1">暂无进行中的岗位</p>
                    ) : (
                        <div className="space-y-2">
                            {activePositions.map(p => (
                                <div key={p.id} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="text-[13px] font-bold text-slate-700">{p.code}</span>
                                        <span className="text-[11px] text-slate-400 truncate flex-1">{p.title}</span>
                                        <select
                                            aria-label={p.code + p.title + '阶段'}
                                            value={p.stage}
                                            onChange={e => advanceStage(p, e.target.value as JobStage)}
                                            className={`text-[10px] font-semibold rounded-full px-2 py-1 outline-none border-0 focus-visible:ring-2 focus-visible:ring-sky-400 hover:opacity-80 disabled:opacity-50 [color-scheme:light] ${STAGE_STYLE[p.stage]}`}
                                        >
                                            {(Object.keys(STAGE_LABEL) as JobStage[]).map(st => (
                                                <option key={st} value={st}>{STAGE_LABEL[st]}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="mt-1 flex items-center gap-2">
                                        <span className="min-w-0 flex-1 text-[11px] text-sky-700">{jobAction(p)?.text}</span>
                                        {enabled && inject.positions && isOpenJob(p) && <button disabled={generating || dirty || sending} onClick={()=>practice(p)}
                                            className="shrink-0 rounded-xl bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50">练一题</button>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* 最近笔记 */}
                <div>
                    <p className="text-xs font-black text-slate-700 mb-2">最近笔记</p>
                    {recentNotes.length === 0 ? (
                        <p className="text-[11px] text-slate-400 px-1">笔记本还是空的。</p>
                    ) : (
                        <div className="space-y-1.5">
                            {recentNotes.map(n => {
                                const open = expandedNoteId === n.id;
                                return (
                                    <button
                                        key={n.id}
                                        onClick={() => setExpandedNoteId(open ? null : n.id)}
                                        className="w-full text-left rounded-xl border border-slate-200 bg-white px-3 py-2.5 active:scale-[0.99] transition-transform"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="shrink-0 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-500">{NOTE_KIND_LABEL[n.kind] || n.kind}</span>
                                            <span className="text-[12px] font-semibold text-slate-700 truncate flex-1">{n.title}</span>
                                            <span className="text-[11px] text-slate-500">{open ? '收起' : '全文'}</span>
                                        </div>
                                        {open && (
                                            <p className="text-[11px] leading-5 text-slate-500 mt-2 whitespace-pre-wrap max-h-52 overflow-y-auto no-scrollbar">{n.content}</p>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* 简历库 */}
                <div>
                    <p className="text-xs font-black text-slate-700 mb-2">简历库</p>
                    {resumes.length === 0 ? (
                        <p className="text-[11px] text-slate-400 px-1">还没导入过简历——去上岸计划里导入（本地自动脱敏）。</p>
                    ) : (
                        <div className="space-y-1.5">
                             {preview && (
                                <div className="space-y-2 rounded-xl bg-slate-50 p-3">
                                    <p className="text-xs font-semibold text-slate-700">核对隐私信息</p>
                                    <div className="whitespace-pre-wrap break-words text-xs text-slate-600 max-h-52 overflow-y-auto no-scrollbar">{preview.rawText}</div>
                                    <div className="flex justify-end gap-2">
                                        <button onClick={() => setPreview(undefined)} className="rounded-lg bg-white px-3 py-2 text-xs text-slate-600 hover:bg-slate-100">取消</button>
                                        <button onClick={() => leave(()=>onSendResume(preview))} className="rounded-lg bg-sky-500 px-3 py-2 text-xs text-white hover:bg-sky-600">发给 {char.name}</button>
                                    </div>
                                </div>
                            )}
                            {resumes.map(r => (
                                <div key={r.id} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                                    <span className="text-[12px] font-semibold text-slate-700 truncate flex-1">{r.name}</span>
                                    <span className="text-[11px] text-slate-500 shrink-0">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
                                    <button
                                        onClick={() => setPreview(r)}
                                        className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-lg bg-sky-500 text-white active:scale-95 transition-transform"
                                    >预览</button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* 跳工作台 */}
                <button
                    onClick={() => leave(onOpenApp)}
                    className="w-full py-3 rounded-2xl bg-gradient-to-r from-sky-500 to-cyan-500 text-white text-sm font-bold active:scale-[0.98] transition-transform"
                >打开上岸计划工作台</button>
            </fieldset>
        </Modal>
    );
};

export default JobHuntPanelModal;
