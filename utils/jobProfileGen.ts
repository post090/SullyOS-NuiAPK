import type { APIConfig, CharacterProfile, JobProfile, JobResume, JobPosition } from '../types';
import { resolveGlobalMainApi } from './apiSlots';
import { extractCompleteContent, safeFetchJson } from './safeApi';
import { MIN_FIXED_OUTPUT_TOKENS } from './outputLimit';
import { buildPositionPromptLine, maskJobText } from './jobDirectives';
import {textSections,groupBySize,jobPageSize} from './jobSections';
import { DB, openDB } from './db';
import type { JobHuntSettings } from './jobHuntSettings';
import type { JobPlan } from './jobPlans';

// ---------- 通用 ----------

const genId = (prefix: string, i: number) => `${prefix}-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;

/** 从模型输出里抠出 JSON（容忍 ```json 围栏 / 前后废话 / 尾逗号） */
function extractJson(raw: string): any {
    let text = String(raw || '').trim();
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) text = fence[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('简历解析：模型没返回 JSON');
    const slice = text.slice(start, end + 1);
    try { return JSON.parse(slice); }
    catch { return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')); }
}

async function callJsonLLM(apiConfig: APIConfig, system: string, user: string): Promise<any> {
    const data = await safeFetchJson(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', __sullyFixedOutputLimit: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiConfig.apiKey}` },
        body: JSON.stringify({
            model: apiConfig.model,
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
            temperature: 0.4, // 结构化解析求稳，不要发挥
            max_tokens: MIN_FIXED_OUTPUT_TOKENS,
        }),
    }, 0, 120_000, {appId:'job_hunt', appName:'上岸计划', purpose:'解析简历'});
    return extractJson(extractCompleteContent(data, true));
}


const RESUME_PARSE_SYSTEM = `你是资深求职顾问兼简历分析师。用户会给你一份【已脱敏】的简历文本：
- 公司名已被替换成代号（如 A厂、Z2），手机号/邮箱/身份证/真实姓名等已打码。
- 不要试图还原任何真实身份，也不要在输出里编造具体公司真名，代号原样保留即可。

请只输出一个 JSON 对象，不要任何解释文字或代码围栏，结构如下：
{
  "direction": "一句话概括这个人最适合的求职方向（岗位类型+层级），30字以内",
  "digest": "结构化 markdown 摘要，用 ### 教育 / ### 经历 / ### 项目 / ### 技能 四个小标题分段，每段精炼，总长 600 字以内",
  "strengths": ["竞争点，写清楚硬实力/亮点，3~6 条，每条一句话"],
  "gaps": {
    "strategy": ["求职策略层的改进建议，如方向聚焦/投递节奏/目标公司选择，1~4 条"],
    "resume": ["简历写法层的改进建议，如量化成果/技能排序/措辞，1~4 条"]
  }
}
只谈这份简历本身，基于事实分析，不要空泛套话。`;

/** AI 解析出来的原始草稿（清洗后） */
export interface ParsedProfileDraft {
    direction: string;
    digest: string;
    strengths: string[];
    gaps: { strategy: string[]; resume: string[] };
}

function normalizeDraft(raw: any): ParsedProfileDraft {
    const arr = (v: any): string[] =>
        Array.isArray(v) ? v.map(x => String(x ?? '').trim()).filter(Boolean).slice(0, 12) : [];
    return {
        direction: String(raw?.direction ?? '').trim().slice(0, 120),
        digest: String(raw?.digest ?? '').trim().slice(0, 4000),
        strengths: arr(raw?.strengths),
        gaps: {
            strategy: arr(raw?.gaps?.strategy),
            resume: arr(raw?.gaps?.resume),
        },
    };
}

/** 把 AI 草稿合并进现有档案：保留 user/char 条目，只替换 ai 条目 */
function mergeAiDraft(existing: JobProfile | null, draft: ParsedProfileDraft): JobProfile {
    const now = Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1);
    const base: JobProfile = existing || { id: 'main', direction: '', strengths: [], gaps: [], resumeDigest: '', updatedAt: now };

    // 保留用户手改 / 角色指令沉淀的条目，AI 重新解析不覆盖
    const keptStrengths = base.strengths.filter(s => s.source !== 'ai');
    const keptGaps = base.gaps.filter(g => g.source !== 'ai');

    const aiStrengths = draft.strengths.map((text, i) => ({ id: genId('str', i), text, source: 'ai' as const }));
    const aiGaps = [
        ...draft.gaps.strategy.map((text, i) => ({ id: genId('gap-s', i), text, kind: 'strategy' as const, source: 'ai' as const })),
        ...draft.gaps.resume.map((text, i) => ({ id: genId('gap-r', i), text, kind: 'resume' as const, source: 'ai' as const })),
    ];

    const autoDirection = !base.direction.trim() || !!base.autoDirection;
    return {
        id: 'main', autoDirection,
        direction: autoDirection ? draft.direction : base.direction.trim(),
        strengths: [...keptStrengths, ...aiStrengths],
        gaps: [...keptGaps, ...aiGaps],
        resumeDigest: draft.digest,
        updatedAt: now,
    };
}

function parseDraft(raw:any):ParsedProfileDraft{
    if (typeof raw?.digest !== 'string' || !raw.digest.trim() || !Array.isArray(raw.strengths) ||
        !Array.isArray(raw.gaps?.strategy) || !Array.isArray(raw.gaps?.resume)) {
        throw new Error('返回的简历分析不完整，原档案已保留');
    }
    return normalizeDraft(raw);
}

