import { trackEvent } from '../utils/analytics';
import JobInbox from '../components/chat/JobInbox';
import Checkbox from '../components/os/Checkbox';
import {useConfirmDialog} from '../hooks/useConfirmDialog';
// 上岸计划 — 角色辅助求职工作台
// 定位：聊天是过程，沉淀下来的岗位进展/面试评价/简历建议才是资产。视觉像备忘录。
// 对话流是文档流而非气泡（参照 StudyApp 骨架）：角色发言=完整 markdown 块，用户发言=浅色引用条。
// 隐私两道闸：公司代号制（companyNameLocal 永不进 prompt）+ 简历/入记忆文本本地脱敏。
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useOS } from '../context/OSContext';
import { useBackGuard } from '../hooks/useBackGuard';
import { DB } from '../utils/db';
import {
    CharacterProfile, JobSession, JobPosition, JobNote, JobResume, JobProfile,
    JobChatMessage, JobStage, JobNoteKind, AppID,
} from '../types';
import { ContextBuilder } from '../utils/context';
import { resilientFetch } from '../utils/resilientFetch';
import { parseJobHuntCommands } from '../utils/jobHuntParser';
import Modal from '../components/os/Modal';
import { activePlan, type JobPlans } from '../utils/jobPlans';
import { applyJobDirectives, buildPositionPromptLine, fmtJobTime, nextInterviewTs, waitingDays, ROUND_KIND_LABEL, ROUND_STATUS_LABEL, relTimeLabel } from '../utils/jobDirectives';
import { parseResumeIntoProfile } from '../utils/jobProfileGen';
import { JobHuntSettings, JH_SETTINGS_KEY, loadJhSettings, JobApiRef } from '../utils/jobHuntSettings';
import { exportSingleNote, exportAllNotes, exportTextEntries } from '../utils/jobNoteExport';
import { redactPrivacy, codifyCompanies, genCompanyCode, RedactResult, NameRedactMode } from '../utils/privacyRedact';
import { synthesizeSpeech, characterHasVoice } from '../utils/ttsRouter';
import { hashTtsParams, getCachedTts, saveCachedTts } from '../utils/ttsCache';
import { CallCapture } from '../utils/callCapture';
import { startStt, startCloudStt, isAudioRecordingSupported, resolveSttProvider, SttProviderConfig } from '../utils/speechToText';
import {
    ReadCvLogo, PaperPlaneTilt, Microphone, Plus, CaretLeft, Notebook, Briefcase,
    ChatsCircle, FileText, Trash, SpeakerHigh, StopCircle, X, CircleNotch, UploadSimple,
    GearSix, Plugs, Question, ShieldCheck, PencilSimple, Compass,
} from '@phosphor-icons/react';
import { RealtimeContextManager, defaultRealtimeConfig } from '../utils/realtimeContext';
import { getDailyScheduleForChar } from '../utils/dailySchedule';
import { isScheduleFeatureOn } from '../utils/scheduleGenerator';
import { resolveCharTimeZone, nowInTimeZone } from '../utils/timezone';
import CharApiHubModal from '../components/chat/CharApiHubModal';
import ApiConnectionPicker from '../components/os/ApiConnectionPicker';
import { readJobDocument } from '../utils/jobDocument';

