import JobInbox from './JobInbox';
import Switch from '../os/Switch';
import React, { useState, useEffect, useCallback } from 'react';
import { activePlan, accessFor, type JobPlan, type JobAccess } from '../../utils/jobPlans';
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
    onSendMaterial: (text: string) => Promise<void>;
    onJump: (id: number) => void;
}

const JobHuntPanelModal: React.FC<JobHuntPanelModalProps> = ({
    isOpen, onClose, char, onToggleJobHunt, onSendResume, onOpenApp, onSendMaterial, onJump, messages,
}) => {
    const [positions, setPositions] = useState<JobPosition[]>([]);
    const [notes, setNotes] = useState<JobNote[]>([]);
    const [resumes, setResumes] = useState<JobResume[]>([]);
    const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
    const [plan, setPlan] = useState<JobPlan>();
    const [access, setAccess] = useState<JobAccess>();
    const [preview, setPreview] = useState<JobResume>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!isOpen) return;
        let live = true;
        setExpandedNoteId(null);
        setPlan(undefined);
        setPreview(undefined);
        setError('');
        const refresh = async () => {
            const current = activePlan(await DB.getJobPlans());
            const [p,n,r] = await Promise.all([DB.getJobPositions(current.id), DB.getJobNotes(current.id), DB.getJobResumes(current.id)]);
            if (!live) return;
            setPositions(p);
            setNotes(n);
            setResumes(r);
            setAccess(accessFor(current, char.id, !!char.jobHuntEnabled, loadJhSettings()));
            setPlan(current);
        };
        const load = () => refresh().catch(e => { if (live) setError(e.message); });
        load();
        window.addEventListener('sully-job-updated',load);
        return () => { live = false; window.removeEventListener('sully-job-updated',load); };
    }, [isOpen, char.id]);

    const advanceStage = useCallback(async (pos: JobPosition, stage: JobStage) => {
        const now = Date.now();
        await DB.saveJobPosition({
            ...pos, stage, timeline: [...pos.timeline, { ts: now, stage }], updatedAt: now,
        });
        setPositions(await DB.getJobPositions(pos.planId));
    }, []);

    if (!isOpen) return null;

    if (!plan || !access) return <Modal isOpen onClose={onClose} title="上岸计划"><p className="text-sm text-slate-500">{error || '读取中…'}</p></Modal>;
    const { enabled, inject, aiPerms } = access;
    const patch = async (update: Partial<JobAccess>) => {
        setBusy(true);
        setError('');
        try {
            const changed = activePlan(await DB.changeJobPlan(plan.id, {role: char.id, access: {...access, ...update}, legacyEnabled: !!char.jobHuntEnabled}));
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
        <Modal isOpen={isOpen} onClose={onClose} title="上岸计划">
             {error && <p role="alert" className="mb-2 text-xs text-rose-600">{error}</p>}
            <fieldset className="space-y-4 min-w-0 disabled:opacity-60" disabled={busy}>
                {/* 求职模式开关 */}
                <div className={`rounded-2xl border p-4 transition-colors ${enabled ? 'bg-sky-50/80 border-sky-200' : 'bg-slate-50 border-slate-200'}`}>
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-black text-slate-700">委托 {char.name}</p>
                            <p className="mt-1 text-xs text-slate-500">{plan.title}</p>
                        </div>
                        <Switch checked={enabled} onChange={value => patch({enabled:value})} aria-label="本轮委托" />
                    </div>
                    {enabled && (
                        <div className="mt-3 pt-3 border-t border-sky-200/60 space-y-2.5">
                            <div className="flex gap-3 items-center justify-between">
                                <span className="text-xs font-semibold text-slate-700">连续收件</span>
                                <Switch checked={!!access.collect} onChange={value => patch({collect:value})} aria-label="连续收件" />
                            </div>
                            <p className="text-[11px] text-slate-500">本轮单聊的求职文字、图片和转发</p>
                            <JobInbox messages={messages} plan={plan.id} role={char.id} positions={positions} send={access.collect ? onSendMaterial : undefined} jump={id => { onClose(); onJump(id); }} />
                            <div>
                                <p className="text-[11px] font-bold text-slate-600 mb-1.5">可读取的简历</p>
                                <div className="flex gap-1.5">
                                    {([['none', '不注入'], ['digest', '摘要'], ['raw', '全文']] as const).map(([v, label]) => (
                                        <button key={v} onClick={() => patchInject({ resume: v })}
                                            className={`px-3 py-1.5 text-[11px] font-bold rounded-lg border transition-all active:scale-95 ${inject.resume === v ? 'bg-sky-100 text-sky-600 border-sky-300' : 'bg-white text-slate-400 border-slate-200'}`}>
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
                                <button key={key} onClick={() => patchInject({ [key]: !on } as Partial<JobHuntSettings['inject']>)}
                                    className="w-full flex items-center justify-between px-1 active:scale-[0.99] transition-transform">
                                    <span className="text-[11px] font-bold text-slate-600">{label}</span>
                                    <span className={`w-9 h-5 rounded-full p-0.5 transition-colors ${on ? 'bg-sky-500' : 'bg-slate-300'}`}>
                                        <span className={`block w-4 h-4 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
                                    </span>
                                </button>
                            ))}
                            {/* 允许修改（纯人类授权，逐项勾选；关掉 = AI 发了指令也不会落库） */}
                            <div className="pt-2.5 border-t border-sky-200/60">
                                <p className="text-[11px] font-bold text-slate-600 mb-1">允许修改</p>
                                {([
                                    ['岗位', [
                                        ['posProgress', '建卡 / 改阶段进展 / 环节 / 面试时间'] as const,
                                        ['posFields', '改岗位名 / 项目 / JD / 地点 / 下一步'] as const,
                                        ['posSalary', '查看并改动薪资（关掉 = 看不到也改不了）'] as const,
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
                                                    <button key={key} onClick={() => patchAiPerms({ [key]: !on } as Partial<JobHuntSettings['aiPerms']>)}
                                                        className="w-full flex items-center justify-between px-1 active:scale-[0.99] transition-transform">
                                                        <span className="text-[11px] text-slate-600">{label}</span>
                                                        <span className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${on ? 'bg-sky-500' : 'bg-slate-300'}`}>
                                                            <span className={`block w-4 h-4 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
                                                        </span>
                                                    </button>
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
                        <p className="text-[11px] text-slate-400 px-1">还没有岗位卡——开着求职模式直接和 {char.name} 聊投递，TA 会帮你建。</p>
                    ) : (
                        <div className="space-y-2">
                            {activePositions.map(p => (
                                <div key={p.id} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                                    <div className="flex items-center gap-2">
                                        <span className="text-[13px] font-bold text-slate-700">{p.code}</span>
                                        <span className="text-[11px] text-slate-400 truncate flex-1">{p.title}</span>
                                        <select
                                            value={p.stage}
                                            onChange={e => advanceStage(p, e.target.value as JobStage)}
                                            className={`text-[10px] font-semibold rounded-full px-2 py-1 outline-none border-0 ${STAGE_STYLE[p.stage]}`}
                                        >
                                            {(Object.keys(STAGE_LABEL) as JobStage[]).map(st => (
                                                <option key={st} value={st}>{STAGE_LABEL[st]}</option>
                                            ))}
                                        </select>
                                    </div>
                                    {p.nextStep && <p className="text-[11px] text-sky-600 mt-1">下一步：{p.nextStep}</p>}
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
                                            <span className="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-500">{NOTE_KIND_LABEL[n.kind] || n.kind}</span>
                                            <span className="text-[12px] font-semibold text-slate-700 truncate flex-1">{n.title}</span>
                                            <span className="text-[9px] text-slate-300">{open ? '收起' : '全文'}</span>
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
                                        <button onClick={() => { onSendResume(preview); onClose(); }} className="rounded-lg bg-sky-500 px-3 py-2 text-xs text-white hover:bg-sky-600">发给 {char.name}</button>
                                    </div>
                                </div>
                            )}
                            {resumes.map(r => (
                                <div key={r.id} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                                    <span className="text-[12px] font-semibold text-slate-700 truncate flex-1">{r.name}</span>
                                    <span className="text-[9px] text-slate-300 shrink-0">{new Date(r.createdAt).toLocaleDateString('zh-CN')}</span>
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
                    onClick={() => { onClose(); onOpenApp(); }}
                    className="w-full py-3 rounded-2xl bg-gradient-to-r from-sky-500 to-cyan-500 text-white text-sm font-bold active:scale-[0.98] transition-transform"
                >打开上岸计划工作台</button>
            </fieldset>
        </Modal>
    );
};

export default JobHuntPanelModal;