export async function readResumeSections(text:string,read:(system:string,input:string)=>Promise<any>) {
    const sections=textSections(text);
    const drafts:ParsedProfileDraft[]=[];
    for(const [i,part] of sections.entries()){
        const label=sections.length>1?'第 '+(i+1)+'/'+sections.length+' 段，仅提取本段的实际经历，缺少的章节不推断。':'';
        drafts.push(parseDraft(await read(RESUME_PARSE_SYSTEM,'简历文本（已脱敏）'+label+'\n\n'+part.text)));
    }
    let level=drafts;
    while(level.length>1){
        const groups=groupBySize(level,d=>d.digest.length+20,jobPageSize);
        const next:ParsedProfileDraft[]=[];
        for(const group of groups){
            if(group.length===1){next.push(group[0]);continue;}
            const material=group.map(d=>d.digest).join('\n\n');
            next.push(parseDraft(await read(RESUME_PARSE_SYSTEM,'依据以下按原文顺序排列的全部章节摘要综合评价。合并跨段的同一经历，保留出处，不能猜测。\n\n'+material)));
        }
        level=next;
    }
    return {draft:level[0],sections:sections.map(({start,end},i)=>({start,end,digest:drafts[i].digest}))};
}

export async function parseResumeIntoProfile(resume: JobResume, apiConfig: APIConfig): Promise<JobProfile> {
    const api = resolveGlobalMainApi(apiConfig);
    if (!api.baseUrl || !api.model) throw new Error('请先配置对话模型');
    const planId = resume.planId ?? 'main';
    const [positions, existing, plans, resumes] = await Promise.all([
        DB.getJobPositions(planId), DB.getJobProfile(planId), DB.getJobPlans(), DB.getJobResumes(planId),
    ]);
    if (plans.active !== planId || !resumes.some(r=>r.id===resume.id && r.rawText===resume.rawText)) {
        throw new Error('简历或计划已变更，请重新选择');
    }
    const safeText = maskJobText(resume.rawText, positions, false);
    if (!safeText.trim()) throw new Error('没有可读的简历正文');
    const {draft,sections}=await readResumeSections(safeText,async(system,input)=>{
        const current=await DB.getJobPlans();
        if(current.active!==planId)throw new Error('求职计划已切换，已停止解析');
        return callJsonLLM(api,system,input);
    });
    const merged = {...mergeAiDraft(existing,draft), planId, resumeId:resume.id};
    const db=await openDB();
    const tx=db.transaction(['job_profile','job_resumes'],'readwrite');
    return new Promise((resolve,reject)=>{
        tx.onabort=()=>reject(tx.error ?? new Error('简历、档案或计划已变化，未覆盖新内容'));
        tx.oncomplete=()=>resolve(merged);
        const profiles=tx.objectStore('job_profile'), files=tx.objectStore('job_resumes');
        const current=profiles.get('plans'), profile=profiles.get(planId), source=files.get(resume.id);
        source.onsuccess=()=>{
            const r=source.result;
            if ((current.result?.active ?? 'main')!==planId || profile.result?.updatedAt!==existing?.updatedAt
                || !r || (r.planId ?? 'main')!==planId || r.createdAt!==resume.createdAt || r.rawText!==resume.rawText) return tx.abort();
            profiles.put({...merged,id:planId});
            files.put({...r,digest:draft.digest,sections:sections.length>1?sections:undefined,
                sectionText:sections.length>1 && safeText!==r.rawText?safeText:undefined});
        };
    });
}

export function interviewMaterials(
    plan:JobPlan, settings:JobHuntSettings, char:CharacterProfile, positions:JobPosition[],
    profile:JobProfile|null, resumes:JobResume[], pos?:JobPosition, resumeId=pos?.submittedResumeId,
) {
    const access=plan.roles[char.id] ?? settings;
    const {inject,aiPerms}=access;
    const rows:string[]=[];
    const labels:string[]=[];
    if (pos && !inject.positions) throw new Error('当前角色未获准读取岗位');
    if (pos) {
        rows.push(buildPositionPromptLine(pos,positions,aiPerms.posSalary));
        labels.push('目标岗位');
    }
    const selected=resumeId ? resumes.find(r=>r.id===resumeId) : undefined;
    const matches=!resumeId || (!!selected && profile?.resumeId===resumeId);
    if (profile && settings.interviewInject.profile && inject.profile) {
        const visible=(s:{source:string})=>matches || s.source!=='ai';
        const details=[matches || !profile.autoDirection ? profile.direction : '', ...profile.strengths.filter(visible).map(s=>s.text), ...profile.gaps.filter(visible).map(s=>s.text)].filter(Boolean);
        if (details.length) { rows.push(...details); labels.push('竞争力档案'); }
    }
    if (settings.interviewInject.resumeDigest && inject.resume!=='none') {
        const digest=resumeId ? selected?.digest : profile?.resumeDigest;
        if (digest) { rows.push('简历摘要\n'+digest); labels.push(selected ? '投递版摘要' : '简历摘要'); }
        else if (resumeId) labels.push(selected ? '投递版未解析' : '投递版已删除');
    }
    return {text:maskJobText(rows.join('\n'),positions,aiPerms.posSalary),labels};
}