const parseInline = (line: string): React.ReactNode[] => {
    const tokenRegex = /(\*\*[^*]+?\*\*|\*[^*]+?\*|`[^`]+?`)/g;
    return line.split(tokenRegex).map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
            return <strong key={i} className="text-slate-900 font-semibold">{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
            return <em key={i} className="text-slate-600 italic">{part.slice(1, -1)}</em>;
        }
        if (part.startsWith('`') && part.endsWith('`')) {
            return <code key={i} className="bg-slate-100 text-sky-700 px-1.5 py-0.5 rounded font-mono text-xs mx-0.5">{part.slice(1, -1)}</code>;
        }
        return <span key={i}>{part}</span>;
    });
};

const MarkdownBlock: React.FC<{ text: string }> = ({ text }) => {
    // 代码块先摘出来保护，避免被按行切割
    const storedCode: string[] = [];
    const processed = text.replace(/```[\s\S]*?```/g, (match) => {
        storedCode.push(match.replace(/^```\w*\r?\n?/, '').replace(/```$/, ''));
        return `\u000a__JH_CODE_${storedCode.length - 1}__\u000a`;
    });
    const lines = processed.split(/\r?\n/);
    return (
        <div className="text-[15px] leading-relaxed text-slate-700">
            {lines.map((line, index) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={index} className="h-2" />;
                const codeMatch = trimmed.match(/^__JH_CODE_(\d+)__$/);
                if (codeMatch) {
                    return (
                        <pre key={index} className="bg-slate-900 text-slate-100 p-3 rounded-xl font-mono text-xs my-2 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                            {storedCode[parseInt(codeMatch[1])]}
                        </pre>
                    );
                }
                if (trimmed.startsWith('### ')) return <h4 key={index} className="text-[15px] font-bold text-slate-900 mt-3 mb-1">{parseInline(trimmed.slice(4))}</h4>;
                if (trimmed.startsWith('## ')) return <h3 key={index} className="text-base font-bold text-slate-900 mt-4 mb-1.5">{parseInline(trimmed.slice(3))}</h3>;
                if (trimmed.startsWith('# ')) return <h2 key={index} className="text-lg font-bold text-slate-900 mt-4 mb-2">{parseInline(trimmed.slice(2))}</h2>;
                if (trimmed.startsWith('> ')) {
                    return <div key={index} className="border-l-[3px] border-sky-300 bg-sky-50/60 px-3 py-1.5 my-1.5 rounded-r-lg text-slate-600">{parseInline(trimmed.slice(2))}</div>;
                }
                if (/^[-•]\s/.test(trimmed)) {
                    return (
                        <div key={index} className="flex gap-2 my-1 pl-1">
                            <span className="text-sky-500 mt-0.5 shrink-0">•</span>
                            <span>{parseInline(trimmed.slice(2))}</span>
                        </div>
                    );
                }
                const numMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
                if (numMatch) {
                    return (
                        <div key={index} className="flex gap-2 my-1 pl-1">
                            <span className="text-sky-600 font-semibold shrink-0">{numMatch[1]}.</span>
                            <span>{parseInline(numMatch[2])}</span>
                        </div>
                    );
                }
                return <p key={index} className="my-1">{parseInline(line)}</p>;
            })}
        </div>
    );
};

// ─── 展示常量 ───────────────────────────────────────────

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
    rejected: 'bg-rose-100 text-rose-500',
};
const NOTE_KIND_LABEL: Record<JobNoteKind, string> = {
    eval: '面试评价', resume_advice: '简历建议', analysis: '岗位分析', note: '随手记',
};
const NOTE_KIND_STYLE: Record<JobNoteKind, string> = {
    eval: 'bg-sky-100 text-sky-700',
    resume_advice: 'bg-violet-100 text-violet-700',
    analysis: 'bg-amber-100 text-amber-700',
    note: 'bg-slate-100 text-slate-600',
};
const INTERVIEW_QUESTION_COUNT = 5;

// 阶段进度权重（排序用）：观望→投递→笔试→面试→沟通Offer→上岸；已结束排最后
const STAGE_ORDER: Record<JobStage, number> = {
    watching: 0, applied: 1, written: 2, interview: 3, offer_talk: 4, offer: 5, rejected: 6,
};

// 环节状态胶囊配色（与聊天聚合卡同色系）
const ROUND_STATUS_STYLE: Record<string, string> = {
    pending: 'bg-slate-100 text-slate-500',
    scheduled: 'bg-cyan-100 text-cyan-700',
    awaiting: 'bg-amber-100 text-amber-700',
    passed: 'bg-emerald-100 text-emerald-700',
    failed: 'bg-rose-100 text-rose-500',
};

// datetime-local 输入值 ⇄ 时间戳
const tsToLocalInput = (ts?: number): string => {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const localInputToTs = (v: string): number | undefined => {
    if (!v.trim()) return undefined;
    const ts = new Date(v).getTime();
    return Number.isFinite(ts) ? ts : undefined;
};
// 面试倒计时文案（按自然日算）
const ivCountdownLabel = (ts: number): string => {
    const now = new Date();
    const d = new Date(ts);
    const dayDiff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86400000);
    return dayDiff <= 0 ? '就在今天' : dayDiff === 1 ? '就在明天' : `还有 ${dayDiff} 天`;
};

// ─── 工作台本地设置（提取至 utils/jobHuntSettings.ts，单聊注入/通话多方共读）───

const genId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

type SttPhase = 'idle' | 'starting' | 'listening' | 'recognizing';

// ─── 主组件 ─────────────────────────────────────────────

// 2.0 旧会话迁移的模块级同步闸：StrictMode 双跑 effect 时第二次能同步看到，
// 不像 localStorage 标记要等异步迁移跑完才写入
let jobMigrationRunning = false;

// ─── 竞争力档案：灯塔与潮汐视图 ───────────────────────────
// 中心圆=你+方向；上方竞争点(海蓝绿)、下方改进点(暖沙)，各自沿中心潮线左右交错浮出。
// 高级感靠中心线+潮汐圆点+留白，不用卡片侧边彩色竖条。
const computeProfileStats = (p: JobProfile | null) => {
    const s = p?.strengths.length || 0;
    const g = p?.gaps.length || 0;
    const hasDir = !!(p?.direction && p.direction.trim());
    const parts: string[] = [hasDir ? '方向清晰' : '方向待定'];
    if (s) parts.push(`${s} 项竞争力`);
    if (g) parts.push(`${g} 项待补`);
    if (s && g) parts.push(g > s ? '重心在补短板' : (s >= g * 2 ? '优势明显' : '攻守均衡'));
    return { s, g, hasDir, hasAny: hasDir || s > 0 || g > 0, line: parts.join(' ') };
};

const TideChip: React.FC<{ text: string; tone: 'sea' | 'sand'; tag?: string }> = ({ text, tone, tag }) => (
    <div className={`rounded-2xl px-3 py-1.5 text-[11px] leading-snug shadow-sm border ${tone === 'sea' ? 'bg-emerald-50 text-emerald-800 border-emerald-200/70' : 'bg-amber-50 text-amber-800 border-amber-200/70'}`}>
        {tag && <span className={`font-semibold mr-1 ${tone === 'sea' ? 'text-emerald-500/80' : 'text-amber-500/80'}`}>{tag}</span>}{text}
    </div>
);

// 一行=一枚浪花：左/右交错贴向中心潮线，中点一个潮汐圆点接在线上
const TideRow: React.FC<{ children: React.ReactNode; side: 'left' | 'right'; tone: 'sea' | 'sand' }> = ({ children, side, tone }) => (
    <div className="relative grid grid-cols-2 items-center">
        {side === 'left'
            ? <><div className="flex justify-end pr-4">{children}</div><div /></>
            : <><div /><div className="flex justify-start pl-4">{children}</div></>}
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full ring-2 ring-white shadow-sm" style={{ background: tone === 'sea' ? '#34d399' : '#fbbf24' }} />
    </div>
);

const renderProfileTide = (p: JobProfile | null, compact: boolean) => {
    const strengths = p?.strengths || [];
    const gaps = p?.gaps || [];
    const sList = compact ? strengths.slice(0, 3) : strengths;
    const gList = compact ? gaps.slice(0, 3) : gaps;
    const dir = (p?.direction || '').trim();
    return (
        <div className="relative py-1">
            {/* 中心潮线 */}
            <div className="absolute left-1/2 -translate-x-1/2 top-3 bottom-3 w-px bg-gradient-to-b from-emerald-200/60 via-sky-300/50 to-amber-200/60" />
            {/* 上：竞争点 */}
            {sList.length > 0 && (
                <div className="space-y-2 mb-2">
                    {!compact && <div className="text-center text-[10px] tracking-[0.2em] text-emerald-500/70 mb-1">竞争点 已上岸的浪</div>}
                    {sList.map((s, i) => <TideRow key={s.id} side={i % 2 ? 'right' : 'left'} tone="sea"><TideChip text={s.text} tone="sea" /></TideRow>)}
                </div>
            )}
            {/* 中心圆：你 + 方向 */}
            <div className="relative flex justify-center my-1.5">
                <div className="w-[78px] h-[78px] rounded-full p-[2px] shadow-md bg-gradient-to-br from-sky-500 via-sky-400 to-amber-200">
                    <div className="w-full h-full rounded-full bg-white flex flex-col items-center justify-center px-1.5">
                        <Compass className="w-5 h-5 text-sky-500" weight="duotone" />
                        <span className="text-[9px] text-slate-500 mt-0.5 text-center leading-tight line-clamp-2">{dir || '设定方向'}</span>
                    </div>
                </div>
            </div>
            {/* 下：改进点 */}
            {gList.length > 0 && (
                <div className="space-y-2 mt-2">
                    {!compact && <div className="text-center text-[10px] tracking-[0.2em] text-amber-500/70 mb-1">改进点 待涨的潮</div>}
                    {gList.map((g, i) => <TideRow key={g.id} side={i % 2 ? 'right' : 'left'} tone="sand"><TideChip text={g.text} tone="sand" tag={g.kind === 'resume' ? '简历' : '策略'} /></TideRow>)}
                </div>
            )}
        </div>
    );
};

const JobHuntApp: React.FC = () => {
    const [plans, setPlans] = useState<JobPlans>();
    const [error, setError] = useState('');
    useEffect(() => { DB.getJobPlans().then(setPlans, e => setError(e.message)); }, []);
    if (!plans) return <div className="p-6 text-sm text-slate-600">{error || '读取中…'}</div>;
    return <JobWorkspace key={plans.active} plans={plans} onChange={setPlans} />;
};

const JobWorkspace: React.FC<{plans: JobPlans; onChange: (plans: JobPlans) => void}> = ({plans, onChange}) => {
    const plan = activePlan(plans);
    const [manage, setManage] = useState(false);
    const [name, setName] = useState('');
    const [carryResume,setCarryResume] = useState('');
    useEffect(()=>{ if (!manage) setCarryResume(''); },[manage]);
    const [changing, setChanging] = useState(false);
    const changePlan = async (edit: Parameters<typeof DB.changeJobPlan>[1]) => {
        setChanging(true);
        try {
            onChange(await DB.changeJobPlan(plan.id, edit));
            if ('create' in edit) trackEvent('归档并新建求职计划');
            if ('activate' in edit) trackEvent('切换求职计划');
            setManage(false);
        } catch (e: any) { trackEvent('保存求职计划失败'); addToast(e.message, 'error'); }
        finally { setChanging(false); }
    };
    const {requestConfirm,confirmDialog}=useConfirmDialog({portal:true});
    const { closeApp, characters, activeCharacterId, setActiveCharacterId, openApp, apiConfig, addToast, userProfile, memoryPalaceConfig, realtimeConfig, updateCharacter, openCallWithChar } = useOS();

    // 数据
    const [sessions, setSessions] = useState<JobSession[]>([]);
    const [positions, setPositions] = useState<JobPosition[]>([]);
    const [notes, setNotes] = useState<JobNote[]>([]);
    const [resumes, setResumes] = useState<JobResume[]>([]);
    const [jobProfile, setJobProfile] = useState<JobProfile | null>(null);
    const [parsingResumeId, setParsingResumeId] = useState<string | null>(null);

    // 视图
    const [view, setView] = useState<'home' | 'chat'>('home');
    const [homeTab, setHomeTab] = useState<'sessions' | 'positions' | 'notebook'>('sessions');
    const [activeSession, setActiveSession] = useState<JobSession | null>(null);
    const [selectedCharId, setSelectedCharId] = useState<string>(activeCharacterId);

    // 聊天
    const [input, setInput] = useState('');
    const practiceDrafts = useRef(new Map<string, string>());
    const visibleSession = useRef<string | undefined>(undefined);
    const openPractice = (session: JobSession) => {
        visibleSession.current = session.id;
        setActiveSession(session);
        setInput(practiceDrafts.current.get(session.id) ?? '');
        setView('chat');
    };
    const [isSending, setIsSending] = useState(false);
    const [typingText, setTypingText] = useState('');   // 打字机的当前展示文本
    const [showPlusMenu, setShowPlusMenu] = useState(false);
    const scrollRef = useRef<HTMLDivElement>(null);
    const typingTimerRef = useRef<any>(null);
    const chatInputRef = useRef<HTMLTextAreaElement>(null);
    // 岗位保存防重入锁：async 保存期间双击会重复创建岗位（新建分支每次 genId 新 id）。
    const posSavingRef = useRef(false);

    // 弹窗
    const [showNewPosition, setShowNewPosition] = useState(false);
    const [editingPosition, setEditingPosition] = useState<JobPosition | null>(null);
    const [viewingNote, setViewingNote] = useState<JobNote | null>(null);
    const [showResumePicker, setShowResumePicker] = useState(false);
    const [resumePreview, setResumePreview] = useState<{ name: string; format: JobResume['sourceFormat']; result: RedactResult } | null>(null);
    const [showPasteImport, setShowPasteImport] = useState(false);
    const [pasteText, setPasteText] = useState('');
    const [importBusy, setImportBusy] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    // 简历导入 生成脱敏预览前先弹打码选项（默认勾选基础敏感信息+姓名，公司/学校/项目名靠手填词）
    const [pendingImport, setPendingImport] = useState<{ name: string; format: JobResume['sourceFormat']; rawText: string } | null>(null);
    const [impPii, setImpPii] = useState(true);
    const [impName, setImpName] = useState(true);
    const [impNameMode, setImpNameMode] = useState<NameRedactMode>('fixed');
    const [impCustom, setImpCustom] = useState(true); // 公司/学校/项目名打码总开关（默认开）
    const [impCustomTerms, setImpCustomTerms] = useState('');
    const [impCustomMode, setImpCustomMode] = useState<'hide' | 'initial' | 'pinyin'>('hide');
    // 脱敏预览 可编辑正文 + Markdown 渲染/编辑态切换
    const [previewEditText, setPreviewEditText] = useState('');
    const [previewMdMode, setPreviewMdMode] = useState(false);

    // 新建岗位表单
    const [posCode, setPosCode] = useState('');
    const [posTitle, setPosTitle] = useState('');
    const [posCompanyLocal, setPosCompanyLocal] = useState('');
    const [posNextStep, setPosNextStep] = useState('');
    const [posJd, setPosJd] = useState('');
    const [posHrName, setPosHrName] = useState('');
    const [posProjectName, setPosProjectName] = useState('');
    const [posLocation, setPosLocation] = useState('');
    const [posSalary, setPosSalary] = useState(''); // 薪资（自由文本，范围或单个数）
    const [posStage, setPosStage] = useState<JobStage>('applied'); // 当前阶段（编辑可改，改了记一条时间线）
    const [posNotes, setPosNotes] = useState(''); // 岗位笔记（多行，注入时同 JD 脱敏+截断）
    const [deadline, setDeadline] = useState('');
    const [submitted, setSubmitted] = useState(false);
    const [resumeVersion, setResumeVersion] = useState('');
    const [posInterviewAt, setPosInterviewAt] = useState(''); // datetime-local 值，空=未定/清除
    const [posWaiting, setPosWaiting] = useState(false);
    // 代号是否被用户手改过：手改即锁（codeLocked），自动生成与 AI 都不再覆盖
    const [posCodeDirty, setPosCodeDirty] = useState(false);
    // 岗位卡上展开查看 JD 的卡片 id（同时只展开一张）
    const [jdOpenId, setJdOpenId] = useState<string | null>(null);
    // 岗位卡上展开查看笔记的卡片 id（与 JD 展开互不影响）
    const [notesOpenId, setNotesOpenId] = useState<string | null>(null);
    // 岗位浏览工具条（纯前端过滤排序）
    const [posSearch, setPosSearch] = useState('');
    const [posStageFilter, setPosStageFilter] = useState<Set<JobStage>>(new Set());
    const [posSort, setPosSort] = useState<'updated' | 'stage' | 'company'>('updated');
    const [posGroupBy, setPosGroupBy] = useState<'none' | 'stage' | 'title'>('none');
    // 多选批量操作
    const [posSelectMode, setPosSelectMode] = useState(false);
    const [selectedPosIds, setSelectedPosIds] = useState<Set<string>>(new Set());
    // 顶栏角色切换下拉
    const [showCharPicker, setShowCharPicker] = useState(false);
    // C3 驾驶舱：竞争力档案编辑 + 模拟练习入口
    const [showProfileEdit, setShowProfileEdit] = useState(false);
    const [showProfileDetail, setShowProfileDetail] = useState(false);
    const [showPracticeSetup, setShowPracticeSetup] = useState(false);
    const [profDirection, setProfDirection] = useState('');
    const [profNewEdge, setProfNewEdge] = useState('');
    const [profNewGap, setProfNewGap] = useState('');
    const [profNewGapKind, setProfNewGapKind] = useState<'strategy' | 'resume'>('strategy');
    const [practiceTargetId, setPracticeTargetId] = useState<string>(''); // '' = 综合面试
    const [practiceForm, setPracticeForm] = useState<'text' | 'voice' | 'video'>('voice');
    const [practiceMode, setPracticeMode] = useState<'strict' | 'coach'>('strict');
    const [practiceExtra, setPracticeExtra] = useState('');
    const [practiceTplName, setPracticeTplName] = useState('');
    const removeTemplate = async (id: string, name: string) => {
        if (await requestConfirm({title:'删除练习模板',message:'删除「'+name+'」？',confirmText:'删除',variant:'danger'})) {
            patchJhSettings({ practiceTemplates: jhSettings.practiceTemplates.filter(x => x.id !== id) });
        }
    };
    // C5 笔记人工编辑态
    const [noteEditing, setNoteEditing] = useState(false);
    const [noteEditTitle, setNoteEditTitle] = useState('');
    const [noteEditContent, setNoteEditContent] = useState('');
    const [noteTagInput, setNoteTagInput] = useState(''); // 笔记详情里新增标签的输入
    // 笔记本 tab 工具条：搜索 / 类型筛选 / 标签筛选 / 排序 / 分组
    const [noteSearch, setNoteSearch] = useState('');
    const [noteKindFilter, setNoteKindFilter] = useState<Set<JobNoteKind>>(new Set());
    const [noteTagFilter, setNoteTagFilter] = useState<Set<string>>(new Set());
    const [noteSort, setNoteSort] = useState<'updated' | 'created' | 'title' | 'kind'>('updated');
    const [noteGroupBy, setNoteGroupBy] = useState<'none' | 'kind' | 'tag'>('none');

    // 语音输入（状态机全外显）
    const [sttPhase, setSttPhase] = useState<SttPhase>('idle');
    const [sttHint, setSttHint] = useState('');
    const [sttLevel, setSttLevel] = useState(0);
    const [capture] = useState(() => new CallCapture());
    const inputVersion = useRef(0);
    const cancelCapture = () => {
        capture.discard();
        setSttPhase('idle');
        setSttHint('');
        setSttLevel(0);
    };

    // TTS 播放
    const [playingIdx, setPlayingIdx] = useState<number | null>(null);
    const [ttsBusyIdx, setTtsBusyIdx] = useState<number | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    // 记忆沉淀
    const [memorySyncBusy, setMemorySyncBusy] = useState(false);

    // 工作台设置 / 角色级 API 配置
    const [jhSettings, setJhSettings] = useState<JobHuntSettings>(loadJhSettings);
    const [settingsPage, setSettingsPage] = useState<'practice'|'api'|'privacy'>('practice');
    const [showJhSettings, setShowJhSettings] = useState(false);
    const [showPrivacyInfo, setShowPrivacyInfo] = useState(false); // 隐私说明弹层（顶栏问号）
    const [showApiHub, setShowApiHub] = useState(false);
    const patchJhSettings = useCallback((p: Partial<JobHuntSettings>) => {
        setJhSettings(prev => {
            const next = { ...prev, ...p };
            try { localStorage.setItem(JH_SETTINGS_KEY, JSON.stringify(next)); } catch {}
            return next;
        });
    }, []);
    // latest-ref：sendMessage/bootstrapInterview 定义在 playMessageVoice 之前，
    // 自动朗读经 ref 调用，避开 const TDZ 与陈旧闭包
    const playVoiceRef = useRef<((msg: JobChatMessage, idx: number, opts?: { session?: JobSession; char?: CharacterProfile }) => void) | null>(null);

    const selectedChar = useMemo<CharacterProfile | null>(
        () => characters.find(c => c.id === selectedCharId) || characters[0] || null,
        [characters, selectedCharId],
    );
    const sessionChar = useMemo<CharacterProfile | null>(
        () => activeSession ? (characters.find(c => c.id === activeSession.charId) || null) : null,
        [characters, activeSession],
    );

    const sttCfg = useMemo<SttProviderConfig>(() => {
        // 面试会话且配了面试独立 STT：用它（provider 固定 cloud）；否则跟随全局
        const ov = jhSettings.api.stt;
        if (activeSession?.topic === 'interview' && ov?.apiKey) {
            return { provider: 'cloud', baseUrl: ov.baseUrl, apiKey: ov.apiKey, model: ov.model };
        }
        // 全局云端开关（fork 通用云端链；旧数据存 sttProvider:'cloud'，带 legacy 兜底）
        const globalCloud = apiConfig?.sttCloudMode === 'cloud' || (apiConfig as { sttProvider?: string })?.sttProvider === 'cloud';
        return {
            provider: globalCloud && apiConfig?.sttApiKey ? 'cloud' : 'system',
            baseUrl: apiConfig?.sttBaseUrl,
            apiKey: apiConfig?.sttApiKey,
            model: apiConfig?.sttModel,
        };
    }, [activeSession?.topic, jhSettings.api.stt, apiConfig?.sttCloudMode, (apiConfig as { sttProvider?: string })?.sttProvider, apiConfig?.sttBaseUrl, apiConfig?.sttApiKey, apiConfig?.sttModel]);
    const sttSupported = useMemo(() => isAudioRecordingSupported() && (sttCfg.provider === 'cloud' || !!resolveSttProvider(apiConfig)), [sttCfg, apiConfig]);

    const canDiscard = (changed: boolean, title: string) => !changed || requestConfirm({
        title, message: '未保存的内容会丢失。', confirmText: '放弃修改', cancelText: '继续编辑', variant: 'warning',
    });
    const closePosition = async () => {
        if (posSavingRef.current) return;
        const p = editingPosition;
        const changed = posTitle !== (p?.title ?? '') || posCode !== (p?.code ?? '') || posCompanyLocal !== (p?.companyNameLocal ?? '')
            || posStage !== (p?.stage ?? 'applied') || posNextStep !== (p?.nextStep ?? '') || posJd !== (p?.jd ?? '')
            || posHrName !== (p?.hrName ?? '') || posProjectName !== (p?.projectName ?? '') || posLocation !== (p?.location ?? '')
            || posSalary !== (p?.salary ?? '') || posNotes !== (p?.notes ?? '') || posWaiting !== !!p?.waitingSince
            || deadline !== tsToLocalInput(p?.deadlineAt) || posInterviewAt !== tsToLocalInput(p?.interviewAt)
            || submitted !== !!p?.submittedAt || resumeVersion !== (p?.submittedResumeId ?? '');
        if (!await canDiscard(changed, '放弃岗位修改？')) return;
        setShowNewPosition(false);
        setEditingPosition(null);
    };
    const closeNote = async (keepOpen: boolean) => {
        const changed = noteEditing && (noteEditTitle !== viewingNote?.title || noteEditContent !== viewingNote?.content);
        if (!await canDiscard(changed || (!keepOpen && !!noteTagInput), '放弃笔记修改？')) return;
        setNoteEditing(false);
        if (!keepOpen) {
            setNoteTagInput('');
            setViewingNote(null);
        }
    };
    const closeProfile = async () => {
        const changed = profDirection !== (jobProfile?.direction ?? '') || !!profNewEdge || !!profNewGap;
        if (!await canDiscard(changed, '放弃档案修改？')) return;
        setProfNewEdge('');
        setProfNewGap('');
        setShowProfileEdit(false);
    };
    const unlistedPrompt = !!practiceExtra && !jhSettings.practiceTemplates.some(t => t.text === practiceExtra);
    const closeSetup = async () => {
        if (await canDiscard(!!practiceTplName || unlistedPrompt, '放弃面试要求？')) setShowPracticeSetup(false);
    };
    const closePreview = async () => {
        if (await canDiscard(previewEditText !== resumePreview?.result.text, '放弃简历修改？')) setResumePreview(null);
    };
    const closeManager = async () => {
        if (!changing && await canDiscard(!!name, '放弃计划名称？')) setManage(false);
    };

    useBackGuard([
        [manage, closeManager],
        [showPrivacyInfo, () => setShowPrivacyInfo(false)],
        [showJhSettings, () => setShowJhSettings(false)],
        [showApiHub, () => setShowApiHub(false)],
        [!!resumePreview, closePreview],
        [!!pendingImport, () => setPendingImport(null)],
        [showPasteImport, () => setShowPasteImport(false)],
        [showCharPicker, () => setShowCharPicker(false)],
        [showPracticeSetup, closeSetup],
        [showProfileEdit, closeProfile],
        [showProfileDetail, () => setShowProfileDetail(false)],
        [!!viewingNote, () => closeNote(noteEditing)],
        [showNewPosition, closePosition],
        [showResumePicker, () => setShowResumePicker(false)],
        [showPlusMenu, () => setShowPlusMenu(false)],
        [view === 'chat', () => handleLeaveChat()],
        [homeTab === 'positions' && posSelectMode, () => exitSelectMode()],
    ]);

    const [savingReview, setSavingReview] = useState('');
    const reloadAll = useCallback(async () => {
        try {
            const [s, p, n, r, profile] = await Promise.all([
                DB.getJobSessions(plan.id), DB.getJobPositions(plan.id), DB.getJobNotes(plan.id), DB.getJobResumes(plan.id), DB.getJobProfile(plan.id),
            ]);
            setSessions(s); setPositions(p); setNotes(n); setResumes(r); setJobProfile(profile);
        } catch (e: any) { addToast(e.message, 'error'); }
    }, []);
    useEffect(() => {
        reloadAll();
        window.addEventListener('sully-job-updated', reloadAll);
        return () => window.removeEventListener('sully-job-updated', reloadAll);
    }, [reloadAll]);

    // ── 2.0 一次性迁移：日常求职会话（自由聊/聊岗位）合入对应角色的单聊消息流。
    // 求职能力已并入单聊（jobHuntEnabled + JOB 指令），工作台只留模拟面试。
    // 单聊消息流按主键 id 排序而非 timestamp，所以走 insertMessagesByTimestamp：
    // 按原时间戳定位到历史中的正确位置插入（小数 id），信息流/时间线严丝合缝，
    // 且不会被记忆宫殿水位线当成新消息灌进 AI 上下文。
    // 幂等三道闸：模块级同步锁挡 StrictMode 双跑 effect；逐个角色「插完即删会话」
    // 保证中途失败不重复插（下次只重试剩余会话）；全部完成才写 localStorage 标记。
    useEffect(() => {
        (async () => {
            try {
                if (localStorage.getItem('os_jobhunt_migrated_v2')) return;
                if (jobMigrationRunning) return; // StrictMode 双跑 / 重复挂载护栏
                jobMigrationRunning = true;
                const all = await DB.getJobSessions('main');
                const daily = all.filter(s => s.topic !== 'interview');
                if (daily.length === 0) {
                    localStorage.setItem('os_jobhunt_migrated_v2', '1');
                    jobMigrationRunning = false;
                    return;
                }
                let moved = 0;
                // 按角色分组：同角色的所有旧会话一次性插入（同一事务，区间定位也更准）
                const byChar = new Map<string, { sessions: JobSession[]; msgs: { role: 'user' | 'assistant'; content: string; ts: number }[] }>();
                for (const s of daily) {
                    const g = byChar.get(s.charId) || { sessions: [], msgs: [] };
                    g.sessions.push(s);
                    for (const m of s.messages) {
                        if (!m.content?.trim()) continue;
                        g.msgs.push({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content, ts: m.ts });
                    }
                    byChar.set(s.charId, g);
                }
                for (const [charId, g] of byChar) {
                    // 插入与删会话按角色成对提交：插成功立刻删掉该角色的旧会话，
                    // 后续角色失败只影响未迁移部分，重试不会重复插已成功的
                    if (g.msgs.length > 0) {
                        moved += await DB.insertMessagesByTimestamp(charId, g.msgs.map(m => ({
                            charId,
                            role: m.role,
                            type: 'text' as const,
                            content: m.content,
                            timestamp: m.ts,
                        })) as any);
                    }
                    for (const s of g.sessions) await DB.deleteJobSession(s.id);
                }
                localStorage.setItem('os_jobhunt_migrated_v2', '1');
                if (moved > 0) addToast(`已把 ${daily.length} 场求职对话按原时间线合入单聊记录（${moved} 条）`, 'success');
                reloadAll();
            } catch (e) { console.warn('[JobHunt] 旧会话迁移失败（下次进入继续重试剩余部分）', e); }
            finally { jobMigrationRunning = false; }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => {
        // 卸载兜底：停音频/识别器/打字机
        if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
        visibleSession.current = undefined;
        capture.discard();
        if (typingTimerRef.current) clearInterval(typingTimerRef.current);
    }, []);

    const scrollToBottom = useCallback(() => {
        requestAnimationFrame(() => {
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        });
    }, []);
    useEffect(() => { scrollToBottom(); }, [activeSession?.messages.length, typingText, scrollToBottom]);

    // ─── 会话持久化 ───
    const persistSession = useCallback(async (base: JobSession, change: Parameters<typeof DB.updatePractice>[1]) => {
        const session = await DB.updatePractice(base, change);
        setActiveSession(prev => prev?.id === session.id ? session : prev);
        setSessions(prev => prev.map(s => s.id === session.id ? session : s).sort((a,b) => b.updatedAt - a.updatedAt));
        return session;
    }, []);

    // ─── 指令落库：JOB_UPDATE / JOB_NOTE ───
    const applyCommands = useCallback(async (parsed: ReturnType<typeof parseJobHuntCommands>, session: JobSession) => {
        const { cards, rejected } = await applyJobDirectives(parsed, session.charId, session);
        if (rejected.length) addToast(rejected.join('，'), 'error');
        else if (cards.length) addToast(`已处理 ${cards.length} 项`, 'success');
    }, [addToast]);

    const interviewContext = (char: CharacterProfile, pos?: JobPosition) => {
        const access = plan.roles[char.id];
        const inject = access?.inject ?? jhSettings.inject;
        const sources = jhSettings.interviewInject;
        const rows = [];
        if (pos && !inject.positions) throw new Error('当前角色未获准读取岗位');
        if (pos) rows.push(buildPositionPromptLine(pos, positions, (access?.aiPerms ?? jhSettings.aiPerms).posSalary));
        if (jobProfile && sources.profile && inject.profile) rows.push(jobProfile.direction, ...jobProfile.strengths.map(s => s.text), ...jobProfile.gaps.map(g => g.text));
        if (sources.resumeDigest && inject.resume !== 'none' && jobProfile?.resumeDigest) rows.push(jobProfile.resumeDigest);
        return codifyCompanies(redactPrivacy(rows.join('\n')).text, positions);
    };

    const buildJobSessionPrompt = useCallback(async (char: CharacterProfile, session: JobSession): Promise<string> => {
        char = { ...char, memoryPalaceInjection: '', roomPlatesInjection: '' };
        // 伪 Message：给宫殿召回和世界书关键词扫描用（结构上满足 id/role/content/timestamp）
        const pseudoMsgs: any[] = session.messages.slice(-60).map((m, i) => ({
            id: i + 1, charId: char.id, role: m.role === 'user' ? 'user' : 'assistant',
            content: m.content, type: 'text', timestamp: m.ts,
        }));
        // 记忆宫殿：与单聊同款，发送前现场召回（结果挂 char.memoryPalaceInjection，buildCoreContext 自动读）
        try {
            const { injectMemoryPalace } = await import('../utils/memoryPalace/pipeline');
            await injectMemoryPalace(char, pseudoMsgs, undefined, userProfile?.name);
        } catch (e) { console.warn('[JobHunt] 宫殿召回失败（非致命）', e); }

        const lastMsg = session.messages[session.messages.length - 1];
        let ctx = await ContextBuilder.buildCoreContext(char, userProfile, true, undefined, undefined, {
            lastInteractionTs: lastMsg?.ts,
            userTimezone: userProfile?.timezone,
            worldbookScene: 'apps.jobHunt',
            worldbookMessages: pseudoMsgs,
        });

        // 实时世界（天气/新闻/特殊日期）：与单聊同一份 realtimeConfig，开关跟随全局设置
        const charTz = resolveCharTimeZone(char);
        const rtCfg = realtimeConfig || defaultRealtimeConfig;
        if (rtCfg.weatherEnabled || rtCfg.newsEnabled) {
            try { ctx += `\n${await RealtimeContextManager.buildFullContext(rtCfg, charTz, char.regionConfig)}\n`; }
            catch (e) { console.warn('[JobHunt] 实时上下文注入失败', e); }
        }
        // 日程 + 意识流：只读现成日程，不在求职 App 里触发生成
        if (isScheduleFeatureOn(char)) {
            try {
                const schedule = await getDailyScheduleForChar(char);
                const block = ContextBuilder.buildScheduleInjection(schedule, undefined, nowInTimeZone(charTz));
                if (block) ctx += `\n### 你此刻的生活状态\n${block}`;
            } catch (e) { console.warn('[JobHunt] 日程注入失败', e); }
        }
        const pos = positions.find(p => p.id === session.positionId);
        const material = interviewContext(char, pos);
        ctx += [
            '',
            '### [System: 求职工作台模式]',
            `你正在「上岸计划」App 里帮 ${userProfile.name} 处理求职相关的事：聊岗位、盘进展、模拟面试、改简历。`,
            '- 保持你的人设和说话方式，不要变成客服机器人。',
            '- 回复用 markdown 排版（标题/列表/加粗），长内容放得下，不用刻意压缩。',
            material,
            '',
            '模拟练习不改变真实投递进展，不要调用求职工作台指令。',
        ].join('\u000a');
        if (session.topic === 'interview' && session.interview) {
            const pt = session.practiceTarget;
            const posDesc = pos ? `「${pos.code} 的 ${pos.title}」` : '综合面试（不限定具体岗位）';
            const toneLine = pt?.mode === 'coach' ? '- 你是轻松陪练：语气鼓励、可以适当给提示和引导。' : '- 你是严肃面试官：正式、简洁、有压力感。';
            ctx += [
                '',
                '### [System: 模拟面试模式]',
                `你现在是${posDesc}的面试官，一次只问一道题。`,
                toneLine,
                pt?.extraPrompt ? `- 额外要求：${pt.extraPrompt}` : '',
                `题目清单（共 ${session.interview.questions.length} 题，按序进行）：`,
                ...session.interview.questions.map((q, i) => `${i + 1}. ${q}`),
                `当前进行到第 ${Math.min(session.interview.currentIndex + 1, session.interview.questions.length)} 题。`,
                '- 用户回答后：先给一两句简短的追问或反馈（保持面试官口吻），然后自然过渡到下一题。',
                '- 全部题目问完后告知面试环节结束，等待用户点击「生成评价」。',
                '- 不要一次抛出多道题。',
            ].filter(Boolean).join('\u000a');
        }
        // recency 钢印（单聊同源的简版）：防止聊久了褪成没有名字的职业顾问
        ctx += [
            '',
            '### 关于对方的表达（重要）',
            `当 ${userProfile.name} 说话，先听，别急着分析或把 ta 的感受纠正成你觉得更合理的版本。求职期的焦虑和动摇都是真实的，ta 的反馈不是约束而是信任——让它真的改变你接下来怎么回。但听进去不等于磨平自己：你依然可以不同意、可以用你本来的方式回应。`,
            '',
            '### 最后，回到你自己',
            `你就是 ${char.name}。建议要专业，但每一句话都该像从 ${char.name} 心里自然冒出来的——带着你的语气、你的节奏、你们的过去。不要变成一个没有名字的职业顾问。`,
        ].join('\n');
        return ctx;
    }, [userProfile, positions, realtimeConfig, jobProfile, jhSettings, plan]);

    // ─── LLM 调用（resilientFetch：120s + 瞬断补枪）───
    // API 优先级（§13）：面试会话 = interviewApi(jhSettings.api.chat) > jobHuntApiOverride > dialogueApi > 全局；
    //                    普通岗位会话（不传 interviewApi）= jobHuntApiOverride > dialogueApi > 全局。
    const callLLM = useCallback(async (systemPrompt: string, history: JobChatMessage[], extraUser?: string, char?: CharacterProfile, interviewApi?: JobApiRef | null): Promise<string> => {
        const eff = interviewApi?.baseUrl ? interviewApi
            : char?.jobHuntApiOverride?.baseUrl ? char.jobHuntApiOverride
            : char?.dialogueApi?.baseUrl ? char.dialogueApi
            : apiConfig;
        const messages: { role: string; content: string }[] = [{ role: 'system', content: systemPrompt }];
        for (const m of history.slice(-40)) {
            messages.push({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content });
        }
        if (extraUser) messages.push({ role: 'user', content: extraUser });
        const res = await resilientFetch(`${eff.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eff.apiKey}` },
            body: JSON.stringify({ model: eff.model, messages, temperature: 0.7 }),
        }, { timeoutMs: 120_000, retries: 1 });
        if (!res.ok) throw new Error(`API ${res.status}`);
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content || data?.choices?.[0]?.message?.reasoning_content || '';
        if (!text) throw new Error('模型返回内容为空');
        return text;
    }, [apiConfig]);

    // ─── 打字机（设置里可关：关了就直接上全文）───
    const typeOut = useCallback((full: string, onDone: () => void) => {
        if (typingTimerRef.current) clearInterval(typingTimerRef.current);
        if (!jhSettings.typewriter) { setTypingText(''); onDone(); return; }
        let i = 0;
        const step = Math.max(2, Math.round(full.length / 120)); // 全长约 2.4s 播完
        typingTimerRef.current = setInterval(() => {
            i = Math.min(full.length, i + step);
            setTypingText(full.slice(0, i));
            if (i >= full.length) {
                clearInterval(typingTimerRef.current);
                typingTimerRef.current = null;
                setTypingText('');
                onDone();
            }
        }, 20);
    }, [jhSettings.typewriter]);

    // ─── 发送消息（自由/岗位/面试共用管线）───
    const sendMessage = useCallback(async (rawContent?: string) => {
        const content = (rawContent ?? input).trim();
        if (!content || isSending || !activeSession || !sessionChar) return;
        cancelCapture();
        const sentVersion = inputVersion.current;
        setShowPlusMenu(false);
        setIsSending(true);
        const userMsg: JobChatMessage = { role: 'user', content, ts: Date.now() };
        try {
            let session = await persistSession(activeSession, {message:userMsg, interview:activeSession.interview});
            if (rawContent === undefined) {
                if (practiceDrafts.current.get(session.id) === input) practiceDrafts.current.delete(session.id);
                if (visibleSession.current === session.id && inputVersion.current === sentVersion) {
                    setInput('');
                    if (chatInputRef.current) chatInputRef.current.style.height = '42px';
                }
            }
            const raw = await callLLM(await buildJobSessionPrompt(sessionChar, session), session.messages, undefined, sessionChar, jhSettings.api.chat);
            const parsed = parseJobHuntCommands(raw);
            const charMsg: JobChatMessage = { role: 'char', content: parsed.cleanText || parsed.notes[0]?.content || '本轮未返回正文', ts: Date.now() };
            // 面试模式：角色每回一轮 = 推进一题
            const nextInterview = session.topic === 'interview' && session.interview && !session.interview.finished
                ? {
                    ...session.interview,
                    currentIndex: Math.min(session.interview.currentIndex + 1, session.interview.questions.length),
                    finished: session.interview.currentIndex + 1 >= session.interview.questions.length,
                }
                : session.interview;
            session = await persistSession(session, {message:charMsg, interview:nextInterview});
            if (visibleSession.current !== session.id) return;
            typeOut(charMsg.content, () => {});
            // 自动朗读（按设置：仅面试 / 全部）
            if (jhSettings.autoSpeak === 'all' || (jhSettings.autoSpeak === 'interview' && session.topic === 'interview')) {
                playVoiceRef.current?.(charMsg, session.messages.length - 1, { session, char: sessionChar });
            }

        } catch (e: any) {
            addToast(`回复失败：${e?.message || '网络异常'}`, 'error');
        } finally {
            setIsSending(false);
        }
    }, [input, isSending, activeSession, sessionChar, persistSession, callLLM, buildJobSessionPrompt, typeOut, applyCommands, addToast, jhSettings.autoSpeak]);

    // ─── 发起模拟练习（C4：面试与岗位解耦，综合/岗位 + 两档 + 附加提示词）───
    const startPractice = useCallback(async () => {
        if (!selectedChar) { addToast('先去神经链接里建一个角色吧', 'info'); return; }
        const kind: 'comprehensive' | 'position' = practiceTargetId ? 'position' : 'comprehensive';
        const pos = practiceTargetId ? positions.find(p => p.id === practiceTargetId) : undefined;
        if (pos && !(plan.roles[selectedChar.id]?.inject ?? jhSettings.inject).positions) {
            addToast('当前角色未获准读取岗位，请选择综合面试', 'info');
            return;
        }
        const now = Date.now();
        const extra = practiceExtra.trim();
        // 语音形态：走 CallApp 语音面试（openCallWithChar 携带面试官场景），不建文字会话
        if (practiceForm === 'voice') {
            const posLine = interviewContext(selectedChar, pos);
            const targetDesc = pos ? `「${pos.code} 的 ${pos.title}」` : '综合面试（不限定具体岗位，围绕候选人方向和通用能力）';
            const toneLine = practiceMode === 'coach' ? '风格：轻松陪练，语气鼓励、可适当给提示。' : '风格：严肃面试官，正式、有压力感。';
            const sceneContext = [
                `【模拟面试场景】你现在是${targetDesc}的面试官，正在对候选人 ${userProfile.name} 进行一场电话面试。`,
                toneLine,
                posLine ? `目标岗位信息：${posLine}` : '',
                extra ? `额外要求：${extra}` : '',
                '要求：一次只问一个问题，由浅入深覆盖自我介绍/岗位匹配/项目深挖/软素质；候选人答完再追问或进入下一题；公司一律用代号，不要念真实公司名或任何个人隐私。',
            ].filter(Boolean).join('\u000a');
            setShowPracticeSetup(false);
            openCallWithChar({
                charId: selectedChar.id,
                sceneContext,
                sceneLabel: `模拟面试 ${pos ? `${pos.code} ${pos.title}` : '综合'} ${practiceMode === 'coach' ? '轻松陪练' : '严肃面试官'}`,
                // 面试独立 API 三路（§13）：面试对话模型 = jhSettings.api.chat > jobHuntApiOverride > dialogueApi > 全局
                apiOverride: jhSettings.api.chat?.baseUrl ? jhSettings.api.chat
                    : selectedChar.jobHuntApiOverride?.baseUrl ? selectedChar.jobHuntApiOverride
                    : selectedChar.dialogueApi?.baseUrl ? selectedChar.dialogueApi
                    : undefined,
                sttOverride: jhSettings.api.stt?.baseUrl
                    ? { baseUrl: jhSettings.api.stt.baseUrl, apiKey: jhSettings.api.stt.apiKey, model: jhSettings.api.stt.model }
                    : undefined,
                ttsProviderOverride: jhSettings.api.ttsProvider !== 'follow' ? jhSettings.api.ttsProvider : undefined,
                audioAnalysis: (() => {
                    const m = jhSettings.api.audioMode || (jhSettings.api.audioAnalysis ? (jhSettings.api.audio ? 'dedicated' : 'follow') : 'off');
                    if (m === 'off') return undefined;
                    if (m === 'follow') {
                        // 跟随全局：用面试主对话模型（需支持音频输入）做音频理解，不另配模型
                        const g: { baseUrl?: string; apiKey?: string; model?: string } | null = jhSettings.api.chat?.baseUrl ? jhSettings.api.chat
                            : selectedChar.jobHuntApiOverride?.baseUrl ? selectedChar.jobHuntApiOverride
                            : selectedChar.dialogueApi?.baseUrl ? selectedChar.dialogueApi
                            : (apiConfig?.baseUrl ? { baseUrl: apiConfig.baseUrl, apiKey: apiConfig.apiKey, model: apiConfig.model } : null);
                        return g?.baseUrl
                            ? { enabled: true, api: { baseUrl: g.baseUrl, apiKey: g.apiKey, model: g.model }, transcribeMode: jhSettings.api.transcribeMode, mode: 'follow' as const }
                            : undefined;
                    }
                    return jhSettings.api.audio?.baseUrl
                        ? { enabled: true, api: { baseUrl: jhSettings.api.audio.baseUrl, apiKey: jhSettings.api.audio.apiKey, model: jhSettings.api.audio.model }, transcribeMode: jhSettings.api.transcribeMode, mode: 'dedicated' as const }
                        : undefined;
                })(),
                mutePlayback: jhSettings.api.mutePlayback,
                skin: jhSettings.api.interviewSkin === 'proLight' ? 'proLight' : undefined,
                // 挂断时按这个上下文补一条 interview 练习记录进「练习记录」（有说过话才记）
                practice: {
                    planId: plan.id,
                    target: { kind, positionId: pos?.id, mode: practiceMode, extraPrompt: extra || undefined },
                    title: `模拟面试 ${pos ? `${pos.code} ${pos.title}` : '综合模式'}`,
                },
            });
            return;
        }
        const session: JobSession = {
            planId: plan.id, id: genId('jses'), charId: selectedChar.id, topic: 'interview', positionId: pos?.id,
            practiceTarget: { kind, positionId: pos?.id, mode: practiceMode, extraPrompt: extra || undefined },
            title: `模拟面试 ${pos ? `${pos.code} ${pos.title}` : '综合模式'}`,
            messages: [], memorySyncedCount: 0, createdAt: now, updatedAt: now,
        };
        try { await DB.saveJobSession(session); }
        catch (e: any) { addToast(e.message, 'error'); return; }
        setSessions(prev => [session, ...prev]);
        setShowPracticeSetup(false);
        openPractice(session);
        await bootstrapInterview(session, selectedChar, pos);
    }, [selectedChar, practiceTargetId, practiceForm, practiceMode, practiceExtra, positions, userProfile, plan, jobProfile, jhSettings, openCallWithChar, persistSession, addToast]);

    // ─── 模拟面试：先生成题目清单，再由面试官抛第一题 ───
    const bootstrapInterview = useCallback(async (session: JobSession, char: CharacterProfile, pos?: JobPosition) => {
        setIsSending(true);
        try {
            const pt = session.practiceTarget;
            const targetDesc = pos ? `「${pos.code} 的 ${pos.title}」` : '综合面试（不限定具体岗位，围绕候选人方向和通用能力）';
            const toneLine = pt?.mode === 'coach' ? '风格：轻松陪练，语气鼓励、可适当给提示。' : '风格：严肃面试官，正式、有压力感。';
            const genPrompt = [
                interviewContext(char, pos),
                `你是${targetDesc}的面试官，为候选人 ${userProfile.name} 准备 ${INTERVIEW_QUESTION_COUNT} 道面试题。`,
                toneLine,
                pt?.extraPrompt ? `额外要求：${pt.extraPrompt}` : '',
                '要求：由浅入深，覆盖自我介绍/岗位匹配/项目深挖/软素质；公司只用代号；',
                `严格输出 JSON 字符串数组（长度 ${INTERVIEW_QUESTION_COUNT}），不要输出其它任何内容。`,
            ].filter(Boolean).join('\u000a');
            const raw = await callLLM(genPrompt, [], '请给出题目清单。', char, jhSettings.api.chat);
            let questions: string[] = [];
            try {
                const jsonMatch = raw.match(/\[[\s\S]*\]/);
                questions = jsonMatch ? JSON.parse(jsonMatch[0]) : [];
            } catch { questions = []; }
            questions = (Array.isArray(questions) ? questions : []).filter(q => typeof q === 'string' && q.trim()).slice(0, INTERVIEW_QUESTION_COUNT);
            if (!questions.length) throw new Error('题目生成失败，请重试');
            let s = await persistSession(session, {interview: {questions, currentIndex: 0, finished: false}});
            // 面试官开场 + 第一题
            const raw2 = await callLLM(await buildJobSessionPrompt(char, s), [],
                '（系统：面试开始。请你以面试官身份简短开场，然后提出第 1 题。）', char, jhSettings.api.chat);
            const parsed = parseJobHuntCommands(raw2);
            const charMsg: JobChatMessage = { role: 'char', content: parsed.cleanText || questions[0], ts: Date.now() };
            s = await persistSession(s, {message:charMsg, interview:s.interview});
            if (visibleSession.current !== s.id) return;
            typeOut(charMsg.content, () => {});
            // 自动读题：面试模式下开场+第一题直接念出来
            if (jhSettings.autoSpeak !== 'off') {
                playVoiceRef.current?.(charMsg, 0, { session: s, char });
            }
        } catch (e: any) {
            addToast(`面试启动失败：${e?.message || '网络异常'}`, 'error');
        } finally {
            setIsSending(false);
        }
    }, [userProfile, callLLM, persistSession, buildJobSessionPrompt, typeOut, addToast, jhSettings.autoSpeak, jhSettings.api.chat]);

    // ─── 面试结束 → 结构化评价报告 → 自动归档笔记本 ───
    const generateInterviewEval = useCallback(async () => {
        if (!activeSession || !sessionChar || isSending) return;
        setIsSending(true);
        try {
            const raw = await callLLM(await buildJobSessionPrompt(sessionChar, activeSession), activeSession.messages, [
                '（系统：面试结束。请以面试官身份生成结构化评价报告，markdown 排版，包含：',
                '1. 维度打分（表达/岗位匹配/深度/临场，各 10 分制）；2. 逐题点评；3. 三条最优先的改进建议。',
                '并把报告全文用 [[JOB_NOTE:eval|标题|正文]] 指令归档，标题带上岗位代号。）',
            ].join('\u000a'), sessionChar, jhSettings.api.chat);
            const parsed = parseJobHuntCommands(raw);
            // 兜底：LLM 忘了打指令标记时，把正文直接落成 eval 笔记，评价不能丢
            if (!parsed.notes.length && parsed.cleanText) {
                parsed.notes.push({ kind: 'eval', title: activeSession.title, content: parsed.cleanText });
            }
            const charMsg: JobChatMessage = { role: 'char', content: parsed.cleanText || parsed.notes[0]?.content || '本轮未返回正文', ts: Date.now() };
            const s = await persistSession(activeSession, {
                message:charMsg,
                interview: activeSession.interview ? { ...activeSession.interview, finished: true } : undefined,
            });
            if (visibleSession.current === s.id) typeOut(charMsg.content, () => {});
            const report = parseJobHuntCommands('');
            report.notes = parsed.notes;
            await applyCommands(report, s);
        } catch (e: any) {
            addToast(`评价生成失败：${e?.message || '网络异常'}`, 'error');
        } finally {
            setIsSending(false);
        }
    }, [activeSession, sessionChar, isSending, callLLM, buildJobSessionPrompt, typeOut, persistSession, applyCommands, addToast, jhSettings.api.chat]);

    // ─── TTS：读题/回放（走 ttsCache 全局持久缓存；opts 供自动朗读在 state 未刷新时直接传现场会话）───
    const playMessageVoice = useCallback(async (msg: JobChatMessage, idx: number, opts?: { session?: JobSession; char?: CharacterProfile }) => {
        const char = opts?.char || sessionChar;
        const sess = opts?.session || activeSession;
        if (!char || !sess || visibleSession.current !== sess.id || ttsBusyIdx !== null) return;
        if (playingIdx === idx) {
            audioRef.current?.pause();
            setPlayingIdx(null);
            return;
        }
        if (!characterHasVoice(char, apiConfig)) {
            // 自动朗读路径静默跳过，手动点才提示
            if (!opts) addToast('这个角色还没配音色，去神经链接里配一个', 'info');
            return;
        }
        setTtsBusyIdx(idx);
        try {
            // 面试会话可单独指定 TTS 服务商（密钥沿用全局）；其它会话跟随全局
            const ttsOv = sess?.topic === 'interview' && jhSettings.api.ttsProvider !== 'follow' ? jhSettings.api.ttsProvider : null;
            const effApi = ttsOv ? { ...apiConfig, ttsProvider: ttsOv } : apiConfig;
            const ttsText = msg.content.replace(/[#*`>\-]/g, '').slice(0, 600);
            const key = msg.voiceKey || hashTtsParams({ app: 'jobhunt', charId: char.id, text: ttsText, vp: char.voiceProfile, ...(ttsOv ? { provider: ttsOv } : {}) });
            let blob = await getCachedTts(key);
            if (!blob) {
                const url = await synthesizeSpeech(ttsText, char, effApi, { groupId: apiConfig.minimaxGroupId || undefined });
                blob = await (await fetch(url)).blob();
                await saveCachedTts(key, blob);
            }
            if (!msg.voiceKey) await persistSession(sess, {index:idx,voiceKey:key});
            if (visibleSession.current !== sess.id) return;
            if (audioRef.current) audioRef.current.pause();
            const audio = new Audio(URL.createObjectURL(blob));
            audioRef.current = audio;
            audio.onended = () => setPlayingIdx(null);
            setPlayingIdx(idx);
            await audio.play();
        } catch (e: any) {
            console.error('[JobHunt TTS] failed:', e);
            addToast(`语音合成失败：${e?.message || '未知错误'}`, 'error');
            setPlayingIdx(null);
        } finally {
            setTtsBusyIdx(null);
        }
    }, [sessionChar, apiConfig, playingIdx, ttsBusyIdx, activeSession, persistSession, addToast, jhSettings.api.ttsProvider]);
    useEffect(() => { playVoiceRef.current = playMessageVoice; }, [playMessageVoice]);

    // ─── 语音输入（云端优先 + 状态全外显，吸取通话 STT 教训）───
    const toggleStt = useCallback(async () => {
        if (sttPhase !== 'idle') {
            if (sttPhase === 'starting' || sttPhase === 'recognizing') cancelCapture();
            else if (sttPhase === 'listening') capture.finish();
            return;
        }
        if (!sttSupported) return addToast('请先配置语音识别', 'info');
        const signal = capture.begin();
        const version = inputVersion.current;
        setSttPhase('starting');
        setSttHint('正在准备麦克风…');
        const fill = (text: string) => {
            if (text && !signal.aborted && inputVersion.current === version) setInput((input ? input + ' ' : '') + text);
        };
        const recognizing = () => {
            if (signal.aborted) return;
            setSttPhase('recognizing');
            setSttHint('识别中…');
        };
        let ended = false;
        const callbacks = {
            signal,
            onPartial: fill,
            onFinal: fill,
            onLevel: (level: number) => { if (!signal.aborted) setSttLevel(level); },
            onRecognizing: recognizing,
            onTranscribing: (busy: boolean) => { if (busy) recognizing(); },
            onError: (m: string) => { if (!signal.aborted) addToast(m, 'error'); },
            onEnd: () => {
                if (signal.aborted) return;
                ended = true;
                capture.ended();
                setSttPhase('idle');
                setSttHint('');
                setSttLevel(0);
            },
        };
        try {
            const session = sttCfg.provider === 'cloud' && sttCfg.apiKey
                ? await startCloudStt('zh-CN', callbacks, sttCfg)
                : await startStt('zh-CN', callbacks, apiConfig);
            if (ended) return;
            capture.attach(signal, session);
            if (signal.aborted) return;
            setSttPhase('listening');
            setSttHint('在听，说完点停止');
        } catch (e) {
            if (signal.aborted) return;
            cancelCapture();
            addToast(e instanceof Error ? e.message : '语音识别启动失败', 'error');
        }
    }, [sttPhase, sttSupported, sttCfg, input, addToast, apiConfig, capture]);

    const syncSessionToMemory = useCallback(async (session: JobSession, silent: boolean) => {
        const char = characters.find(c => c.id === session.charId);
        if (!char) return;
        const emb = memoryPalaceConfig?.embedding;
        const llm = memoryPalaceConfig?.lightLLM;
        if (!char.memoryPalaceEnabled || !emb?.baseUrl || !emb?.apiKey || !emb?.model || !llm?.baseUrl || !llm?.apiKey || !llm?.model) {
            if (!silent) addToast('要先给角色开记忆宫殿并配好 Embedding/副 API 才能沉淀', 'info');
            return;
        }
        const synced = session.memorySyncedCount || 0;
        const fresh = session.messages.slice(synced);
        if (fresh.length < 2) {
            if (!silent) addToast('没有新内容需要沉淀', 'info');
            return;
        }
        if (memorySyncBusy) return;
        setMemorySyncBusy(true);
        try {
            const rawLines = fresh.map(m => `${m.role === 'user' ? userProfile.name : char.name}：${m.content}`).join('\u000a');
            // 两道闸：先代号化真实公司名，再本地脱敏个人信息
            const codified = codifyCompanies(rawLines, positions);
            const redacted = redactPrivacy(codified).text;
            const header = `【求职工作台 ${session.title} ${new Date(session.updatedAt).toLocaleDateString('zh-CN')}】`;
            const { importExternalMemoryText } = await import('../utils/memoryPalace/pipeline');
            const result = await importExternalMemoryText(
                `${header}\u000a${redacted}`, char.id, char.name, emb, llm, userProfile?.name || '',
            );
            if (result.error === 'lock') {
                if (!silent) addToast('角色有其它记忆任务在跑，稍后再试', 'info');
                return;
            }
            if (result.error) throw new Error(result.error);
            await persistSession(session, {synced:true});
            if (!silent) addToast(`已沉淀进${char.name}的记忆宫殿（${result.stored} 条）`, 'success');
        } catch (e: any) {
            if (!silent) addToast(`记忆沉淀失败：${e?.message || '未知错误'}`, 'error');
            else console.warn('[JobHunt] 静默记忆沉淀失败', e);
        } finally {
            setMemorySyncBusy(false);
        }
    }, [characters, memoryPalaceConfig, memorySyncBusy, positions, userProfile, persistSession, addToast]);

    // 离开聊天：按设置自动沉淀（开关+阈值都在工作台设置里；前置校验不满足会自动跳过）
    const handleLeaveChat = () => {
        if (activeSession) {
            if (input) practiceDrafts.current.set(activeSession.id, input);
            else practiceDrafts.current.delete(activeSession.id);
        }
        visibleSession.current = undefined;
        if (typingTimerRef.current) clearInterval(typingTimerRef.current);
        setTypingText('');
        setShowPlusMenu(false);
        if (audioRef.current) { audioRef.current.pause(); setPlayingIdx(null); }
        cancelCapture();
        if (jhSettings.autoMemorySync && activeSession
            && activeSession.messages.length - (activeSession.memorySyncedCount || 0) >= jhSettings.syncThreshold) {
            syncSessionToMemory(activeSession, true);
        }
        setActiveSession(null);
        setView('home');
    };

    // ─── 简历导入：PDF / DOCX / TXT / 粘贴 → 打码选项 → 本地脱敏 → 可编辑预览 → 确认 ───
    // 打开打码选项弹窗：重置为默认（基础敏感信息+姓名勾选，姓名档位跟随全局设置）
    const openImportOptions = useCallback((pending: { name: string; format: JobResume['sourceFormat']; rawText: string }) => {
        setImpPii(true);
        setImpName(true);
        setImpNameMode(jhSettings.redactMode.name);
        setImpCustom(true);
        setImpCustomTerms('');
        setImpCustomMode('hide');
        setPendingImport(pending);
    }, [jhSettings.redactMode.name]);

    const handleResumeFile = useCallback(async (file: File) => {
        setImportBusy(true);
        try {
            openImportOptions(await readJobDocument(file));
        } catch (e: any) {
            addToast(`简历导入失败：${e?.message || '未知错误'}`, 'error');
        } finally {
            setImportBusy(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    }, [openImportOptions, addToast]);

    const confirmResumeImport = useCallback(async () => {
        if (!resumePreview) return;
        const resume: JobResume = {
            planId: plan.id, id: genId('jres'), name: resumePreview.name,
            rawText: (previewEditText.trim() || resumePreview.result.text), sourceFormat: resumePreview.format,
            createdAt: Date.now(),
        };
        await DB.saveJobResume(resume);
        setResumePreview(null);
        await reloadAll();
        addToast('简历已导入（存的是脱敏版）', 'success');
    }, [resumePreview, previewEditText, reloadAll, addToast]);

    // 生成脱敏预览：按打码选项跑 redactPrivacy，进入可编辑预览
    const runRedactPreview = useCallback(() => {
        if (!pendingImport) return;
        const terms = impCustom ? impCustomTerms.split(/[\s,，、]+/).map(t => t.trim()).filter(Boolean) : [];
        const result = redactPrivacy(pendingImport.rawText, {
            realNames: impName ? [userProfile.name] : [],
            nameMode: impName ? impNameMode : 'off',
            redactPii: impPii,
            customTerms: terms,
            customTermMode: impCustomMode,
        });
        setResumePreview({ name: pendingImport.name, format: pendingImport.format, result });
        setPreviewEditText(result.text);
        setPreviewMdMode(false);
        setPendingImport(null);
    }, [pendingImport, impCustom, impCustomTerms, impName, impNameMode, impPii, impCustomMode, userProfile]);

    // 粘贴导入：同样过脱敏预览闸
    const handlePasteImport = useCallback(() => {
        const text = pasteText.trim();
        if (!text) { addToast('先粘贴简历文本', 'info'); return; }
        setShowPasteImport(false);
        openImportOptions({ name: `粘贴的简历 ${new Date().toLocaleDateString('zh-CN')}`, format: 'paste', rawText: text });
        setPasteText('');
    }, [pasteText, openImportOptions, addToast]);

    // 对话里引用简历 → 让角色改
    const sendResumeToChat = useCallback((resume: JobResume) => {
        setShowResumePicker(false);
        sendMessage(`这是我的简历（已脱敏），帮我看看怎么改：\u000a\u000a${resume.rawText.slice(0, 6000)}`);
    }, [sendMessage]);

    // ─── 岗位卡增删改 ───
    const savePosition = useCallback(async () => {
        if (posSavingRef.current) return; // 防双击：async 保存期间再点会重复建卡
        const code = posCode.trim();
        const title = posTitle.trim();
        if (!code || !title) { addToast('代号和岗位名都要填', 'info'); return; }
        posSavingRef.current = true;
        try {
            const now = Date.now();
            const submission = {
                deadlineAt: localInputToTs(deadline),
                submittedAt: submitted ? editingPosition?.submittedAt ?? now : undefined,
                submittedResumeId: resumeVersion || undefined,
            };
            if (editingPosition) {
                await DB.saveJobPosition({
                    ...editingPosition, code, title,
                    stage: posStage,
                    // 阶段改了才补一条时间线，没改保留原时间线
                    timeline: posStage !== editingPosition.stage ? [...editingPosition.timeline, { ts: now, stage: posStage }] : editingPosition.timeline,
                    companyNameLocal: posCompanyLocal.trim() || undefined,
                    nextStep: posNextStep.trim() || undefined,
                    jd: posJd.trim() || undefined,
                    hrName: posHrName.trim() || undefined,
                    projectName: posProjectName.trim() || undefined,
                    location: posLocation.trim() || undefined,
                    salary: posSalary.trim() || undefined,
                    notes: posNotes.trim() || undefined,
                    ...submission, interviewAt: localInputToTs(posInterviewAt),
                    // 已在等保留原起点不重置；关掉开关才清空
                    waitingSince: posWaiting ? (editingPosition.waitingSince || now) : undefined,
                    // 手改过代号即锁（已锁的不回退）
                    codeLocked: editingPosition.codeLocked || (posCodeDirty && code !== editingPosition.code) || undefined,
                    updatedAt: now,
                }, {expectedUpdatedAt:editingPosition.updatedAt});
            } else {
                await DB.saveJobPosition({
                    planId: plan.id, id: genId('jpos'), code, title, stage: posStage,
                    nextStep: posNextStep.trim() || undefined,
                    timeline: [{ ts: now, stage: posStage }],
                    companyNameLocal: posCompanyLocal.trim() || undefined,
                    jd: posJd.trim() || undefined,
                    hrName: posHrName.trim() || undefined,
                    projectName: posProjectName.trim() || undefined,
                    location: posLocation.trim() || undefined,
                    salary: posSalary.trim() || undefined,
                    notes: posNotes.trim() || undefined,
                    ...submission, interviewAt: localInputToTs(posInterviewAt),
                    waitingSince: posWaiting ? now : undefined,
                    codeLocked: posCodeDirty || undefined,
                    charId: selectedChar?.id || '', createdAt: now, updatedAt: now,
                });
            }
            setShowNewPosition(false); setEditingPosition(null);
            setPosCode(''); setPosTitle(''); setPosCompanyLocal(''); setPosNextStep('');
            setPosJd(''); setPosHrName(''); setPosProjectName(''); setPosLocation(''); setPosSalary(''); setPosNotes('');
            setDeadline(''); setSubmitted(false); setResumeVersion(''); setPosInterviewAt(''); setPosWaiting(false); setPosCodeDirty(false); setPosStage('applied');
            await reloadAll();
        } catch (e: any) {
            console.error('[JobHunt] 岗位保存失败', e);
            addToast(`岗位保存失败：${e?.message || '未知错误'}`, 'error');
        } finally {
            posSavingRef.current = false;
        }
    }, [posCode, posTitle, posCompanyLocal, posNextStep, posJd, posHrName, posProjectName, posLocation, posSalary, posStage, posNotes, deadline, submitted, resumeVersion, plan.id, posInterviewAt, posWaiting, posCodeDirty, editingPosition, selectedChar, reloadAll, addToast]);

    const advanceStage = useCallback(async (pos: JobPosition, stage: JobStage) => {
        const now = Date.now();
        await DB.saveJobPosition({
            ...pos, stage, timeline: [...pos.timeline, { ts: now, stage }], updatedAt: now,
        });
        await reloadAll();
    }, [reloadAll]);

    const deletePosition = useCallback(async (pos: JobPosition) => {
        if (!await requestConfirm({title:'确认删除',message:`删除岗位卡「${pos.code} ${pos.title}」？关联笔记会保留。`,confirmText:'删除',variant:'danger'})) return;
        try {
            await DB.deleteJobPosition(pos.id, {expectedUpdatedAt:pos.updatedAt});
            setShowNewPosition(false);
            setEditingPosition(null);
            await reloadAll();
        } catch (e: any) {
            console.error('[JobHunt] 岗位删除失败', e);
            addToast(`岗位删除失败：${e?.message || '未知错误'}`, 'error');
        }
    }, [reloadAll, addToast]);

    // ── 多选批量操作（删除二次确认） ──
    const togglePosSelect = useCallback((id: string) => {
        setSelectedPosIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
    }, []);
    const exitSelectMode = useCallback(() => { setPosSelectMode(false); setSelectedPosIds(new Set()); }, []);
    const bulkDeletePositions = useCallback(async () => {
        if (selectedPosIds.size === 0) return;
        if (!await requestConfirm({title:'确认删除',message:`删除选中的 ${selectedPosIds.size} 个岗位卡？关联笔记会保留，此操作不可撤销。`,confirmText:'删除',variant:'danger'})) return;
        for (const id of selectedPosIds) { try { await DB.deleteJobPosition(id); } catch { /* 单个失败跳过 */ } }
        exitSelectMode();
        await reloadAll();
    }, [selectedPosIds, exitSelectMode, reloadAll]);
    const bulkSetStage = useCallback(async (stage: JobStage) => {
        if (selectedPosIds.size === 0) return;
        const now = Date.now();
        const all = await DB.getJobPositions();
        for (const id of selectedPosIds) {
            const p = all.find(x => x.id === id);
            if (!p) continue;
            try { await DB.saveJobPosition({ ...p, stage, timeline: [...p.timeline, { ts: now, stage }], updatedAt: now }); } catch { /* 跳过 */ }
        }
        exitSelectMode();
        await reloadAll();
    }, [selectedPosIds, exitSelectMode, reloadAll]);

    const deleteSession = useCallback(async (session: JobSession) => {
        if (!await requestConfirm({title:'确认删除',message:`删除会话「${session.title}」？`,confirmText:'删除',variant:'danger'})) return;
        await DB.deleteJobSession(session.id);
        practiceDrafts.current.delete(session.id);
        await reloadAll();
    }, [reloadAll]);

    const deleteNote = useCallback(async (note: JobNote) => {
        if (!await requestConfirm({title:'确认删除',message:`删除笔记「${note.title}」？`,confirmText:'删除',variant:'danger'})) return;
        try {
            await DB.deleteJobNote(note.id, note.updatedAt === undefined ? undefined : {expectedUpdatedAt:note.updatedAt});
        } catch (e: any) { addToast(e.message, 'error'); return; }
        setViewingNote(null);
        setNoteEditing(false);
        setNoteTagInput('');
        await reloadAll();
    }, [reloadAll, addToast, requestConfirm]);

    // C5：笔记人工编辑落库（刷新 updatedAt）
    const saveNoteEdit = useCallback(async () => {
        if (!viewingNote) return;
        const title = noteEditTitle.trim();
        const content = noteEditContent.trim();
        if (!title || !content) { addToast('标题和正文都要填', 'info'); return; }
        const next: JobNote = { ...viewingNote, title, content, updatedAt: Date.now() };
        try {
            await DB.saveJobNote(next, viewingNote.updatedAt === undefined ? undefined : {expectedUpdatedAt:viewingNote.updatedAt});
        } catch (e: any) { addToast(e.message, 'error'); return; }
        setViewingNote(next);
        setNoteEditing(false);
        await reloadAll();
        addToast('笔记已保存', 'success');
    }, [viewingNote, noteEditTitle, noteEditContent, addToast, reloadAll]);

    // 导出：单篇 txt / 全部打包 zip。native 弹系统分享面板，web 直接下载（取消分享不算失败）。
    const handleExportNote = useCallback(async (note: JobNote) => {
        try {
            const r = await exportSingleNote(note);
            addToast(r === 'shared' ? '已打开分享' : '笔记已导出', 'success');
        } catch (e: any) {
            addToast('导出失败：' + (e?.message || e), 'error');
        }
    }, [addToast]);
    const handleExportAllNotes = useCallback(async () => {
        if (!notes.length) { addToast('还没有笔记可导出', 'info'); return; }
        try {
            const r = await exportAllNotes(notes);
            addToast(r === 'shared' ? '已打开分享' : `已导出 ${notes.length} 篇笔记`, 'success');
        } catch (e: any) {
            addToast('导出失败：' + (e?.message || e), 'error');
        }
    }, [notes, addToast]);

    // 新建空白笔记（手动）：先落一条占位再直接进编辑态，用户写完保存即可。
    const createBlankNote = useCallback(async () => {
        if (!selectedChar?.id) { addToast('先在右上角选一个角色', 'info'); return; }
        const now = Date.now();
        const note: JobNote = { id: genId('jnote'), kind: 'note', title: '新笔记', content: '', charId: selectedChar.id, createdAt: now, updatedAt: now };
        await DB.saveJobNote(note);
        await reloadAll();
        setViewingNote(note);
        setNoteEditTitle(note.title);
        setNoteEditContent('');
        setNoteEditing(true);
    }, [selectedChar?.id, reloadAll, addToast]);

    // 岗位库导出全部（打包 zip，每个岗位一个 txt）。真实公司名/HR 名属本地展示字段，只进本地导出，不上云。
    const handleExportAllPositions = useCallback(async () => {
        if (!positions.length) { addToast('还没有岗位可导出', 'info'); return; }
        const positionToTxt = (p: JobPosition): string => {
            const lines = [
                `${p.code}${p.title && p.title !== p.code ? ' ' + p.title : ''}`,
                `【阶段】${STAGE_LABEL[p.stage]}`,
                p.companyNameLocal ? `【公司】${p.companyNameLocal}` : '',
                p.projectName ? `【项目/业务】${p.projectName}` : '',
                p.location ? `【地点】${p.location}` : '',
                p.salary ? `【薪资】${p.salary}` : '',
                p.hrName ? `【HR】${p.hrName}` : '',
                p.interviewAt ? `【下一场面试】${new Date(p.interviewAt).toLocaleString('zh-CN')}` : '',
                p.deadlineAt ? '【投递截止】'+new Date(p.deadlineAt).toLocaleString('zh-CN') : '',
                p.submittedAt ? '【已提交】'+new Date(p.submittedAt).toLocaleString('zh-CN') : '',
                p.nextStep ? `【下一步】${p.nextStep}` : '',
                `【更新】${new Date(p.updatedAt).toLocaleString('zh-CN')}`,
                '────────────────────',
                p.jd ? `[JD]\n${p.jd}\n` : '',
                p.notes ? `[岗位笔记]\n${p.notes}` : '',
            ].filter(Boolean);
            return lines.join('\n') + '\n';
        };
        try {
            const entries = positions.map(p => ({ name: `${p.code}${p.title && p.title !== p.code ? ' ' + p.title : ''}`, text: positionToTxt(p) }));
            const r = await exportTextEntries(entries, { zipBaseName: '上岸计划岗位', shareTitle: '上岸计划岗位库' });
            addToast(r === 'shared' ? '已打开分享' : `已导出 ${positions.length} 个岗位`, 'success');
        } catch (e: any) {
            addToast('导出失败：' + (e?.message || e), 'error');
        }
    }, [positions, addToast]);

    // 标签 / 绑定岗位：直接改、立即落库（不必进“编辑”态，方便随手管理；纯人类，AI 不碰）
    const patchViewingNote = useCallback(async (p: Partial<JobNote>) => {
        if (!viewingNote) return;
        const next: JobNote = { ...viewingNote, ...p, updatedAt: Date.now() };
        await DB.saveJobNote(next);
        setViewingNote(next);
        await reloadAll();
    }, [viewingNote, reloadAll]);

    const addNoteTag = useCallback(() => {
        if (!viewingNote) return;
        const t = noteTagInput.trim();
        if (!t) return;
        const cur = viewingNote.tags || [];
        if (!cur.includes(t)) patchViewingNote({ tags: [...cur, t] });
        setNoteTagInput('');
    }, [viewingNote, noteTagInput, patchViewingNote]);

    // 笔记本全部标签（去重排序），供筛选 chips 与详情标签建议
    const allNoteTags = useMemo(() => {
        const s = new Set<string>();
        notes.forEach(n => (n.tags || []).forEach(t => s.add(t)));
        return Array.from(s).sort((a, b) => a.localeCompare(b, 'zh'));
    }, [notes]);

    // 笔记本 tab：筛选(类型+标签+搜索) → 排序 → 分组
    const noteGroups = useMemo<{ key: string; label: string; notes: JobNote[] }[]>(() => {
        const q = noteSearch.trim().toLowerCase();
        const filtered = notes.filter(n => {
            if (noteKindFilter.size && !noteKindFilter.has(n.kind)) return false;
            if (noteTagFilter.size && !(n.tags || []).some(t => noteTagFilter.has(t))) return false;
            if (q) {
                const hay = `${n.title}\n${n.content}\n${(n.tags || []).join(' ')}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
        const cmp: Record<'updated' | 'created' | 'title' | 'kind', (a: JobNote, b: JobNote) => number> = {
            updated: (a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt),
            created: (a, b) => b.createdAt - a.createdAt,
            title: (a, b) => a.title.localeCompare(b.title, 'zh'),
            kind: (a, b) => a.kind.localeCompare(b.kind),
        };
        const list = [...filtered].sort(cmp[noteSort]);
        if (noteGroupBy === 'kind') {
            const order: JobNoteKind[] = ['eval', 'resume_advice', 'analysis', 'note'];
            return order.map(k => ({ key: k, label: NOTE_KIND_LABEL[k], notes: list.filter(n => n.kind === k) })).filter(g => g.notes.length);
        }
        if (noteGroupBy === 'tag') {
            const groups: { key: string; label: string; notes: JobNote[] }[] = [];
            allNoteTags.forEach(t => {
                const ns = list.filter(n => (n.tags || []).includes(t));
                if (ns.length) groups.push({ key: t, label: `#${t}`, notes: ns });
            });
            const untagged = list.filter(n => !(n.tags || []).length);
            if (untagged.length) groups.push({ key: '__none', label: '无标签', notes: untagged });
            return groups;
        }
        return [{ key: '', label: '', notes: list }];
    }, [notes, noteSearch, noteKindFilter, noteTagFilter, noteSort, noteGroupBy, allNoteTags]);

    const deleteResume = useCallback(async (resume: JobResume) => {
        if (!await requestConfirm({title:'确认删除',message:`删除简历「${resume.name}」？`,confirmText:'删除',variant:'danger'})) return;
        await DB.deleteJobResume(resume.id);
        await reloadAll();
    }, [reloadAll]);

    // 把一份简历解析进竞争力档案（端上提取的脱敏文本过 codify 后交 LLM）
    const parseResume = useCallback(async (resume: JobResume) => {
        setParsingResumeId(resume.id);
        try {
            const merged = await parseResumeIntoProfile(resume, apiConfig);
            setJobProfile(merged);
            addToast('已解析进竞争力档案', 'success');
        } catch (e: any) {
            addToast(`解析失败：${e?.message || '未知错误'}`, 'error');
        } finally {
            setParsingResumeId(null);
        }
    }, [apiConfig, addToast]);

    const openEditPosition = useCallback((pos: JobPosition) => {
        setEditingPosition(pos);
        setPosCode(pos.code); setPosTitle(pos.title);
        setPosCompanyLocal(pos.companyNameLocal || ''); setPosNextStep(pos.nextStep || '');
        setPosJd(pos.jd || ''); setPosHrName(pos.hrName || ''); setPosProjectName(pos.projectName || ''); setPosLocation(pos.location || '');
        setPosSalary(pos.salary || '');
        setPosStage(pos.stage);
        setPosNotes(pos.notes || '');
        setDeadline(tsToLocalInput(pos.deadlineAt)); setSubmitted(!!pos.submittedAt); setResumeVersion(pos.submittedResumeId ?? '');
        setPosInterviewAt(tsToLocalInput(pos.interviewAt)); setPosWaiting(!!pos.waitingSince);
        setPosCodeDirty(!!pos.codeLocked);
        setShowNewPosition(true);
    }, []);

    // ─── 渲染：脱敏预览（导入确认前的最后一道闸）───

    const renderImportOptions = () => {
        if (!pendingImport) return null;
        const nameModes: { v: NameRedactMode; label: string }[] = [
            { v: 'fixed', label: '换成「候选人」' },
            { v: 'pinyin', label: '拼音缩写' },
            { v: 'off', label: '不打码' },
        ];
        return (
            <div className="absolute inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-4">
                <div className="w-full max-w-md bg-white rounded-3xl p-5 max-h-[88%] overflow-y-auto">
                    <div className="font-bold text-slate-800 mb-1">导入前 选择要打码的内容</div>
                    <div className="text-xs text-slate-500 mb-4">全程本地处理，原文不出设备。默认项已勾选，按需调整。</div>
                    <Checkbox className="w-full py-2" checked={impPii} onChange={setImpPii} label={<span className="block">
                            <span className="block text-sm font-semibold text-slate-700">基础敏感信息</span>
                            <span className="block text-[11px] text-slate-400">手机号 / 邮箱 / 身份证 / 银行卡 / 详细住址（建议保持勾选）</span>
                        </span>}/>
                    <Checkbox className="w-full py-2" checked={impName} onChange={setImpName} label={<span className="block flex-1">
                            <span className="block text-sm font-semibold text-slate-700">姓名</span>
                            <span className="block text-[11px] text-slate-400">你的真实姓名</span>
                        </span>}/>
                    {impName && (
                        <div className="flex gap-2 pl-7 mb-1">
                            {nameModes.map(m => (
                                <button key={m.v} onClick={() => setImpNameMode(m.v)}
                                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg border transition-all active:scale-95 ${impNameMode === m.v ? 'bg-sky-50 text-sky-600 border-sky-200' : 'bg-white text-slate-500 border-slate-200'}`}>{m.label}</button>
                            ))}
                        </div>
                    )}
                    <div className="mt-3 pt-3 border-t border-slate-100">
                        <Checkbox className="w-full py-1" checked={impCustom} onChange={setImpCustom} label={<span className="block flex-1">
                                <span className="block text-sm font-semibold text-slate-700">公司名 / 学校名 / 项目名等</span>
                                <span className="block text-[11px] text-slate-400">这些没法自动认出来，填上要隐去的词（逗号、顿号或换行分隔），预览里还能手动补改。</span>
                            </span>}/>
                        {impCustom && (
                            <div className="pl-7 mt-1.5">
                                <textarea value={impCustomTerms} onChange={e => setImpCustomTerms(e.target.value)} rows={2}
                                    placeholder="如：字节跳动，清华大学，商家增长项目"
                                    className="w-full bg-slate-100 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                <div className="flex flex-wrap gap-2 mt-2">
                                    {([['hide', '完全隐去'], ['initial', '保留首字（如 字**）'], ['pinyin', '拼音缩写（如 ZJTD）']] as const).map(([v, label]) => (
                                        <button key={v} onClick={() => setImpCustomMode(v)}
                                            className={`px-3 py-1.5 text-[11px] font-bold rounded-lg border transition-all active:scale-95 ${impCustomMode === v ? 'bg-sky-50 text-sky-600 border-sky-200' : 'bg-white text-slate-500 border-slate-200'}`}>{label}</button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                    <div className="mt-3 text-[11px] text-amber-600 bg-amber-50 rounded-xl px-3 py-2 leading-relaxed">
                        打码越多越稳妥，但公司 / 学校 / 项目被隐去后，AI 做竞争力分析时会不了解你背景的含金量，结论可能更笼统。
                    </div>
                    <div className="flex gap-2 mt-4">
                        <button onClick={() => setPendingImport(null)} className="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-600 text-sm font-semibold active:scale-95 transition-transform">取消</button>
                        <button onClick={runRedactPreview} className="flex-1 py-2.5 rounded-xl bg-sky-500 text-white text-sm font-semibold active:scale-95 transition-transform">生成预览</button>
                    </div>
                </div>
            </div>
        );
    };

    const renderRedactPreview = () => {
        if (!resumePreview) return null;
        const { result } = resumePreview;
        return (
            <div className="absolute inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
                <div className="w-full max-w-md bg-white rounded-3xl p-5 max-h-[88%] flex flex-col">
                    <div className="flex items-center justify-between mb-1">
                        <div className="font-bold text-slate-800">脱敏预览 {resumePreview.name}</div>
                        <button onClick={() => setPreviewMdMode(m => !m)}
                            className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 active:scale-95 transition-transform">
                            {previewMdMode ? '切到编辑' : '预览排版'}
                        </button>
                    </div>
                    <div className="text-xs text-slate-500 mb-3">
                        {result.changed
                            ? `本地已打码 ${result.hits.reduce((a, h) => a + h.count, 0)} 处：${result.hits.map(h => `${h.label}×${h.count}`).join('、')}`
                            : '未发现敏感信息（也请自己扫一眼）'}
                        。可直接编辑（用 Markdown 排版更清晰）；确认后仅保存这份脱敏版。
                    </div>
                    {previewMdMode ? (
                        <div className="flex-1 overflow-y-auto bg-slate-50 rounded-xl p-3 border border-slate-200">
                            <MarkdownBlock text={previewEditText || '（空）'} />
                        </div>
                    ) : (
                        <textarea value={previewEditText} onChange={e => setPreviewEditText(e.target.value)}
                            className="flex-1 min-h-[220px] overflow-y-auto bg-slate-50 rounded-xl p-3 text-xs text-slate-700 leading-relaxed border border-slate-200 outline-none focus:ring-2 focus:ring-sky-200 resize-none font-mono" />
                    )}
                    <div className="flex gap-2 mt-4">
                        <button onClick={closePreview} className="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-600 text-sm font-semibold active:scale-95 transition-transform">取消</button>
                        <button onClick={confirmResumeImport} className="flex-1 py-2.5 rounded-xl bg-sky-500 text-white text-sm font-semibold active:scale-95 transition-transform">确认导入</button>
                    </div>
                </div>
            </div>
        );
    };

    // ─── 渲染：工作台设置（阅读体验/自动朗读/记忆沉淀）───

    const renderSettingsModal = () => (
        <div className="absolute inset-0 z-50 bg-black/30 flex items-end" onClick={() => setShowJhSettings(false)}>
            <div className="w-full bg-white rounded-t-3xl p-5 max-h-[80%] overflow-y-auto no-scrollbar" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                <div className="mb-3 flex items-center justify-between">
                    <span className="font-bold text-slate-800">工作台设置</span>
                    <button onClick={() => setShowJhSettings(false)} className="px-3 py-2 text-xs font-bold rounded-xl text-sky-600 hover:bg-sky-50">完成</button>
                </div>
                <div className="mb-4 flex gap-1 rounded-2xl bg-slate-100 p-1">
                    {([['practice','模拟面试'],['api','模型与语音'],['privacy','隐私处理']] as const).map(([key,label]) => <button key={key} aria-pressed={settingsPage===key} onClick={() => setSettingsPage(key)} className={'flex-1 rounded-xl py-2 text-xs font-semibold hover:opacity-80 ' + (settingsPage===key?'bg-white shadow-sm text-sky-700':'text-slate-500')}>{label}</button>)}
                </div>
                <div hidden={settingsPage !== 'practice'} className="space-y-5">
                    <button onClick={() => patchJhSettings({ typewriter: !jhSettings.typewriter })}
                        className="w-full flex items-center justify-between bg-slate-50 rounded-2xl px-4 py-3 active:scale-[0.98] transition-transform">
                        <div className="text-left">
                            <div className="text-xs font-bold text-slate-700">打字机效果</div>
                        </div>
                        <div className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${jhSettings.typewriter ? 'bg-sky-500' : 'bg-slate-300'}`}>
                            <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${jhSettings.typewriter ? 'translate-x-5' : ''}`} />
                        </div>
                    </button>
                    <div>
                        <div className="text-xs font-bold text-slate-500 mb-1">出题素材</div>
                        {selectedChar && <div className="mb-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-800">
                            {selectedChar.name}　{[
                                (plan.roles[selectedChar.id]?.inject ?? jhSettings.inject).positions && '目标岗位',
                                (plan.roles[selectedChar.id]?.inject ?? jhSettings.inject).profile && jhSettings.interviewInject.profile && jobProfile && '竞争力档案',
                                (plan.roles[selectedChar.id]?.inject ?? jhSettings.inject).resume !== 'none' && jhSettings.interviewInject.resumeDigest && jobProfile?.resumeDigest && '简历摘要'
                            ].filter(Boolean).join('、') || '仅练习要求'}
                        </div>}
                        <div className="space-y-1.5">
                            {([
                                ['profile', '竞争力档案', jhSettings.interviewInject.profile] as const,
                                ['resumeDigest', '简历摘要', jhSettings.interviewInject.resumeDigest] as const,
                            ]).map(([key, label, on]) => (
                                <button key={key} onClick={() => patchJhSettings({ interviewInject: { ...jhSettings.interviewInject, [key]: !on } })}
                                    className="w-full flex items-center justify-between bg-slate-50 rounded-xl px-3.5 py-2.5 active:scale-[0.98] transition-transform">
                                    <span className="text-xs font-bold text-slate-600">{label}</span>
                                    <span className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${on ? 'bg-sky-500' : 'bg-slate-300'}`}>
                                        <span className={`block w-4 h-4 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-4' : ''}`} />
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="text-xs font-bold text-slate-500 mb-1">练习提示词模板</div>
                        {jhSettings.practiceTemplates.length === 0 ? (
                            <div className="text-[11px] text-slate-300 px-1">还没有模板</div>
                        ) : (
                            <div className="space-y-1.5">
                                {jhSettings.practiceTemplates.map(t => (
                                    <div key={t.id} className="flex items-center gap-2 bg-slate-50 rounded-xl px-3 py-2">
                                        <div className="flex-1 min-w-0">
                                            <div className="text-xs font-bold text-slate-600 truncate">{t.name}</div>
                                            <div className="text-[10px] text-slate-400 truncate">{t.text}</div>
                                        </div>
                                        <button aria-label={'删除模板' + t.name} onClick={() => void removeTemplate(t.id, t.name)}
                                            className="text-slate-300 hover:text-rose-400 shrink-0 active:scale-90 transition-transform"><Trash size={16} /></button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
                <div hidden={settingsPage !== 'api'} className="space-y-5">
                    <div>
                        <div className="text-xs font-bold text-slate-500 mb-1">面试独立 API</div>
                        <div className="mb-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-800">
                            {jhSettings.api.chat?.baseUrl ? '面试专用' : selectedChar?.jobHuntApiOverride?.baseUrl ? '上岸计划' : selectedChar?.dialogueApi?.baseUrl ? '角色默认' : '全局默认'}
                            <span className="ml-2 break-all">{jhSettings.api.chat?.model || selectedChar?.jobHuntApiOverride?.model || selectedChar?.dialogueApi?.model || apiConfig.model || '未配置'}</span>
                        </div>
                        <div className="space-y-3">
                            <div>
                                <div className="text-[11px] font-bold text-slate-600 mb-1">面试对话模型</div>
                                <ApiConnectionPicker value={jhSettings.api.chat} onChange={v => patchJhSettings({ api: { ...jhSettings.api, chat: v ? { ...v } : null } })}
                                    followLabel="跟随角色 / 全局配置" compact hint={null} />
                            </div>
                            <div>
                                <div className="text-[11px] font-bold text-slate-600 mb-1">云端语音识别</div>
                                <ApiConnectionPicker value={jhSettings.api.stt} onChange={v => patchJhSettings({ api: { ...jhSettings.api, stt: v ? { ...v } : null } })}
                                    followLabel="跟随全局 STT" compact hint={null} />
                            </div>
                            <div>
                                <div className="text-[11px] font-bold text-slate-600 mb-1">语音合成服务</div>
                                <div className="flex flex-wrap gap-1.5">
                                    {([['follow', '跟随全局'], ['minimax', 'MiniMax'], ['fishaudio', '鱼声'], ['elevenlabs', 'ElevenLabs']] as const).map(([v, label]) => (
                                        <button key={v} onClick={() => patchJhSettings({ api: { ...jhSettings.api, ttsProvider: v } })}
                                            className={`px-3 py-1.5 text-[11px] font-bold rounded-lg border transition-all active:scale-95 ${jhSettings.api.ttsProvider === v ? 'bg-sky-50 text-sky-600 border-sky-200 ring-1 ring-sky-100' : 'bg-white text-slate-400 border-slate-200'}`}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                <div className="text-[10px] text-slate-400 mt-1 px-1">只切服务商，密钥沿用全局配置里填的</div>
                            </div>
                            <div>
                                <button onClick={() => patchJhSettings({ api: { ...jhSettings.api, mutePlayback: !jhSettings.api.mutePlayback } })}
                                    className="w-full flex items-center justify-between bg-slate-50 rounded-2xl px-4 py-3 active:scale-[0.98] transition-transform">
                                    <div className="text-left">
                                        <div className="text-xs font-bold text-slate-700">语音面试静音</div>
                                        <div className="text-[10px] text-slate-400 mt-0.5">面试官只出文字，<b>不生成语音</b>（不发合成请求，省 token/流量）；通话里还能用「外放」临时切回来</div>
                                    </div>
                                    <div className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${jhSettings.api.mutePlayback ? 'bg-sky-500' : 'bg-slate-300'}`}>
                                        <div className={`w-5 h-5 bg-white rounded-full shadow transition-transform ${jhSettings.api.mutePlayback ? 'translate-x-5' : ''}`} />
                                    </div>
                                </button>
                            </div>
                            <div>
                                <div className="text-xs font-bold text-slate-700 px-1 mb-1.5">面试界面皮肤</div>
                                <div className="grid grid-cols-2 gap-2">
                                    {([['proLight', '白蓝专业风', '浅底深字、商务内敛，像一场正式面试'], ['default', '深紫默认', '沿用普通通话的深色星空风']] as const).map(([v, label, desc]) => (
                                        <button key={v} onClick={() => patchJhSettings({ api: { ...jhSettings.api, interviewSkin: v } })}
                                            className={`text-left rounded-2xl px-3 py-2.5 border transition active:scale-[0.98] ${jhSettings.api.interviewSkin === v ? 'border-sky-500 bg-sky-50' : 'border-slate-200 bg-slate-50'}`}>
                                            <div className={`text-xs font-bold ${jhSettings.api.interviewSkin === v ? 'text-sky-600' : 'text-slate-700'}`}>{label}</div>
                                            <div className="text-[10px] text-slate-400 mt-0.5 leading-tight">{desc}</div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <div className="text-xs font-bold text-slate-700">说话状态分析（语音面试）</div>
                                <div className="text-[10px] text-slate-400 mt-0.5 mb-2">听你的回答给清晰度/语速/自信度反馈；转写的话会连同说话状态一起发给面试官，挂断后出表达复盘</div>
                                <div className="space-y-1.5">
                                    {([
                                        ['off', '不使用', '关掉音频理解。你说的话只做语音转写后直接发，不分析说话状态'] as const,
                                        ['follow', '跟随全局（主模型自带）', '不另配模型，用上面配的面试主对话模型来听音频（需该模型支持音频输入）；仍会转写文字，音频交给它一起理解'] as const,
                                        ['dedicated', '独立音频模型', '单独配一个多模态模型专门听你的回答'] as const,
                                    ]).map(([v, label, desc]) => {
                                        const on = (jhSettings.api.audioMode || 'off') === v;
                                        return (
                                            <button key={v} onClick={() => patchJhSettings({ api: { ...jhSettings.api, audioMode: v, audioAnalysis: v !== 'off' } })}
                                                className={`w-full text-left px-3 py-2 rounded-xl border transition-all active:scale-[0.99] ${on ? 'bg-sky-50 border-sky-200 ring-1 ring-sky-100' : 'bg-white border-slate-200'}`}>
                                                <div className={`text-xs font-bold ${on ? 'text-sky-600' : 'text-slate-600'}`}>{label}</div>
                                                <div className="text-[10px] text-slate-400 mt-0.5 leading-tight">{desc}</div>
                                            </button>
                                        );
                                    })}
                                </div>
                                {jhSettings.api.audioMode === 'dedicated' && (
                                    <div className="mt-2">
                                        <div className="text-[11px] font-bold text-slate-600 mb-1">音频理解模型</div>
                                        <ApiConnectionPicker value={jhSettings.api.audio} onChange={v => patchJhSettings({ api: { ...jhSettings.api, audio: v ? { ...v } : null } })} compact hint={null} />
                                        <div className="text-[10px] text-slate-400 mt-1 px-1">要选支持音频输入的多模态模型；不选则分析不生效</div>
                                    </div>
                                )}
                                {(jhSettings.api.audioMode === 'dedicated' || jhSettings.api.audioMode === 'follow') && (
                                    <div className="mt-2">
                                        <div className="text-[11px] font-bold text-slate-600 mb-1">转写方式</div>
                                        <div className="space-y-1.5">
                                            {([
                                                ['stt', '双轨（推荐）', 'STT 先出字不等人，音频模型后台慢慢分析状态'] as const,
                                                ['audioModel', '一体', '录音直接交给音频模型，转写+分析一次完成（出字较慢）'] as const,
                                            ]).map(([v, label, desc]) => (
                                                <button key={v} onClick={() => patchJhSettings({ api: { ...jhSettings.api, transcribeMode: v } })}
                                                    className={`w-full text-left px-3 py-2 rounded-xl border transition-all active:scale-[0.99] ${jhSettings.api.transcribeMode === v ? 'bg-sky-50 border-sky-200 ring-1 ring-sky-100' : 'bg-white border-slate-200'}`}>
                                                    <div className={`text-xs font-bold ${jhSettings.api.transcribeMode === v ? 'text-sky-600' : 'text-slate-600'}`}>{label}</div>
                                                    <div className="text-[10px] text-slate-400 mt-0.5">{desc}</div>
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
                <div hidden={settingsPage !== 'privacy'} className="space-y-5">
                    <div>
                        <div className="text-xs font-bold text-slate-500 mb-1">公司代号</div>
                        <div className="space-y-1.5">
                            {([
                                ['initial', '拼音首字母 + 去重', '字节→Z、招商→Z2；辨识度优先，隐私中等（推荐）'],
                                ['pinyin', '完整拼音缩写', '字节跳动→ZJTD；好认，但云端可能反推真名'],
                                ['custom', '我自己定', '不自动生成；你填的代号自动钉住，AI 也不会改'],
                                ['off', '不脱敏', '直接用真名当代号（不建议，真名会进提示词）'],
                            ] as const).map(([v, label, desc]) => (
                                <button key={v} onClick={() => patchJhSettings({ redactMode: { ...jhSettings.redactMode, company: v } })}
                                    className={`w-full text-left px-3 py-2 rounded-xl border transition-all active:scale-[0.99] ${jhSettings.redactMode.company === v ? 'bg-sky-50 border-sky-200 ring-1 ring-sky-100' : 'bg-white border-slate-200'}`}>
                                    <div className={`text-xs font-bold ${jhSettings.redactMode.company === v ? 'text-sky-600' : 'text-slate-600'}`}>{label}</div>
                                    <div className="text-[10px] text-slate-400 mt-0.5">{desc}</div>
                                </button>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="text-xs font-bold text-slate-500 mb-1">简历姓名</div>
                        <div className="flex gap-2">
                            {([['fixed', '固定「候选人」'], ['pinyin', '拼音缩写'], ['off', '真名不替换']] as const).map(([v, label]) => (
                                <button key={v} onClick={() => patchJhSettings({ redactMode: { ...jhSettings.redactMode, name: v } })}
                                    className={`px-3.5 py-2 text-xs font-bold rounded-xl border transition-all active:scale-95 ${jhSettings.redactMode.name === v ? 'bg-sky-50 text-sky-600 border-sky-200 ring-1 ring-sky-100' : 'bg-white text-slate-500 border-slate-200'}`}>
                                    {label}
                                </button>
                            ))}
                        </div>
                        {jhSettings.redactMode.name === 'off' && <div className="text-[10px] text-rose-400 mt-1.5">真名会随简历进入提示词，确定吗？</div>}
                    </div>
                </div>
            </div>
        </div>
    );

    // ─── 渲染：聊天视图（文档流）───────────────────────────

    // 岗位/竞争力档案相关 hooks 必须放在下面聊天视图早 return 之前，否则进入聊天视图时少跑这几个 hook 会触发 React #300。
    const filteredPositions = useMemo(() => {
        const q = posSearch.trim().toLowerCase();
        let list = positions.filter(p => {
            if (posStageFilter.size > 0 && !posStageFilter.has(p.stage)) return false;
            if (!q) return true;
            return [p.code, p.title, p.companyNameLocal, p.projectName, p.location, p.jd, p.notes]
                .some(f => (f || '').toLowerCase().includes(q));
        });
        list = [...list].sort((a, b) => {
            if (posSort === 'stage') return (STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage]) || (b.updatedAt - a.updatedAt);
            if (posSort === 'company') return (a.companyNameLocal || a.code).localeCompare(b.companyNameLocal || b.code, 'zh');
            return b.updatedAt - a.updatedAt; // updated
        });
        return list;
    }, [positions, posSearch, posStageFilter, posSort]);

    // 分组：不分组 / 按阶段 / 按岗位名（带计数）
    const positionGroups = useMemo<{ key: string; label: string; stage: JobStage | null; items: JobPosition[] }[]>(() => {
        if (posGroupBy === 'stage') {
            const order = (Object.keys(STAGE_ORDER) as JobStage[]).sort((a, b) => STAGE_ORDER[a] - STAGE_ORDER[b]);
            return order
                .map(st => ({ key: st, label: STAGE_LABEL[st], stage: st, items: filteredPositions.filter(p => p.stage === st) }))
                .filter(g => g.items.length > 0);
        }
        if (posGroupBy === 'title') {
            const map = new Map<string, JobPosition[]>();
            filteredPositions.forEach(p => { const k = (p.title || '未命名').trim(); if (!map.has(k)) map.set(k, []); map.get(k)!.push(p); });
            return [...map.entries()].map(([k, items]) => ({ key: `t_${k}`, label: k, stage: null, items }));
        }
        return [{ key: 'all', label: '', stage: null, items: filteredPositions }];
    }, [filteredPositions, posGroupBy]);

    // C3 驾驶舱统计：在投/面试中/已上岸 + 阶段漏斗 + 下一步拉平
    const cockpit = useMemo(() => {
        const activeCount = positions.filter(p => ['applied', 'written', 'interview', 'offer_talk'].includes(p.stage)).length;
        const interviewing = positions.filter(p => p.stage === 'interview').length;
        const offers = positions.filter(p => p.stage === 'offer').length;
        const funnel = (['watching', 'applied', 'written', 'interview', 'offer_talk', 'offer'] as JobStage[])
            .map(st => ({ st, label: STAGE_LABEL[st], count: positions.filter(p => p.stage === st).length }));
        const nextSteps = positions.filter(p => p.stage !== 'rejected')
            .map(p => ({ ...p, time: nextInterviewTs(p), days: waitingDays(p) }))
            .filter(p => p.time || (p.deadlineAt && !p.submittedAt) || p.nextStep?.trim() || p.days != null)
            .sort((a, b) => Math.min(a.time ?? Infinity, !a.submittedAt && a.deadlineAt || Infinity) - Math.min(b.time ?? Infinity, !b.submittedAt && b.deadlineAt || Infinity) || (b.days ?? 0) - (a.days ?? 0));
        return { activeCount, interviewing, offers, funnel, nextSteps };
    }, [positions]);

    // C3：竞争力档案落库 + 刷新（用户手改条目 source:'user'）
    const saveProfile = useCallback(async (next: JobProfile) => {
        await DB.saveJobProfile({...next, planId: plan.id});
        setJobProfile(next);
    }, []);

    if (view === 'chat' && activeSession) {
        const interview = activeSession.interview;
        const msgs = activeSession.messages;
        // 打字机进行中：最后一条角色消息用 typingText 替换展示
        let lastCharIdx = -1;
        for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].role === 'char') { lastCharIdx = i; break; } }
        return (
            <div className="h-full w-full bg-[#f6f8fa] flex flex-col font-sans relative">
                {confirmDialog}
            {/* 顶栏 */}
                <div className="bg-white/85 backdrop-blur-md border-b border-slate-200/80 shrink-0 z-20" style={{ paddingTop: 'var(--safe-top)' }}>
                    <div className="flex items-center px-3 py-2.5 gap-2">
                        <button aria-label="返回练习记录" onClick={handleLeaveChat} className="p-2 rounded-full hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-90 transition-transform">
                            <CaretLeft className="w-5 h-5 text-slate-600" />
                        </button>
                        <div className="flex-1 min-w-0">
                            <div className="text-slate-800 font-bold text-sm truncate">{activeSession.title}</div>
                            <div className="text-[11px] text-slate-400 truncate">
                                {sessionChar?.name || '角色已删除'}{activeSession.topic === 'interview' ? ' 面试官模式' : ' 求职工作台'}
                            </div>
                        </div>
                        {/* 记忆沉淀仅面试会话保留：日常对话已进单聊，由现有记忆体系覆盖 */}
                        {activeSession.topic === 'interview' && (
                        <button
                            onClick={() => syncSessionToMemory(activeSession, false)}
                            disabled={memorySyncBusy}
                            className="text-[11px] px-2.5 py-1.5 rounded-full bg-violet-50 text-violet-600 border border-violet-100 active:scale-95 transition-transform disabled:opacity-50"
                        >
                            {memorySyncBusy ? '沉淀中…' : '沉淀记忆'}
                        </button>
                        )}
                    </div>
                    {/* 面试进度条 */}
                    {interview && (
                        <div className="px-4 pb-2.5">
                            <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                                <span>{interview.finished ? '面试环节已结束' : `第 ${Math.min(interview.currentIndex + 1, interview.questions.length)} / ${interview.questions.length} 题`}</span>
                                <button onClick={generateInterviewEval} disabled={isSending} className="text-sky-600 font-semibold disabled:opacity-50">
                                    {interview.finished ? '生成评价报告' : '提前结束并生成评价'}
                                </button>
                            </div>
                            <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                <div className="h-full bg-sky-500 rounded-full transition-all duration-500"
                                    style={{ width: `${Math.round(((interview.finished ? interview.questions.length : interview.currentIndex) / Math.max(1, interview.questions.length)) * 100)}%` }} />
                            </div>
                        </div>
                    )}
                </div>

                {/* 文档流消息区 */}
                <div ref={scrollRef} className="flex-1 overflow-y-auto no-scrollbar px-4 py-4 space-y-4"
                    style={{ fontSize: `${jhSettings.zoom}em` }}>
                    {msgs.length === 0 && !isSending && (
                        <div className="text-center text-slate-400 text-sm mt-16 px-8 leading-relaxed">
                            {activeSession.topic === 'interview'
                                ? '面试准备中…'
                                : `跟${sessionChar?.name || '角色'}聊聊你的求职情况吧。已建档的岗位有进展、或聊出值得记的结论时，${sessionChar?.name || 'ta'}会自己记到工作台里。`}
                        </div>
                    )}
                    {msgs.map((msg, idx) => {
                        const isTypingThis = idx === lastCharIdx && !!typingText;
                        if (msg.role === 'user') {
                            return (
                                <div key={idx} className="pl-3 border-l-[3px] border-slate-300/70">
                                    <div className="text-[13px] text-slate-500 whitespace-pre-wrap leading-relaxed">{msg.content}</div>
                                </div>
                            );
                        }
                        return (
                            <div key={idx} className="bg-white rounded-2xl border border-slate-200/70 shadow-sm p-4">
                                <div className="flex items-center gap-2 mb-2">
                                    {sessionChar?.avatar
                                        ? <img src={sessionChar.avatar} className="w-6 h-6 rounded-full object-cover border border-slate-200" alt="" />
                                        : <div className="w-6 h-6 rounded-full bg-sky-100 flex items-center justify-center text-[10px] text-sky-600 font-bold">{(sessionChar?.name || '?').slice(0, 1)}</div>}
                                    <span className="text-xs font-semibold text-slate-500">{sessionChar?.name || '角色'}</span>
                                    <span className="text-[10px] text-slate-300 ml-auto">{new Date(msg.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                                    {sessionChar && characterHasVoice(sessionChar, apiConfig) && (
                                        <button onClick={() => playMessageVoice(msg, idx)} className="p-1 rounded-full hover:bg-slate-100 active:scale-90 transition-transform">
                                            {ttsBusyIdx === idx
                                                ? <CircleNotch className="w-4 h-4 text-sky-500 animate-spin" />
                                                : playingIdx === idx
                                                    ? <StopCircle className="w-4 h-4 text-sky-600" weight="fill" />
                                                    : <SpeakerHigh className="w-4 h-4 text-slate-400" />}
                                        </button>
                                    )}
                                </div>
                                <MarkdownBlock text={isTypingThis ? typingText : msg.content} />
                            </div>
                        );
                    })}
                    {isSending && !typingText && (
                        <div className="flex items-center gap-2 text-slate-400 text-sm px-1">
                            <CircleNotch className="w-4 h-4 animate-spin" />
                            {sessionChar?.name || '角色'}正在思考…
                        </div>
                    )}
                    <div className="h-2" />
                </div>

                {/* 语音输入状态条（状态机全外显：启动/在听波形/识别中/失败原因逐态有字） */}
                {sttPhase !== 'idle' && (
                    <div className="mx-4 mb-2 px-3 py-2 rounded-xl bg-sky-50 border border-sky-100 flex items-center gap-2 text-xs text-sky-700">
                        {sttPhase === 'listening' ? (
                            <div className="flex items-end gap-0.5 h-4">
                                {[0.4, 0.8, 0.6, 1, 0.5].map((f, i) => (
                                    <div key={i} className="w-1 bg-sky-500 rounded-full transition-all duration-100"
                                        style={{ height: `${Math.max(3, Math.min(16, 4 + sttLevel * 14 * f))}px` }} />
                                ))}
                            </div>
                        ) : <CircleNotch className="w-3.5 h-3.5 animate-spin" />}
                        <span className="flex-1">{sttHint || (sttPhase === 'starting' ? '正在启动识别器…' : sttPhase === 'recognizing' ? '识别中…' : '在听…')}</span>
                        <button onClick={toggleStt} className="rounded-lg px-2 py-1 font-semibold text-sky-600 hover:bg-sky-100 focus-visible:ring-2 focus-visible:ring-sky-400">{sttPhase === 'listening' ? '停止' : '取消'}</button>
                    </div>
                )}

                {/* 输入区 */}
                <div className="bg-white/95 backdrop-blur-xl border-t border-slate-200/80 px-3 py-2.5" style={{ paddingBottom: 'max(0.625rem, var(--safe-bottom))' }}>
                    {showPlusMenu && (
                        <div className="flex gap-2 pb-2.5 flex-wrap">
                            <button onClick={() => { setShowPlusMenu(false); setShowResumePicker(true); }}
                                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 active:scale-95 transition-transform">
                                <FileText className="w-4 h-4" /> 引用简历
                            </button>
                            <button onClick={() => { setShowPlusMenu(false); fileInputRef.current?.click(); }}
                                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 active:scale-95 transition-transform">
                                <UploadSimple className="w-4 h-4" /> 导入新简历
                            </button>
                            <button onClick={() => { setShowPlusMenu(false); setShowApiHub(true); }}
                                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 active:scale-95 transition-transform">
                                <Plugs className="w-4 h-4" /> API 配置
                            </button>
                            <button onClick={() => { setShowPlusMenu(false); setShowJhSettings(true); }}
                                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-600 active:scale-95 transition-transform">
                                <GearSix className="w-4 h-4" /> 设置
                            </button>
                        </div>
                    )}
                    <div className="flex items-end gap-2">
                        <button aria-expanded={showPlusMenu} aria-label="更多操作" onClick={() => setShowPlusMenu(v => !v)} className="p-2.5 rounded-full bg-slate-100 text-slate-500 active:scale-90 transition-transform shrink-0">
                            <Plus className={`w-5 h-5 transition-transform ${showPlusMenu ? 'rotate-45' : ''}`} />
                        </button>
                        <textarea
                            ref={chatInputRef}
                            value={input}
                            onChange={e => { inputVersion.current++; setInput(e.target.value); }}
                            placeholder={activeSession.topic === 'interview' ? '回答面试官的问题…' : '说说你的求职情况…'}
                            rows={1}
                            className="flex-1 resize-none bg-slate-100 rounded-2xl px-4 py-2.5 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-sky-200 max-h-28"
                            style={{ minHeight: '42px' }}
                            onInput={e => { const t = e.currentTarget; t.style.height = 'auto'; t.style.height = `${Math.min(112, t.scrollHeight)}px`; }}
                        />
                        {sttSupported && (
                            <button aria-label={sttPhase === 'idle' ? '开始语音输入' : sttPhase === 'listening' ? '停止录音' : '取消语音识别'} onClick={toggleStt} className={`p-2.5 rounded-full hover:opacity-80 focus-visible:ring-2 focus-visible:ring-sky-400 shrink-0 active:scale-90 transition-transform ${sttPhase !== 'idle' ? 'bg-sky-500 text-white' : 'bg-slate-100 text-slate-500'}`}>
                                <Microphone className="w-5 h-5" />
                            </button>
                        )}
                        <button aria-label="发送回答" onClick={() => sendMessage()} disabled={!input.trim() || isSending}
                            className="p-2.5 rounded-full bg-sky-500 text-white enabled:hover:bg-sky-600 focus-visible:ring-2 focus-visible:ring-sky-400 shrink-0 active:scale-90 transition-transform disabled:opacity-40">
                            <PaperPlaneTilt className="w-5 h-5" weight="fill" />
                        </button>
                    </div>
                </div>

                {/* 简历选择弹窗 */}
                {showResumePicker && (
                    <div className="absolute inset-0 z-40 bg-black/30 flex items-end" onClick={() => setShowResumePicker(false)}>
                        <div className="w-full bg-white rounded-t-3xl p-5 max-h-[60%] overflow-y-auto" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                            <div className="font-bold text-slate-800 mb-3">选一份简历发给{sessionChar?.name || '角色'}</div>
                            {resumes.length === 0 && <div className="text-sm text-slate-400 py-6 text-center">还没导入过简历，先点「导入新简历」</div>}
                            <div className="space-y-2">
                                {resumes.map(r => (
                                    <button key={r.id} onClick={() => sendResumeToChat(r)}
                                        className="w-full text-left px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 active:scale-[0.98] transition-transform">
                                        <div className="text-sm font-semibold text-slate-700">{r.name}</div>
                                        <div className="text-[11px] text-slate-400 mt-0.5">{r.sourceFormat.toUpperCase()} {new Date(r.createdAt).toLocaleDateString('zh-CN')} 已脱敏</div>
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {/* 隐藏文件输入（聊天里也能导）+ 脱敏预览 */}
                <input ref={fileInputRef} type="file" accept=".pdf,.docx,.txt,.md" className="hidden"
                    onChange={e => { const f = e.target.files?.[0]; if (f) handleResumeFile(f); }} />
                {pendingImport && renderImportOptions()}
                {resumePreview && renderRedactPreview()}
                {sessionChar && (
                    <CharApiHubModal isOpen={showApiHub} onClose={() => setShowApiHub(false)} char={sessionChar}
                        apiConfig={apiConfig}
                        onSave={(patch) => { updateCharacter(sessionChar.id, patch); addToast('API 配置已保存', 'success'); }} />
                )}
                {showJhSettings && renderSettingsModal()}
            </div>
        );
    }

    // ─── 渲染：主页（工作台/岗位/笔记本 三 tab，备忘录质感）───

    const sessionCharName = (s: JobSession) => characters.find(c => c.id === s.charId)?.name || '角色已删除';

    // filteredPositions / positionGroups / cockpit / saveProfile 已上移至聊天视图早 return 之前（修复 React #300）。

    return (
        <div className="h-full w-full bg-[#f6f8fa] flex flex-col font-sans relative">
            {confirmDialog}
            {/* 顶栏 */}
            <div className="bg-white/85 backdrop-blur-md border-b border-slate-200/80 shrink-0 z-20" style={{ paddingTop: 'var(--safe-top)' }}>
                <div className="flex items-center px-3 py-2.5">
                    <button aria-label="返回桌面" onClick={closeApp} className="p-2 rounded-full hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-90 transition-transform">
                        <CaretLeft className="w-5 h-5 text-slate-600" />
                    </button>
                    <div className="flex items-center gap-1.5 ml-1">
                        <ReadCvLogo className="w-5 h-5 text-sky-500" weight="fill" />
                        <button className="max-w-[38vw] truncate rounded-lg px-1 text-left text-sm font-bold text-slate-800 hover:bg-sky-50 disabled:opacity-50" disabled={isSending || !!parsingResumeId} onClick={() => { setName(''); setManage(true); }} aria-label="管理求职计划">{plan.title} ⌄</button>
                        {manage && <Modal isOpen onClose={closeManager} title="求职计划">
                            <div className="space-y-3 text-sm text-slate-700">
                                <div className="font-semibold">当前　{plan.title}</div>
                                <input className="w-full rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 outline-none focus:border-sky-400" maxLength={40} placeholder="计划名称" aria-label="计划名称" value={name} onChange={e => setName(e.target.value)} />
                                {!!resumes.length && <select aria-label="复制简历到新计划" value={carryResume} disabled={changing} onChange={e=>setCarryResume(e.target.value)} className="w-full rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-slate-700 outline-none focus:ring-2 focus:ring-sky-300 hover:bg-slate-100 disabled:opacity-50 [color-scheme:light]">
                                    <option value="">新计划不带简历</option>
                                    {resumes.map(r=><option key={r.id} value={r.id}>复制　{r.name}　{fmtJobTime(r.createdAt)}</option>)}
                                </select>}
                                <div className="flex gap-2">
                                    <button disabled={changing || !name.trim()} className="rounded-xl bg-slate-100 px-3 py-2 hover:bg-slate-200 disabled:opacity-40" onClick={() => changePlan({rename: name})}>重命名</button>
                                    <button disabled={changing || !name.trim()} className="flex-1 rounded-xl bg-sky-500 py-2 font-semibold text-white hover:bg-sky-600 disabled:opacity-40" onClick={() => changePlan({create: name, resume:carryResume || undefined})}>归档当前并新建</button>
                                </div>
                                {plans.entries.length > 1 && <div className="text-xs font-bold text-slate-500">已归档</div>}
                                {plans.entries.filter(p => p.id !== plan.id).map(p => <button key={p.id} disabled={changing} className="flex w-full items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 hover:bg-sky-50 disabled:opacity-50" onClick={() => changePlan({activate: p.id})}>
                                    <span className="truncate">{p.title}</span><span className="shrink-0 text-xs text-sky-600">切换到这轮</span>
                                </button>)}
                            </div>
                        </Modal>}
                    </div>
                    <div className="relative ml-auto shrink-0">
                        <button onClick={() => setShowCharPicker(v => !v)}
                            className="block rounded-full border-2 border-sky-400 overflow-hidden active:scale-90 transition-transform" aria-label="切换角色">
                            {selectedChar?.avatar
                                ? <img src={selectedChar.avatar} className="w-8 h-8 rounded-full object-cover block" alt={selectedChar?.name || ''} />
                                : <div className="w-8 h-8 rounded-full bg-sky-100 flex items-center justify-center text-xs text-sky-600 font-bold">{(selectedChar?.name || '?').slice(0, 1)}</div>}
                        </button>
                        {showCharPicker && (
                            <>
                                <div className="fixed inset-0 z-30" onClick={() => setShowCharPicker(false)} />
                                <div className="absolute right-0 mt-1.5 z-40 w-44 max-h-72 overflow-y-auto bg-white rounded-2xl shadow-xl border border-slate-200 p-1.5">
                                    {characters.map(c => (
                                        <button key={c.id} onClick={() => { setSelectedCharId(c.id); setShowCharPicker(false); }}
                                            className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-xl text-left active:scale-[0.98] transition-transform ${selectedCharId === c.id ? 'bg-sky-50' : 'hover:bg-slate-50'}`}>
                                            {c.avatar
                                                ? <img src={c.avatar} className="w-7 h-7 rounded-full object-cover shrink-0" alt={c.name} />
                                                : <div className="w-7 h-7 rounded-full bg-sky-100 flex items-center justify-center text-[11px] text-sky-600 font-bold shrink-0">{c.name.slice(0, 1)}</div>}
                                            <span className={`text-sm truncate ${selectedCharId === c.id ? 'text-sky-600 font-semibold' : 'text-slate-600'}`}>{c.name}</span>
                                            {selectedCharId === c.id && <span className="ml-auto text-sky-500 text-xs">✓</span>}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                    <button aria-label="工作台设置" onClick={() => setShowJhSettings(true)} className="p-2 ml-1 rounded-full hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-90 transition-transform">
                        <GearSix className="w-[18px] h-[18px] text-slate-400" />
                    </button>
                    <button onClick={() => setShowPrivacyInfo(true)} className="p-2 rounded-full hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-90 transition-transform" aria-label="隐私说明">
                        <Question className="w-[18px] h-[18px] text-slate-400" />
                    </button>
                </div>
                {/* Tab 栏 */}
                <div className="flex px-4 gap-5">
                    {([['sessions', '工作台', ChatsCircle], ['positions', '岗位', Briefcase], ['notebook', '笔记本', Notebook]] as const).map(([key, label, Icon]) => (
                        <button key={key} onClick={() => setHomeTab(key)}
                            className={`flex items-center gap-1 pb-2 text-sm font-semibold border-b-2 transition-colors ${homeTab === key ? 'text-sky-600 border-sky-500' : 'text-slate-400 border-transparent'}`}>
                            <Icon className="w-4 h-4" /> {label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="flex-1 overflow-y-auto no-scrollbar px-4 py-4 pb-28">
                {/* Tab 1：工作台 = 模拟面试记录（日常求职对话已并入单聊） */}
                {homeTab === 'sessions' && (
                    <div className="space-y-3">
                            <JobInbox plan={plan.id} positions={positions} />
                        {/* Hero 海岸区：总览 + 阶段漏斗 */}
                        <div className="rounded-3xl p-4 bg-gradient-to-br from-sky-600 via-sky-400 to-amber-50 shadow-sm">
                            <div className="text-white/90 text-xs font-semibold tracking-wide">上岸进度</div>
                            <div className="flex items-end gap-5 mt-1.5">
                                <div><div className="text-3xl font-black text-white leading-none">{cockpit.activeCount}</div><div className="text-[11px] text-white/80 mt-1">在投</div></div>
                                <div><div className="text-3xl font-black text-white leading-none">{cockpit.interviewing}</div><div className="text-[11px] text-white/80 mt-1">面试中</div></div>
                                <div><div className="text-3xl font-black text-white leading-none">{cockpit.offers}</div><div className="text-[11px] text-white/80 mt-1">已上岸</div></div>
                            </div>
                            <div className="mt-3 flex items-stretch gap-1 rounded-xl bg-white/25 backdrop-blur-sm p-1">
                                {cockpit.funnel.map(f => (
                                    <div key={f.st} className="flex-1 text-center py-0.5">
                                        <div className="text-[13px] font-bold text-white leading-none">{f.count}</div>
                                        <div className="text-[9px] text-white/85 mt-0.5 truncate">{f.label}</div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* 竞争力档案卡 — 扁平缩略，点开看全量「灯塔与潮汐」 */}
                        <div className="rounded-2xl border border-slate-200/70 shadow-sm px-4 py-3 bg-white">
                            <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-slate-800">竞争力档案</span>
                                <button onClick={() => { setProfDirection(jobProfile?.direction || ''); setShowProfileEdit(true); }} className="ml-auto text-xs text-sky-500 font-semibold flex items-center gap-1 active:scale-95 transition-transform"><PencilSimple className="w-3.5 h-3.5" />编辑</button>
                            </div>
                            {(() => {
                                const st = computeProfileStats(jobProfile);
                                if (!st.hasAny) return (
                                    <div className="text-xs text-slate-400 mt-1.5 leading-relaxed">还没建立档案。到「笔记本」导入简历点「解析进档案」，或在单聊里让角色帮你沉淀；也可以点右上「编辑」手动填。</div>
                                );
                                const dir = (jobProfile?.direction || '').trim();
                                const topEdge = jobProfile?.strengths[0]?.text || '';
                                return (
                                    <button onClick={() => setShowProfileDetail(true)} className="w-full text-left mt-1.5 active:opacity-70 transition-opacity">
                                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                                            <span className="truncate">{st.line}</span>
                                            <span className="ml-auto shrink-0 text-sky-400">›</span>
                                        </div>
                                        {(dir || topEdge) && (
                                            <div className="text-xs text-slate-600 mt-1 truncate">{dir ? `方向：${dir}` : `竞争点：${topEdge}`}</div>
                                        )}
                                    </button>
                                );
                            })()}
                        </div>

                        {/* 下一步清单 */}
                        {cockpit.nextSteps.length > 0 && (
                            <div className="bg-white rounded-2xl border border-slate-200/70 shadow-sm p-4">
                                <div className="text-sm font-bold text-slate-800 mb-2">下一步</div>
                                <div className="space-y-2">
                                    {cockpit.nextSteps.map(ns => (
                                        <button key={ns.id} onClick={() => openEditPosition(ns)} className="w-full flex items-start gap-2 text-left active:scale-[0.99] transition-transform">
                                            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 rounded px-1.5 py-0.5 shrink-0 mt-0.5">{ns.code}</span>
                                            <span className="text-xs text-slate-600 flex-1">{ns.title}
                                                {!ns.submittedAt && ns.deadlineAt && <span className="block font-semibold text-amber-700">投递截止　{fmtJobTime(ns.deadlineAt)}</span>}
                                                {ns.time && <span className="block font-semibold text-sky-600">面试　{fmtJobTime(ns.time)}</span>}
                                                {ns.nextStep ? <span className="block text-sky-600">下一步　{ns.nextStep}</span> : ns.days != null && <span className="block">已等反馈 {ns.days} 天</span>}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* 模拟练习入口卡 */}
                        <button onClick={() => { setPracticeTargetId(''); setPracticeForm('voice'); setPracticeMode('strict'); setPracticeExtra(''); setPracticeTplName(''); setShowPracticeSetup(true); }}
                            className="w-full text-left px-4 py-3.5 rounded-2xl bg-gradient-to-r from-violet-500 to-sky-500 text-white shadow-sm active:scale-[0.98] transition-transform">
                            <div className="text-sm font-bold flex items-center gap-1.5"><Microphone className="w-4 h-4" />开始模拟练习</div>
                            <div className="text-[11px] text-white/80 mt-0.5">选角色和目标岗位，严肃面试官 / 轻松陪练两档</div>
                        </button>

                        {/* 练习记录列表 */}
                        <div>
                            <div className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">练习记录</div>
                            {sessions.filter(s => s.topic === 'interview').length === 0 && (
                                <div className="text-center text-slate-400 text-sm py-6 px-8 leading-relaxed">还没有练习记录。点上面「开始模拟练习」发起一场。</div>
                            )}
                            <div className="space-y-2.5">
                                {sessions.filter(s => s.topic === 'interview').map(s => (
                                    <div key={s.id} onClick={() => { openPractice(s); }}
                                        className="bg-white rounded-2xl border border-slate-200/70 shadow-sm p-4 active:scale-[0.99] transition-transform cursor-pointer">
                                        <div className="flex items-center gap-2">
                                            <span className="text-[10px] px-1.5 py-0.5 rounded-md font-semibold bg-sky-100 text-sky-700">模拟面试</span>
                                            <span className="text-sm font-semibold text-slate-800 truncate flex-1">{s.title}</span>
                                            {s.pendingReview && <button disabled={!!savingReview} onClick={async e=>{
                                                e.stopPropagation();
                                                setSavingReview(s.id);
                                                try {
                                                    await DB.commitJobReview(s.id);
                                                    await reloadAll();
                                                    addToast('已补存表达复盘','success');
                                                } catch (error) { addToast((error as Error).message,'error'); }
                                                finally { setSavingReview(''); }
                                            }} className="rounded-xl bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50">{savingReview===s.id?'保存中…':'补存复盘'}</button>}
                                            <button aria-label={'删除练习' + s.title} onClick={e => { e.stopPropagation(); deleteSession(s); }} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-500 focus-visible:ring-2 focus-visible:ring-rose-400">
                                                <Trash className="w-4 h-4" />
                                            </button>
                                        </div>
                                        <div className="text-xs text-slate-400 mt-1.5 truncate">
                                            {s.messages.length ? s.messages[s.messages.length - 1].content.slice(0, 60) : '还没开始聊'}
                                        </div>
                                        <div className="text-[10px] text-slate-300 mt-1">{sessionCharName(s)} {new Date(s.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} {s.messages.length} 条</div>
                                    </div>
                                ))}
                            </div>
                        </div>

                    </div>
                )}

                {/* Tab 2：岗位看板 */}
                {homeTab === 'positions' && (
                    <div className="space-y-3">
                        {/* 头部：新建岗位（原右下角 FAB 补位到这里） */}
                        <div className="flex items-center">
                            <span className="text-sm font-bold text-slate-700">岗位库</span>
                            <div className="ml-auto flex items-center gap-2">
                                {positions.length > 0 && (
                                    <button onClick={handleExportAllPositions}
                                        className="text-[11px] text-sky-600 font-semibold px-2 py-1 rounded-lg bg-sky-50 active:scale-95 transition-transform">导出全部 (zip)</button>
                                )}
                                <button onClick={() => { setEditingPosition(null); setPosStage('applied'); setPosCode(''); setPosTitle(''); setPosCompanyLocal(''); setPosNextStep(''); setPosJd(''); setPosHrName(''); setPosProjectName(''); setPosLocation(''); setPosSalary(''); setPosNotes(''); setDeadline(''); setSubmitted(false); setResumeVersion(''); setPosInterviewAt(''); setPosWaiting(false); setPosCodeDirty(false); setShowNewPosition(true); }}
                                    className="flex items-center gap-1 text-xs font-semibold text-white bg-sky-500 rounded-xl px-3 py-1.5 active:scale-95 transition-transform">
                                    <Plus className="w-4 h-4" weight="bold" />新建岗位
                                </button>
                            </div>
                        </div>
                        {/* 浏览工具条：搜索 + 阶段多选 chips + 排序 + 分组开关（纯前端） */}
                        {positions.length > 0 && (
                            <div className="space-y-2">
                                <input value={posSearch} onChange={e => setPosSearch(e.target.value)}
                                    placeholder="搜索代号 / 岗位 / 公司 / 项目 / JD / 笔记"
                                    className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                <div className="flex flex-wrap gap-1.5">
                                    {(Object.keys(STAGE_ORDER) as JobStage[]).map(st => {
                                        const on = posStageFilter.has(st);
                                        return (
                                            <button key={st} onClick={() => setPosStageFilter(prev => { const n = new Set(prev); n.has(st) ? n.delete(st) : n.add(st); return n; })}
                                                className={`text-[11px] px-2 py-0.5 rounded-full font-semibold border transition-all active:scale-95 ${on ? STAGE_STYLE[st] + ' border-transparent ring-1 ring-sky-200' : 'bg-white text-slate-400 border-slate-200'}`}>
                                                {STAGE_LABEL[st]}
                                            </button>
                                        );
                                    })}
                                    {posStageFilter.size > 0 && (
                                        <button onClick={() => setPosStageFilter(new Set())} className="text-[11px] px-2 py-0.5 text-slate-400 underline">清除</button>
                                    )}
                                </div>
                                <div className="flex items-center gap-2">
                                    <select value={posSort} onChange={e => setPosSort(e.target.value as typeof posSort)}
                                        className="text-xs bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-slate-500 outline-none">
                                        <option value="updated">最近更新</option>
                                        <option value="stage">阶段进度</option>
                                        <option value="company">公司名</option>
                                    </select>
                                    <select value={posGroupBy} onChange={e => setPosGroupBy(e.target.value as typeof posGroupBy)}
                                        className="text-xs bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-slate-500 outline-none">
                                        <option value="none">不分组</option>
                                        <option value="stage">按阶段</option>
                                        <option value="title">按岗位</option>
                                    </select>
                                    <button onClick={() => { if (posSelectMode) exitSelectMode(); else setPosSelectMode(true); }}
                                        className={`text-xs px-2.5 py-1.5 rounded-lg font-semibold border transition-all active:scale-95 ${posSelectMode ? 'bg-sky-500 text-white border-sky-500' : 'bg-white text-slate-400 border-slate-200'}`}>
                                        {posSelectMode ? '完成' : '多选'}
                                    </button>
                                    <span className="text-[11px] text-slate-400 ml-auto">{filteredPositions.length} 个</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] text-slate-400">视图</span>
                                    {([['compact', '简略'], ['detailed', '详细'], ['masonry', '双列']] as const).map(([v, label]) => (
                                        <button key={v} onClick={() => patchJhSettings({ positionView: v })}
                                            className={`text-[11px] px-2.5 py-1 rounded-lg font-semibold border transition-all active:scale-95 ${jhSettings.positionView === v ? 'bg-sky-50 text-sky-600 border-sky-200' : 'bg-white text-slate-400 border-slate-200'}`}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {posSelectMode && positions.length > 0 && (
                            <div className="sticky top-0 z-10 flex items-center gap-2 bg-white border border-sky-200 rounded-xl px-3 py-2 shadow-sm">
                                <span className="text-xs font-bold text-sky-600">已选 {selectedPosIds.size}</span>
                                <select value="" onChange={e => { if (e.target.value) bulkSetStage(e.target.value as JobStage); }}
                                    disabled={selectedPosIds.size === 0}
                                    className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-slate-500 outline-none disabled:opacity-50">
                                    <option value="">批量改阶段…</option>
                                    {(Object.keys(STAGE_LABEL) as JobStage[]).map(st => <option key={st} value={st}>{STAGE_LABEL[st]}</option>)}
                                </select>
                                <button onClick={bulkDeletePositions} disabled={selectedPosIds.size === 0}
                                    className="text-xs px-2.5 py-1.5 rounded-lg font-semibold bg-rose-50 text-rose-500 border border-rose-200 active:scale-95 disabled:opacity-50">批量删除</button>
                                <button onClick={exitSelectMode} className="text-xs text-slate-400 ml-auto">取消</button>
                            </div>
                        )}
                        {positions.length === 0 && (
                            <div className="text-center text-slate-400 text-sm mt-16 px-8 leading-relaxed">
                                还没有在推进的岗位。<br />建卡时公司用代号（A厂/B司），真实公司名只存在本机、永远不会发给 AI。
                            </div>
                        )}
                        {positions.length > 0 && filteredPositions.length === 0 && (
                            <div className="text-center text-slate-400 text-sm mt-12 px-8">没找到匹配的岗位，换个关键词或清除筛选试试。</div>
                        )}
                        {positionGroups.map(group => (
                            <div key={group.key} className="space-y-2.5">
                                {group.label && (
                                    <div className="flex items-center gap-2 pt-1">
                                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${group.stage ? STAGE_STYLE[group.stage] : 'bg-slate-100 text-slate-500'}`}>{group.label}</span>
                                        <span className="text-[10px] text-slate-400">{group.items.length}</span>
                                    </div>
                                )}
                                <div className={jhSettings.positionView === 'masonry' ? 'columns-2 gap-2.5' : 'space-y-2.5'}>
                                {group.items.map(p => {
                            const sel = selectedPosIds.has(p.id);
                            const cardClick = () => posSelectMode ? togglePosSelect(p.id) : openEditPosition(p);
                            return jhSettings.positionView === 'compact' ? (
                                <button key={p.id} onClick={cardClick}
                                    className={`w-full text-left bg-white rounded-xl shadow-sm px-3 py-2.5 flex items-center gap-2 active:scale-[0.99] transition-transform ${sel ? 'ring-2 ring-sky-400' : 'ring-1 ring-slate-200/60'}`}>
                                    {posSelectMode && <span className={`w-4 h-4 rounded-full border-2 shrink-0 ${sel ? 'bg-sky-500 border-sky-500' : 'border-slate-300'}`} />}
                                    <span className="text-sm font-bold text-slate-800 shrink-0">{p.code}</span>
                                    <span className="text-xs text-slate-500 truncate flex-1">{p.title}</span>
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold shrink-0 ${STAGE_STYLE[p.stage]}`}>{STAGE_LABEL[p.stage]}</span>
                                </button>
                            ) : (
                            <div key={p.id} onClick={cardClick}
                                className={`bg-white rounded-2xl shadow-sm p-4 cursor-pointer ${jhSettings.positionView === 'masonry' ? 'break-inside-avoid mb-2.5' : ''} ${sel ? 'ring-2 ring-sky-400' : 'ring-1 ring-slate-200/60'}`}>
                                {/* 头部：代号+阶段一行，岗位名独立一行（双列不挤） */}
                                <div className="flex items-center gap-2">
                                    {posSelectMode && <span className={`w-4 h-4 rounded-full border-2 shrink-0 ${sel ? 'bg-sky-500 border-sky-500' : 'border-slate-300'}`} />}
                                    <span className="text-[15px] font-bold text-slate-800 flex-1 truncate">{p.code}</span>
                                    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold shrink-0 ${STAGE_STYLE[p.stage]}`}>{STAGE_LABEL[p.stage]}</span>
                                </div>
                                <div className="text-[13px] font-semibold text-slate-600 mt-0.5 break-words">{p.title}</div>
                                {p.salary && (
                                    <div className="mt-1.5">
                                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 font-semibold">💰 {p.salary}</span>
                                    </div>
                                )}
                                {p.companyNameLocal && (
                                    <div className="text-[11px] text-slate-400 mt-1">备注：{p.companyNameLocal}</div>
                                )}
                                {(p.projectName || p.location || p.hrName) && (
                                    <div className="text-[11px] text-slate-400 mt-1">
                                        {p.projectName && <span>项目：{p.projectName}</span>}
                                        {p.projectName && (p.location || p.hrName) && <span> </span>}
                                        {p.location && <span>地点：{p.location}</span>}
                                        {p.location && p.hrName && <span> </span>}
                                        {p.hrName && <span>HR：{p.hrName}</span>}
                                    </div>
                                )}
                                {p.submittedAt ? <div className="mt-2 text-xs text-teal-700">已提交　{fmtJobTime(p.submittedAt)}</div> : p.deadlineAt && <div className="mt-2 text-xs text-amber-700">投递截止　{fmtJobTime(p.deadlineAt)}</div>}
                                {p.submittedResumeId && <div className="mt-1 text-xs text-slate-500">简历　{resumes.find(r=>r.id===p.submittedResumeId)?.name ?? '版本已删除'}</div>}
                                {p.nextStep && (
                                    <div className="text-xs text-sky-700 bg-sky-50 rounded-lg px-2.5 py-1.5 mt-2 font-medium">下一步：{p.nextStep}</div>
                                )}
                                {(p.rounds || []).length > 0 && (
                                    <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                                        {(p.rounds || []).map(r => (
                                            <span key={r.id} className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${ROUND_STATUS_STYLE[r.status] || ROUND_STATUS_STYLE.pending}`}>
                                                {ROUND_KIND_LABEL[r.kind]}{r.index}　{ROUND_STATUS_LABEL[r.status] || r.status}{r.at && (r.status === 'scheduled' || r.status === 'pending') ? ` ${fmtJobTime(r.at)}` : ''}
                                            </span>
                                        ))}
                                    </div>
                                )}
                                {(() => {
                                    const ivTs = nextInterviewTs(p);
                                    if (ivTs) {
                                        const today = ivCountdownLabel(ivTs) === '就在今天';
                                        return (
                                            <div className={`text-xs rounded-lg px-2.5 py-1.5 mt-2 font-semibold ${today ? 'text-rose-600 bg-rose-50' : 'text-cyan-700 bg-cyan-50'}`}>
                                                下一场面试：{fmtJobTime(ivTs)} {ivCountdownLabel(ivTs)}
                                            </div>
                                        );
                                    }
                                    if (p.interviewAt && p.interviewAt <= Date.now() - 3600 * 1000) {
                                        return <div className="text-[11px] text-slate-300 mt-2">面试已过：{fmtJobTime(p.interviewAt)}</div>;
                                    }
                                    return null;
                                })()}
                                {(() => {
                                    const wd = waitingDays(p);
                                    return wd ? <div className="text-xs text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5 mt-2">⏳ 等反馈中 第 {wd} 天</div> : null;
                                })()}
                                {p.jd && (
                                    <div className="mt-2 flex items-start gap-1.5">
                                        <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                                        <div className="text-xs text-slate-500 leading-relaxed line-clamp-2 flex-1 whitespace-pre-wrap">{p.jd}</div>
                                        <button aria-label="编辑岗位描述" onClick={e => { e.stopPropagation(); openEditPosition(p); }} className="rounded-lg p-2 -mt-0.5 text-slate-400 hover:bg-sky-50 focus-visible:ring-2 focus-visible:ring-sky-400 hover:text-sky-500 shrink-0"><PencilSimple className="w-3.5 h-3.5" /></button>
                                    </div>
                                )}
                                {p.notes && (
                                    <div className="mt-1.5 flex items-start gap-1.5">
                                        <Notebook className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
                                        <div className="text-xs text-slate-500 leading-relaxed line-clamp-2 flex-1 whitespace-pre-wrap">{p.notes}</div>
                                        <button aria-label="编辑岗位笔记" onClick={e => { e.stopPropagation(); openEditPosition(p); }} className="rounded-lg p-2 -mt-0.5 text-slate-400 hover:bg-indigo-50 focus-visible:ring-2 focus-visible:ring-indigo-400 hover:text-indigo-500 shrink-0"><PencilSimple className="w-3.5 h-3.5" /></button>
                                    </div>
                                )}
                                {p.updatedAt && (
                                    <div className="text-[10px] text-slate-300 mt-2">最后更新 {relTimeLabel(p.updatedAt)}</div>
                                )}
                            </div>
                            );
                            })}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {/* Tab 3：笔记本 = 角色帮你记的东西 + 简历库 */}
                {homeTab === 'notebook' && (
                    <div>
                        {/* 头部：与「岗位库」一致的标题 + 新建 + 导出全部 */}
                        <div className="flex items-center mb-3">
                            <span className="text-sm font-bold text-slate-700">笔记本{notes.length ? ` ${notes.length}` : ''}</span>
                            <div className="ml-auto flex items-center gap-2">
                                {notes.length > 0 && (
                                    <button onClick={handleExportAllNotes}
                                        className="text-[11px] text-sky-600 font-semibold px-2 py-1 rounded-lg bg-sky-50 active:scale-95 transition-transform">导出全部 (zip)</button>
                                )}
                                <button onClick={createBlankNote}
                                    className="flex items-center gap-1 text-xs font-semibold text-white bg-sky-500 rounded-xl px-3 py-1.5 active:scale-95 transition-transform">
                                    <Plus className="w-4 h-4" weight="bold" />新建
                                </button>
                            </div>
                        </div>
                        {notes.length === 0 && (
                            <div className="text-center text-slate-400 text-sm mt-10 mb-6 px-8 leading-relaxed">
                                角色帮你记的面试评价、简历建议、岗位分析都会集中在这里，方便回看。你还能给笔记打自定义标签、绑定岗位、搜索筛选。点右上角「新建」也能自己记一条。
                            </div>
                        )}
                        {notes.length > 0 && (
                            <div className="space-y-2 mb-3">
                                <input value={noteSearch} onChange={e => setNoteSearch(e.target.value)}
                                    placeholder="搜索标题 / 正文 / 标签"
                                    className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                <div className="flex flex-wrap gap-1.5">
                                    {(['eval', 'resume_advice', 'analysis', 'note'] as JobNoteKind[]).map(k => {
                                        const on = noteKindFilter.has(k);
                                        return (
                                            <button key={k} onClick={() => setNoteKindFilter(prev => { const s = new Set(prev); if (s.has(k)) s.delete(k); else s.add(k); return s; })}
                                                className={`text-[11px] px-2 py-0.5 rounded-full font-semibold transition-colors ${on ? NOTE_KIND_STYLE[k] : 'bg-slate-100 text-slate-400'}`}>
                                                {NOTE_KIND_LABEL[k]}
                                            </button>
                                        );
                                    })}
                                </div>
                                {allNoteTags.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {allNoteTags.map(t => {
                                            const on = noteTagFilter.has(t);
                                            return (
                                                <button key={t} onClick={() => setNoteTagFilter(prev => { const s = new Set(prev); if (s.has(t)) s.delete(t); else s.add(t); return s; })}
                                                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium transition-colors ${on ? 'bg-sky-500 text-white' : 'bg-slate-100 text-slate-500'}`}>
                                                    #{t}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                                <div className="flex items-center gap-2">
                                    <select value={noteSort} onChange={e => setNoteSort(e.target.value as 'updated' | 'created' | 'title' | 'kind')}
                                        className="text-xs bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-slate-500 outline-none">
                                        <option value="updated">最近更新</option>
                                        <option value="created">创建时间</option>
                                        <option value="title">标题</option>
                                        <option value="kind">类型</option>
                                    </select>
                                    <select value={noteGroupBy} onChange={e => setNoteGroupBy(e.target.value as 'none' | 'kind' | 'tag')}
                                        className="text-xs bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-slate-500 outline-none">
                                        <option value="none">不分组</option>
                                        <option value="kind">按类型</option>
                                        <option value="tag">按标签</option>
                                    </select>
                                    {(noteSearch || noteKindFilter.size > 0 || noteTagFilter.size > 0) && (
                                        <button onClick={() => { setNoteSearch(''); setNoteKindFilter(new Set()); setNoteTagFilter(new Set()); }}
                                            className="text-xs px-2.5 py-1.5 rounded-lg font-semibold border bg-white text-slate-400 border-slate-200 active:scale-95 transition-all">清除</button>
                                    )}
                                    <span className="text-[11px] text-slate-400 ml-auto">{noteGroups.reduce((s, g) => s + g.notes.length, 0)} 篇</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] text-slate-400">视图</span>
                                    {([['compact', '简略'], ['detailed', '详细'], ['masonry', '双列']] as const).map(([v, label]) => (
                                        <button key={v} onClick={() => patchJhSettings({ noteView: v })}
                                            className={`text-[11px] px-2.5 py-1 rounded-lg font-semibold border transition-all active:scale-95 ${jhSettings.noteView === v ? 'bg-sky-50 text-sky-600 border-sky-200' : 'bg-white text-slate-400 border-slate-200'}`}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                        {notes.length > 0 && noteGroups.every(g => g.notes.length === 0) && (
                            <div className="text-center py-6">
                                <div className="text-slate-300 text-xs">没有符合条件的笔记</div>
                                {(noteSearch || noteKindFilter.size > 0 || noteTagFilter.size > 0) && (
                                    <button onClick={() => { setNoteSearch(''); setNoteKindFilter(new Set()); setNoteTagFilter(new Set()); }}
                                        className="mt-2 text-[11px] text-sky-500 underline">清除筛选</button>
                                )}
                            </div>
                        )}
                        <div className="space-y-3">
                            {noteGroups.map(group => (
                                <div key={group.key} className="space-y-2">
                                    {group.label && (
                                        <div className="text-[11px] font-bold text-slate-400 px-1 pt-1">{group.label} {group.notes.length}</div>
                                    )}
                                    <div className={jhSettings.noteView === 'masonry' ? 'columns-2 gap-2.5' : 'space-y-2.5'}>
                                        {group.notes.map(n => {
                                            const boundIds = n.positionIds ? n.positionIds : (n.positionId ? [n.positionId] : []);
                                            const boundPositions = boundIds.map(id => positions.find(p => p.id === id)).filter(Boolean) as JobPosition[];
                                            const masonry = jhSettings.noteView === 'masonry';
                                            if (jhSettings.noteView === 'compact') {
                                                return (
                                                    <div key={n.id} onClick={() => setViewingNote(n)}
                                                        className="bg-white rounded-xl border border-slate-200/70 shadow-sm px-3 py-2 flex items-center gap-2 active:scale-[0.99] transition-transform cursor-pointer">
                                                        <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold shrink-0 ${NOTE_KIND_STYLE[n.kind]}`}>{NOTE_KIND_LABEL[n.kind]}</span>
                                                        <span className="text-sm font-medium text-slate-700 truncate flex-1">{n.title || '（无标题）'}</span>
                                                        <span className="text-[10px] text-slate-300 shrink-0">{relTimeLabel(n.updatedAt ?? n.createdAt)}</span>
                                                    </div>
                                                );
                                            }
                                            return (
                                                <div key={n.id} onClick={() => setViewingNote(n)}
                                                    className={`bg-white rounded-2xl border border-slate-200/70 shadow-sm p-4 active:scale-[0.99] transition-transform cursor-pointer${masonry ? ' mb-2.5 break-inside-avoid' : ''}`}>
                                                    <div className="flex items-center gap-2">
                                                        <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${NOTE_KIND_STYLE[n.kind]}`}>{NOTE_KIND_LABEL[n.kind]}</span>
                                                        <span className="text-sm font-semibold text-slate-800 truncate flex-1">{n.title}</span>
                                                    </div>
                                                    <div className="text-xs text-slate-400 mt-1.5">{n.content.replace(/[#*`>]/g, '').slice(0, 80)}</div>
                                                    {(n.tags?.length || boundPositions.length) ? (
                                                        <div className="flex flex-wrap items-center gap-1 mt-1.5">
                                                            {boundPositions.map(p => (
                                                                <span key={p.id} className="text-[10px] px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 font-medium">🔗{p.code}{p.title && p.title !== p.code ? ' ' + p.title : ''}</span>
                                                            ))}
                                                            {(n.tags || []).map(t => (
                                                                <span key={t} className="text-[10px] px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-600 font-medium">#{t}</span>
                                                            ))}
                                                        </div>
                                                    ) : null}
                                                    <div className="text-[10px] text-slate-300 mt-1">{characters.find(c => c.id === n.charId)?.name || ''} 最后更新 {relTimeLabel(n.updatedAt ?? n.createdAt)}</div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                        {/* 简历库 */}
                        <div className="mt-6">
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">简历库（已脱敏）</span>
                            <div className="flex items-center gap-3">
                                <button onClick={() => setShowPasteImport(true)}
                                    className="text-xs text-slate-500 font-semibold">粘贴导入</button>
                                <button onClick={() => fileInputRef.current?.click()} disabled={importBusy}
                                    className="flex items-center gap-1 text-xs text-sky-600 font-semibold disabled:opacity-50">
                                    {importBusy ? <CircleNotch className="w-3.5 h-3.5 animate-spin" /> : <UploadSimple className="w-3.5 h-3.5" />}
                                    导入 PDF/DOCX/TXT
                                </button>
                            </div>
                            </div>
                            {resumes.length === 0 && <div className="text-xs text-slate-400 bg-white rounded-2xl border border-dashed border-slate-200 p-4 text-center">还没导入简历。导入时会本地打码手机号/邮箱/身份证等，确认后才保存。</div>}
                            <div className="space-y-2">
                                {resumes.map(r => (
                                    <div key={r.id} className="bg-white rounded-2xl border border-slate-200/70 shadow-sm px-4 py-3 flex items-center gap-2">
                                        <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                                        <div className="flex-1 min-w-0">
                                            <div className="text-sm font-semibold text-slate-700 truncate">{r.name}</div>
                                            <div className="text-[10px] text-slate-400">{r.sourceFormat.toUpperCase()} {new Date(r.createdAt).toLocaleDateString('zh-CN')} {r.rawText.length} 字</div>
                                        </div>
                                        <button onClick={() => parseResume(r)} disabled={!!parsingResumeId}
                                            className="flex items-center gap-1 text-xs text-sky-600 font-semibold shrink-0 disabled:opacity-50">
                                            {parsingResumeId === r.id ? <CircleNotch className="w-3.5 h-3.5 animate-spin" /> : <ReadCvLogo className="w-3.5 h-3.5" />}
                                            {parsingResumeId === r.id ? '解析中' : '解析进档案'}
                                        </button>
                                        <button aria-label={'删除简历' + r.name} onClick={() => deleteResume(r)} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-500 focus-visible:ring-2 focus-visible:ring-rose-400"><Trash className="w-4 h-4" /></button>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* 竞争力档案详情（灯塔与潮汐全量图，只读+入口编辑） */}
            {showProfileDetail && (
                <div className="absolute inset-0 z-50 bg-black/30 flex items-end" onClick={() => setShowProfileDetail(false)}>
                    <div className="w-full bg-gradient-to-b from-sky-50 via-white to-amber-50/60 rounded-t-3xl p-5 max-h-[85%] overflow-y-auto" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                        <div className="flex items-center gap-2 mb-1">
                            <span className="font-bold text-slate-800">竞争力档案</span>
                            <button onClick={() => { setShowProfileDetail(false); setProfDirection(jobProfile?.direction || ''); setShowProfileEdit(true); }} className="ml-auto text-xs text-sky-500 font-semibold flex items-center gap-1 active:scale-95 transition-transform"><PencilSimple className="w-3.5 h-3.5" />编辑</button>
                            <button aria-label="关闭档案" onClick={() => setShowProfileDetail(false)} className="rounded-full p-2 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 text-slate-400 active:scale-95 transition-transform"><X className="w-5 h-5" /></button>
                        </div>
                        <div className="text-[11px] text-slate-500 mb-1">{computeProfileStats(jobProfile).line}</div>
                        {renderProfileTide(jobProfile, false)}
                    </div>
                </div>
            )}

            {/* 竞争力档案编辑弹窗（手改条目标 source:'user'，AI 重新解析不覆盖） */}
            {showProfileEdit && (() => {
                const base: JobProfile = jobProfile || { id: 'main', direction: '', strengths: [], gaps: [], resumeDigest: '', updatedAt: Date.now() };
                const addEdge = () => {
                    const t = profNewEdge.trim(); if (!t) return;
                    saveProfile({ ...base, direction: profDirection.trim(), strengths: [...base.strengths, { id: genId('edge'), text: t, source: 'user' }], updatedAt: Date.now() });
                    setProfNewEdge('');
                };
                const addGap = () => {
                    const t = profNewGap.trim(); if (!t) return;
                    saveProfile({ ...base, direction: profDirection.trim(), gaps: [...base.gaps, { id: genId('gap'), text: t, kind: profNewGapKind, source: 'user' }], updatedAt: Date.now() });
                    setProfNewGap('');
                };
                const delEdge = (id: string) => saveProfile({ ...base, direction: profDirection.trim(), strengths: base.strengths.filter(s => s.id !== id), updatedAt: Date.now() });
                const delGap = (id: string) => saveProfile({ ...base, direction: profDirection.trim(), gaps: base.gaps.filter(g => g.id !== id), updatedAt: Date.now() });
                const done = async () => {
                    const edge = profNewEdge.trim(), gap = profNewGap.trim();
                    try {
                        await saveProfile({
                            ...base, direction: profDirection.trim(), updatedAt: Date.now(),
                            strengths: edge ? [...base.strengths, {id: genId('edge'), text: edge, source: 'user'}] : base.strengths,
                            gaps: gap ? [...base.gaps, {id: genId('gap'), text: gap, kind: profNewGapKind, source: 'user'}] : base.gaps,
                        });
                        setProfNewEdge('');
                        setProfNewGap('');
                        setShowProfileEdit(false);
                    } catch (e: any) { addToast(e.message, 'error'); }
                };
                return (
                <div className="absolute inset-0 z-50 bg-black/30 flex items-end" onClick={closeProfile}>
                    <div className="w-full bg-white rounded-t-3xl p-5 max-h-[85%] overflow-y-auto" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                        <div className="font-bold text-slate-800 mb-3">编辑竞争力档案</div>
                        <div className="space-y-4">
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">求职方向</label>
                                <input value={profDirection} onChange={e => setProfDirection(e.target.value)} placeholder="一句话，比如：三年前端，主攻 C 端体验"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">竞争点</div>
                                <div className="space-y-1.5 mb-2">
                                    {base.strengths.map(s => (
                                        <div key={s.id} className="flex items-start gap-2 bg-slate-50 border border-slate-200/70 rounded-lg px-3 py-2">
                                            <span className="flex-1 text-sm text-slate-700 leading-snug">{s.text}</span>
                                            <button onClick={() => delEdge(s.id)} className="shrink-0 mt-0.5 text-slate-300 hover:text-rose-400 font-bold">×</button>
                                        </div>
                                    ))}
                                    {base.strengths.length === 0 && <div className="text-[11px] text-slate-300 px-1">还没有，加一条</div>}
                                </div>
                                <div className="flex gap-2">
                                    <input value={profNewEdge} onChange={e => setProfNewEdge(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addEdge(); }} placeholder="加一条竞争点"
                                        className="flex-1 bg-slate-100 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                    <button onClick={addEdge} className="px-4 rounded-xl bg-sky-600 text-white text-sm font-semibold active:scale-95 transition-transform">加</button>
                                </div>
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">改进点</div>
                                <div className="space-y-1.5 mb-2">
                                    {base.gaps.map(g => (
                                        <div key={g.id} className="flex items-start gap-2 bg-slate-50 border border-slate-200/70 rounded-lg px-3 py-2">
                                            <span className="shrink-0 mt-0.5 text-[10px] font-semibold text-slate-400">{g.kind === 'resume' ? '简历' : '策略'}</span>
                                            <span className="flex-1 text-sm text-slate-700 leading-snug">{g.text}</span>
                                            <button onClick={() => delGap(g.id)} className="shrink-0 mt-0.5 text-slate-300 hover:text-rose-400 font-bold">×</button>
                                        </div>
                                    ))}
                                    {base.gaps.length === 0 && <div className="text-[11px] text-slate-300 px-1">还没有，加一条</div>}
                                </div>
                                <div className="flex gap-2">
                                    <select value={profNewGapKind} onChange={e => setProfNewGapKind(e.target.value as 'strategy' | 'resume')}
                                        className="bg-slate-100 rounded-xl px-2 text-sm outline-none text-slate-500">
                                        <option value="strategy">策略</option>
                                        <option value="resume">简历</option>
                                    </select>
                                    <input value={profNewGap} onChange={e => setProfNewGap(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addGap(); }} placeholder="加一条改进点"
                                        className="flex-1 bg-slate-100 rounded-xl px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                    <button onClick={addGap} className="px-4 rounded-xl bg-sky-600 text-white text-sm font-semibold active:scale-95 transition-transform">加</button>
                                </div>
                            </div>
                        </div>
                        <button onClick={done} className="w-full mt-4 py-3 rounded-xl bg-sky-500 text-white text-sm font-bold active:scale-[0.98] transition-transform">完成</button>
                    </div>
                </div>
                );
            })()}

            {/* 模拟练习设置弹窗（C4：角色/目标/形态/两档/附加提示词+模板） */}
            {showPracticeSetup && (
                <div className="absolute inset-0 z-50 bg-black/30 flex items-end" onClick={closeSetup}>
                    <div className="w-full bg-white rounded-t-3xl p-5 max-h-[88%] overflow-y-auto" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                        <div className="font-bold text-slate-800 mb-3">模拟练习设置</div>
                        <div className="space-y-4">
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">面试官角色</div>
                                <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                                    {characters.map(c => (
                                        <button key={c.id} onClick={() => setSelectedCharId(c.id)}
                                            className={`flex flex-col items-center gap-1 shrink-0 ${selectedCharId === c.id ? '' : 'opacity-60'}`}>
                                            {c.avatar
                                                ? <img src={c.avatar} className={`w-11 h-11 rounded-full object-cover border-2 ${selectedCharId === c.id ? 'border-sky-400' : 'border-transparent'}`} alt={c.name} />
                                                : <div className={`w-11 h-11 rounded-full bg-sky-100 flex items-center justify-center text-sm text-sky-600 font-bold border-2 ${selectedCharId === c.id ? 'border-sky-400' : 'border-transparent'}`}>{c.name.slice(0, 1)}</div>}
                                            <span className="text-[10px] text-slate-500 max-w-[52px] truncate">{c.name}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">练习目标</div>
                                <div className="flex flex-wrap gap-1.5">
                                    <button onClick={() => setPracticeTargetId('')}
                                        className={`text-xs px-3 py-1.5 rounded-xl font-semibold border transition-all active:scale-95 ${practiceTargetId === '' ? 'bg-sky-50 text-sky-600 border-sky-200 ring-1 ring-sky-100' : 'bg-white text-slate-500 border-slate-200'}`}>综合模式</button>
                                    {positions.filter(p => p.stage !== 'rejected').map(p => (
                                        <button key={p.id} onClick={() => setPracticeTargetId(p.id)}
                                            className={`text-xs px-3 py-1.5 rounded-xl font-semibold border transition-all active:scale-95 ${practiceTargetId === p.id ? 'bg-sky-50 text-sky-600 border-sky-200 ring-1 ring-sky-100' : 'bg-white text-slate-500 border-slate-200'}`}>{p.code} {p.title}</button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">练习形态</div>
                                <div className="flex gap-2">
                                    <button onClick={() => setPracticeForm('voice')}
                                        className={`flex-1 py-2.5 rounded-xl text-xs font-semibold border transition-all active:scale-95 ${practiceForm === 'voice' ? 'bg-sky-50 text-sky-600 border-sky-200 ring-1 ring-sky-100' : 'bg-white text-slate-500 border-slate-200'}`}>语音</button>
                                    <div className="flex-1 py-2.5 rounded-xl text-xs font-semibold border border-slate-200 bg-slate-50 text-slate-300 text-center">视频 研发中</div>
                                </div>
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">面试官风格</div>
                                <div className="flex gap-2">
                                    {([['strict', '严肃面试官', '正式、有压力感'], ['coach', '轻松陪练', '鼓励、给提示']] as const).map(([v, label, desc]) => (
                                        <button key={v} onClick={() => setPracticeMode(v)}
                                            className={`flex-1 text-left px-3 py-2 rounded-xl border transition-all active:scale-[0.98] ${practiceMode === v ? 'bg-sky-50 border-sky-200 ring-1 ring-sky-100' : 'bg-white border-slate-200'}`}>
                                            <div className={`text-xs font-bold ${practiceMode === v ? 'text-sky-600' : 'text-slate-600'}`}>{label}</div>
                                            <div className="text-[10px] text-slate-400 mt-0.5">{desc}</div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div>
                                <div className="text-xs text-slate-500 font-semibold mb-1.5">附加提示词（选填）</div>
                                {jhSettings.practiceTemplates.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 mb-2">
                                        {jhSettings.practiceTemplates.map(t => (
                                            <span key={t.id} className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 flex items-center gap-1">
                                                <button className="rounded-full px-2 py-1 font-semibold hover:bg-sky-50 hover:text-sky-700 focus-visible:ring-2 focus-visible:ring-sky-400 aria-pressed:bg-sky-100 aria-pressed:text-sky-700"
                                                    aria-pressed={t.text === practiceExtra} onClick={async () => {
                                                        if (await canDiscard(unlistedPrompt, '替换面试要求？')) setPracticeExtra(t.text);
                                                    }}>{t.name}</button>
                                                <button aria-label={'删除模板' + t.name} onClick={() => void removeTemplate(t.id, t.name)} className="text-slate-400 hover:text-rose-400 font-bold">×</button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                                <textarea value={practiceExtra} onChange={e => setPracticeExtra(e.target.value)} rows={3}
                                    placeholder="比如：多问项目里的技术难点；语气强势一点；重点考察系统设计……"
                                    className="w-full bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 resize-none leading-relaxed" />
                                <div className="flex gap-2 mt-2">
                                    <input value={practiceTplName} onChange={e => setPracticeTplName(e.target.value)} placeholder="给这段提示词起个名，存为模板"
                                        className="flex-1 bg-slate-100 rounded-xl px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-sky-200" />
                                    <button onClick={() => { const name = practiceTplName.trim(); const text = practiceExtra.trim(); if (!name || !text) { addToast('模板名和提示词都要填', 'info'); return; } patchJhSettings({ practiceTemplates: [...jhSettings.practiceTemplates, { id: genId('ptpl'), name, text }] }); setPracticeTplName(''); addToast('已存为模板', 'success'); }}
                                        className="px-3 rounded-xl bg-slate-200 text-slate-600 text-xs font-semibold active:scale-95 transition-transform">存为模板</button>
                                </div>
                            </div>
                        </div>
                        <button onClick={startPractice} disabled={isSending}
                            className="w-full mt-4 py-3 rounded-xl bg-gradient-to-r from-violet-500 to-sky-500 text-white text-sm font-bold active:scale-[0.98] transition-transform disabled:opacity-60">开始练习</button>
                    </div>
                </div>
            )}

            {/* 新建/编辑岗位弹窗 */}
            {showNewPosition && (
                <div className="absolute inset-0 z-40 bg-black/30 flex items-end" onClick={closePosition}>
                    <div className="w-full bg-white rounded-t-3xl p-5 max-h-[85%] overflow-y-auto" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                        <div className="font-bold text-slate-800 mb-4">{editingPosition ? '编辑岗位卡' : '新建岗位卡'}</div>
                        <div className="space-y-3">
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">公司代号 *（发给 AI 的只有代号）{(posCodeDirty || editingPosition?.codeLocked) && <span className="text-amber-500"> 🔒已钉住，自动生成不再覆盖</span>}</label>
                                <input value={posCode} onChange={e => { setPosCode(e.target.value); setPosCodeDirty(true); }} placeholder="如：A厂、B司；填真实公司名会自动生成"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">岗位名 *</label>
                                <input value={posTitle} onChange={e => setPosTitle(e.target.value)} placeholder="如：前端开发工程师"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">当前阶段</label>
                                <select value={posStage} onChange={e => setPosStage(e.target.value as JobStage)}
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200">
                                    {(Object.keys(STAGE_ORDER) as JobStage[]).sort((a, b) => STAGE_ORDER[a] - STAGE_ORDER[b]).map(st => (
                                        <option key={st} value={st}>{STAGE_LABEL[st]}</option>
                                    ))}
                                </select>
                                {editingPosition && posStage !== editingPosition.stage && (
                                    <div className="text-[10px] text-sky-500 mt-1">保存后会在时间线记一条阶段变更</div>
                                )}
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">真实公司名（选填，仅本机，永不发给 AI）</label>
                                <input value={posCompanyLocal}
                                    onChange={e => {
                                        const v = e.target.value;
                                        setPosCompanyLocal(v);
                                        // 自动档下顺手生成代号（离线拼音库，幂等去重）；用户手改过/已锁定的不碰
                                        if (!posCodeDirty && !editingPosition?.codeLocked) {
                                            const auto = genCompanyCode(v, jhSettings.redactMode.company, positions.filter(p => p.id !== editingPosition?.id));
                                            if (auto) setPosCode(auto);
                                        }
                                    }}
                                    placeholder="只是给你自己看的备注，填了会自动生成代号"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">项目名/业务线（选填）</label>
                                <input value={posProjectName} onChange={e => setPosProjectName(e.target.value)} placeholder="如：商家后台、风控中台 — AI 会用它分析岗位"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">工作地点（选填）</label>
                                <input value={posLocation} onChange={e => setPosLocation(e.target.value)} placeholder="上海、杭州或远程"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">薪资（选填，可填范围或单个数）</label>
                                <input value={posSalary} onChange={e => setPosSalary(e.target.value)} placeholder="如：15-20k、25k、20k×14薪、面议 — 是否发给 AI 在单聊面板里控制"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">HR 名（选填，仅本机可见，永不发给 AI）</label>
                                <input value={posHrName} onChange={e => setPosHrName(e.target.value)} placeholder="方便你记住对接人，真实人名不进任何提示词"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">JD 岗位描述（选填，直接粘贴）</label>
                                <textarea value={posJd} onChange={e => setPosJd(e.target.value)} rows={5}
                                    placeholder="把招聘页的 JD 粘进来。发给 AI 前会自动脱敏（手机/邮箱/真实公司名）并截取摘要"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 resize-none leading-relaxed" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">下一步（选填）</label>
                                <input value={posNextStep} onChange={e => setPosNextStep(e.target.value)} placeholder="如：周四二面"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">岗位笔记（选填，面经/待遇/谈话要点都可以记）</label>
                                <textarea value={posNotes} onChange={e => setPosNotes(e.target.value)} rows={4}
                                    placeholder="比如：一面聊了项目难点、HR 说薪资 25-30k、二面会考系统设计……发给 AI 前会自动脱敏+截取摘要"
                                    className="w-full mt-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 resize-none leading-relaxed" />
                            </div>
                            <div>
                                <div className="flex items-center justify-between">
                                    <label htmlFor="job-deadline" className="text-xs text-slate-500 font-semibold">投递截止</label>
                                    <button aria-pressed={submitted} onClick={()=>setSubmitted(!submitted)} className={'rounded-xl px-3 py-2 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-sky-400 hover:opacity-80 '+(submitted?'bg-teal-50 text-teal-700':'bg-slate-100 text-slate-600')}>{submitted?'已提交':'标为已提交'}</button>
                                </div>
                                <input id="job-deadline" type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)} className="mt-1 w-full min-w-0 rounded-xl bg-slate-100 text-slate-700 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 [color-scheme:light]" />
                                {!!resumes.length && <select aria-label="投递简历版本" value={resumeVersion} onChange={e=>setResumeVersion(e.target.value)} className="mt-2 w-full rounded-xl bg-slate-100 text-slate-700 px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 [color-scheme:light]">
                                    <option value="">未关联简历</option>
                                    {resumes.map(r=><option key={r.id} value={r.id}>{r.name}　{fmtJobTime(r.createdAt)}</option>)}
                                </select>}
                            </div>
                            <div>
                                <label className="text-xs text-slate-500 font-semibold">面试时间</label>
                                <div className="flex items-center gap-2 mt-1">
                                    <input type="datetime-local" value={posInterviewAt} onChange={e => setPosInterviewAt(e.target.value)}
                                        className="flex-1 bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200" />
                                    {posInterviewAt && (
                                        <button onClick={() => setPosInterviewAt('')} className="text-xs text-slate-400 px-2 py-2 shrink-0 active:scale-95 transition-transform">清除</button>
                                    )}
                                </div>
                            </div>
                            <div className="flex items-center justify-between bg-slate-50 rounded-xl px-3 py-2.5">
                                <div>
                                    <div className="text-xs text-slate-600 font-semibold">等反馈中</div>
                                    <div className="text-[10px] text-slate-400 mt-0.5">
                                        {posWaiting
                                            ? (editingPosition?.waitingSince ? `从 ${fmtJobTime(editingPosition.waitingSince)} 算起，已等 ${waitingDays(editingPosition) || 1} 天` : '保存后从今天算第 1 天')
                                            : '投完/面完在等消息时打开，AI 会知道你等了几天'}
                                    </div>
                                </div>
                                <button aria-label="等反馈中" aria-pressed={posWaiting} onClick={() => setPosWaiting(v => !v)}
                                    className={`w-11 h-6 rounded-full transition-colors relative shrink-0 ${posWaiting ? 'bg-amber-400' : 'bg-slate-200'}`}>
                                    <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${posWaiting ? 'left-[22px]' : 'left-0.5'}`} />
                                </button>
                            </div>
                        </div>
                        <button onClick={savePosition} className="w-full mt-4 py-3 rounded-xl bg-sky-500 text-white text-sm font-bold active:scale-[0.98] transition-transform">保存</button>
                        {editingPosition && (
                            <button onClick={() => deletePosition(editingPosition)}
                                className="w-full mt-2 py-2.5 rounded-xl text-rose-500 text-sm font-semibold active:scale-[0.98] transition-transform">删除这个岗位</button>
                        )}
                    </div>
                </div>
            )}

            {/* 笔记详情弹窗 */}
            {viewingNote && (
                <div className="absolute inset-0 z-40 bg-black/40 flex items-center justify-center p-4" onClick={() => closeNote(false)}>
                    <div className="w-full max-w-md bg-white rounded-3xl p-5 max-h-[85%] flex flex-col" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-2 mb-3">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${NOTE_KIND_STYLE[viewingNote.kind]}`}>{NOTE_KIND_LABEL[viewingNote.kind]}</span>
                            {noteEditing
                                ? <input value={noteEditTitle} onChange={e => setNoteEditTitle(e.target.value)} className="flex-1 bg-slate-100 rounded-lg px-2.5 py-1.5 text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-sky-200" />
                                : <span className="font-bold text-slate-800 truncate flex-1">{viewingNote.title}</span>}
                            {!noteEditing && (
                                <button onClick={() => { setNoteEditTitle(viewingNote.title); setNoteEditContent(viewingNote.content); setNoteEditing(true); }}
                                    className="flex items-center gap-1 text-xs text-sky-500 font-semibold px-1 active:scale-95 transition-transform"><PencilSimple className="w-3.5 h-3.5" />编辑</button>
                            )}
                            <button aria-label="关闭笔记" onClick={() => closeNote(false)} className="rounded-full p-2 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 text-slate-400"><X className="w-4 h-4" /></button>
                        </div>
                        <div className="flex-1 overflow-y-auto">
                            {noteEditing
                                ? <textarea value={noteEditContent} onChange={e => setNoteEditContent(e.target.value)} rows={12}
                                    className="w-full h-full min-h-[240px] bg-slate-100 rounded-xl px-3 py-2.5 text-sm text-slate-700 outline-none focus:ring-2 focus:ring-sky-200 resize-none leading-relaxed" />
                                : (
                                    <>
                                        <MarkdownBlock text={viewingNote.content} />
                                        {/* 标签 + 绑定岗位：纯人类手动管理，即改即存，AI 不读不写 */}
                                        <div className="mt-4 pt-3 border-t border-slate-100 space-y-3">
                                            <div>
                                                <div className="text-[11px] font-bold text-slate-400 mb-1.5">标签</div>
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {(viewingNote.tags || []).map(t => (
                                                        <span key={t} className="flex items-center gap-1 text-[11px] pl-2 pr-1 py-0.5 rounded-full bg-sky-50 text-sky-600 font-medium">
                                                            #{t}
                                                            <button onClick={() => patchViewingNote({ tags: (viewingNote.tags || []).filter(x => x !== t) })}
                                                                className="w-3.5 h-3.5 flex items-center justify-center rounded-full text-sky-400 hover:bg-rose-100 hover:text-rose-500">×</button>
                                                        </span>
                                                    ))}
                                                    {!(viewingNote.tags || []).length && <span className="text-[11px] text-slate-300">还没有标签</span>}
                                                </div>
                                                <div className="flex items-center gap-1.5 mt-1.5">
                                                    <input value={noteTagInput} onChange={e => setNoteTagInput(e.target.value)}
                                                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addNoteTag(); } }}
                                                        placeholder="输入标签后回车"
                                                        className="flex-1 bg-slate-100 rounded-lg px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-sky-200" />
                                                    <button onClick={addNoteTag} className="text-xs font-semibold text-sky-600 px-2 py-1.5 active:scale-95 transition-transform">添加</button>
                                                </div>
                                                {allNoteTags.filter(t => !(viewingNote.tags || []).includes(t)).length > 0 && (
                                                    <div className="flex flex-wrap gap-1 mt-1.5">
                                                        {allNoteTags.filter(t => !(viewingNote.tags || []).includes(t)).map(t => (
                                                            <button key={t} onClick={() => patchViewingNote({ tags: [...(viewingNote.tags || []), t] })}
                                                                className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-400 hover:text-sky-600 transition-colors">+ #{t}</button>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                            <div>
                                                <div className="text-[11px] font-bold text-slate-400 mb-1.5">绑定岗位<span className="font-normal text-slate-300 ml-1">（可多选，仅你可见）</span></div>
                                                {positions.length === 0 ? (
                                                    <div className="text-[11px] text-slate-300">还没有岗位卡</div>
                                                ) : (
                                                    <div className="flex flex-wrap gap-1.5">
                                                        {positions.map(p => {
                                                            const bound = viewingNote.positionIds ? viewingNote.positionIds : (viewingNote.positionId ? [viewingNote.positionId] : []);
                                                            const on = bound.includes(p.id);
                                                            return (
                                                                <button key={p.id} onClick={() => patchViewingNote({ positionIds: on ? bound.filter(x => x !== p.id) : [...bound, p.id] })}
                                                                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium transition-colors ${on ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-400'}`}>
                                                                    🔗{p.code} {p.title}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </>
                                )}
                        </div>
                        {noteEditing ? (
                            <div className="flex items-center gap-2 mt-3">
                                <button onClick={() => deleteNote(viewingNote)} className="text-xs text-rose-500 font-semibold active:scale-95 transition-transform">删除这篇笔记</button>
                                <button onClick={() => closeNote(true)} className="ml-auto text-xs text-slate-400 px-2 py-1.5">取消</button>
                                <button onClick={saveNoteEdit} className="text-xs font-bold text-white bg-sky-500 rounded-xl px-4 py-1.5 active:scale-95 transition-transform">保存</button>
                            </div>
                        ) : (
                            <div className="mt-3">
                                <div className="text-[10px] text-slate-300">
                                    {characters.find(c => c.id === viewingNote.charId)?.name || ''} 最后更新 {relTimeLabel(viewingNote.updatedAt ?? viewingNote.createdAt)}
                                    {viewingNote.sessionId && sessions.some(s => s.id === viewingNote.sessionId) && (
                                        <button className="text-sky-500 font-semibold ml-2"
                                            onClick={() => { const src = sessions.find(x => x.id === viewingNote.sessionId); if (src) { setViewingNote(null); setNoteEditing(false); setNoteTagInput(''); openPractice(src); } }}>
                                            回到来源会话 →
                                        </button>
                                    )}
                                </div>
                                <div className="mt-2 flex items-center gap-4">
                                    <button onClick={() => handleExportNote(viewingNote)} className="text-xs text-sky-600 font-semibold active:scale-95 transition-transform">导出为 txt</button>
                                    <button onClick={() => deleteNote(viewingNote)} className="text-xs text-rose-500 font-semibold active:scale-95 transition-transform">删除这篇笔记</button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* 粘贴导入弹窗 */}
            {showPasteImport && (
                <div className="absolute inset-0 z-40 bg-black/30 flex items-end" onClick={() => setShowPasteImport(false)}>
                    <div className="w-full bg-white rounded-t-3xl p-5" onClick={e => e.stopPropagation()} style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom))' }}>
                        <div className="font-bold text-slate-800 mb-1">粘贴简历文本</div>
                        <div className="text-xs text-slate-400 mb-3">确认前会先本地打码手机号/邮箱/身份证等敏感信息</div>
                        <textarea value={pasteText} onChange={e => setPasteText(e.target.value)} rows={8}
                            placeholder="把简历文本粘到这里…"
                            className="w-full bg-slate-100 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-sky-200 resize-none" />
                        <button onClick={handlePasteImport} className="w-full mt-3 py-3 rounded-xl bg-sky-500 text-white text-sm font-bold active:scale-[0.98] transition-transform">脱敏预览</button>
                    </div>
                </div>
            )}

            {/* 隐藏文件输入 + 脱敏预览 + 工作台设置 */}
            <input ref={fileInputRef} type="file" accept=".pdf,.docx,.txt,.md" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) handleResumeFile(f); }} />
            {pendingImport && renderImportOptions()}
            {resumePreview && renderRedactPreview()}
            {showJhSettings && renderSettingsModal()}

            {/* 隐私说明弹层（顶栏问号）：代号制 / 本地脱敏管线 / hrName 永不上云 / JD 脱敏截断 / 四档强度 */}
            {showPrivacyInfo && (
                <div className="absolute inset-0 z-50 flex items-center justify-center p-4"
                    style={{ background: 'rgba(15,23,42,0.35)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)' }}
                    onClick={() => setShowPrivacyInfo(false)}>
                    <div className="w-full max-w-md bg-white/90 rounded-3xl p-5 max-h-[85%] overflow-y-auto shadow-xl border border-white/60" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-2 mb-3">
                            <ShieldCheck className="w-5 h-5 text-emerald-500" weight="fill" />
                            <span className="font-bold text-slate-800">你的隐私怎么保护</span>
                            <button aria-label="关闭隐私说明" onClick={() => setShowPrivacyInfo(false)} className="ml-auto rounded-full p-2 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-sky-400 text-slate-400"><X className="w-4 h-4" /></button>
                        </div>
                        <div className="space-y-3 text-[12px] leading-relaxed text-slate-600">
                            <div>
                                <div className="font-bold text-slate-700 mb-0.5">① 代号制：真实公司名默认不发给 AI</div>
                                发给 AI 的是你设的代号（A厂/Z2 这种），真名、HR 名存在本机、不进提示词。⚠ 前提是你<b>给这家公司设过代号</b>；没登记、或在别处手写了真名，就保护不到。
                            </div>
                            <div>
                                <div className="font-bold text-slate-700 mb-0.5">② 本地脱敏管线（全离线）</div>
                                简历/对话/笔记发出前，手机号、邮箱、身份证、银行卡、住址按规则在本机打码，公司名拼音化用离线库、不联网。⚠ 它<b>靠规则匹配</b>：格式规整的基本能抓住，但混在自由文本里的真实姓名、未登记公司名<b>可能识别不全</b>。
                            </div>
                            <div>
                                <div className="font-bold text-slate-700 mb-0.5">③ 岗位字段与笔记：脱敏 + 截断后才注入</div>
                                JD、岗位笔记发给 AI 前先脱敏、只取摘要，不整段上云；「项目 / 地点 / 下一步」等短字段也会过一遍脱敏。⚠ 但仍<b>别在这些地方写真名</b>最保险。
                            </div>
                            <div>
                                <div className="font-bold text-slate-700 mb-0.5">④ 四档模糊强度（设置里可选）</div>
                                拼音首字母（隐私高、辨识中）→ 完整拼音缩写（辨识高、但可能被反推）→ 自定义 → 不脱敏。默认用拼音首字母+去重。
                            </div>
                            <div>
                                <div className="font-bold text-slate-700 mb-0.5">⑤ 做不到的地方（请知悉）</div>
                                脱敏是本机规则化处理，<b>不能保证 100%</b> 挡住所有敏感信息，尤其你手写进正文/字段的真名。<br />
                                内容一旦发给 AI，如何传输/存储/使用取决于你选的 <b>API 服务商</b>，本机无法管控。<br />
                                最稳做法：真名和隐私信息尽量<b>只用代号</b>，别写进字段和正文。
                            </div>
                            <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-100">
                                我们尽量让真名只留在本机，但<b>无法 100% 保证</b>——敏感信息请尽量只用代号。
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default JobHuntApp;
