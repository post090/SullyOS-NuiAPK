import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {CharacterProfile, Message} from '../types';
import {DB, openDB} from './db';
import {applyJobDirectives, buildJobHuntPromptBlock, checkJobTask} from './jobDirectives';
import {updateJobPage, type JobDocument} from './jobDocument';
import {documentReceipt} from './jobDocumentReceipt';
import {parseJobHuntCommands} from './jobHuntParser';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {currentSource, isJobMaterial, isPendingSource, prepareJobRetry, targets, type JobDelivery} from './jobInbox';
import {changeJobQueue, claimJobBatch, jobQueueSnapshot, jobRetryScope, pauseJobBatch, planJobBatch, readJobQueue, type JobRetry} from './jobQueue';
import {approveEdit, loadSuggestion} from './jobReview';

vi.mock('./analytics', () => ({trackEvent: vi.fn()}));
vi.mock('pdfjs-dist', () => ({getDocument: vi.fn(), GlobalWorkerOptions: {}}));

const role = 'mentor';
const scope = {plan: 'main', role, revision: 1};
const access = {
    enabled: true, collect: true, autoOrganize: true, inject: DEFAULT_JH_SETTINGS.inject,
    aiPerms: {...DEFAULT_JH_SETTINGS.aiPerms, posSalary: false},
};
const queue = () => readJobQueue(jobQueueSnapshot(role), role);
const inbox = () => DB.getJobInbox('main', role);
const source = async (id: number) => (await inbox()).find(row => row.message === id)!;

beforeEach(async () => {
    localStorage.clear();
    const db = await openDB();
    const tx = db.transaction(['job_profile', 'job_positions', 'job_notes', 'job_sessions', 'messages'], 'readwrite');
    for (const name of Array.from(tx.objectStoreNames)) tx.objectStore(name).clear();
    vi.stubGlobal('window', new EventTarget());
    vi.spyOn(DB, 'getCharacter').mockResolvedValue({id: role, jobHuntEnabled: true} as CharacterProfile);
    await DB.changeJobPlan('main', {role, access});
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
});

function receive(content: string, options: Partial<Pick<Message, 'type' | 'metadata' | 'replyTo'>> = {}, delivery: true | JobDelivery = true) {
    return DB.saveMessage({charId: role, role: 'user', type: 'text', content, ...options}, undefined, delivery);
}

async function claim(expected: number[]) {
    const rows = await inbox();
    const raw = jobQueueSnapshot(role)!;
    const q = readJobQueue(raw, role)!;
    expect(q.automatic).toEqual(expected);
    const batch = planJobBatch(q, rows);
    expect(batch).toEqual(expected);
    const valid = await prepareJobRetry(await openDB(), q, batch, true);
    expect(valid).toEqual(expected);
    const task = claimJobBatch(raw, q, valid, rows)!;
    await checkJobTask(task);
    const block = (await buildJobHuntPromptBlock(role, task))!;
    expect(block.sourceMessages.map(m => m.id)).toEqual(expected);
    return task;
}

function reply(task: JobRetry, ...commands: string[]) {
    return applyJobDirectives(parseJobHuntCommands(commands.join('\n')), role, undefined, jobRetryScope(task), task);
}

it('三次各收五份，分批归岗保留原件，改期后补到的旧通知不能改回日历', async () => {
    const db = await openDB();
    const pdf: JobDocument = {
        documentId: crypto.randomUUID(), name: '附件', format: 'pdf', pageCount: 2, failedPages: [], emptyPages: [2],
        rawText: '【第 1 页】\n岗位：配音',
        pages: [
            {page: 1, text: '岗位：配音', source: 'read', status: 'read'},
            {page: 2, text: '', source: 'empty', status: 'empty'},
        ],
    };
    expect(() => documentReceipt(pdf)).toThrow('没读到');
    const body = updateJobPage(pdf, 2, {status: 'skipped', text: ''});
    const screenshot = 'data:image/png;base64,AQ==';
    const image = {type: 'image' as const, metadata: {visionDescription: '招聘岗位：原画师'}};
    const invitation = '音效面试通知：2027-04-08 10:00';

    const multi = await receive('招聘岗位：场景设计、角色设计');
    const invite = await receive(invitation);
    const art = await receive(screenshot, image);
    const textOnly = await receive(body.rawText, {metadata: {jobDocument: true, jobReceipt: documentReceipt(body)}}, scope);
    const photo = await receive('data:image/png;base64,Ag==', {type: 'image', metadata: {visionDescription: '窗台上的猫'}});
    expect(await source(textOnly)).toMatchObject({receipt: {documentId: pdf.documentId, pages: ['read', 'skipped']}});
    const first = await claim([multi, invite, art]);

    const duplicate = await receive(screenshot, image);
    const forwarded = await receive(JSON.stringify({messages: [{type: 'text', content: '招聘岗位：编剧'}]}), {type: 'chat_forward'});
    const change = await receive('音效面试改期至 2027-04-12 14:00');
    const sendOnly = await receive('data:image/png;base64,Aw==', {type: 'image', metadata: {visionDescription: '岗位：美术主管'}}, scope);
    const posting = '招聘岗位：交互设计';
    const design = await receive(posting);
    expect(queue()?.processing).toEqual([multi, invite, art]);
    expect(await source(duplicate)).toMatchObject({duplicateOf: art});
    const result = await reply(first,
        `[[JOB_UPDATE:甲|title:场景设计|source:${multi}]]`,
        `[[JOB_UPDATE:甲|title:角色设计|source:${multi}]]`,
        `[[JOB_UPDATE:乙|title:音效|source:${invite}|interview:2027-04-08 10:00]]`,
        `[[JOB_UPDATE:丙|title:原画师|source:${art}]]`);
    expect(result.rejected).toEqual([]);
    const positions = await DB.getJobPositions();
    expect(positions).toHaveLength(4);
    const sound = positions.find(p => p.title === '音效')!;
    const pair = positions.filter(p => p.code === '甲');
    expect(pair.map(p => p.title).sort()).toEqual(['场景设计', '角色设计']);
    const shared = await source(multi);
    expect(new Set(targets(shared))).toEqual(new Set(pair.map(p => p.id)));
    expect(shared.evidence).toHaveLength(2);
    for (const p of pair) expect(shared.evidence).toContainEqual({position: p.id, updatedAt: p.updatedAt, fields: ['code', 'title', 'stage']});
    expect(queue()?.messages).toEqual([forwarded, change, design]);
    const second = await claim([forwarded, change, design]);
    const updated = await reply(second,
        `[[JOB_UPDATE:丁|title:编剧|source:${forwarded}]]`,
        `[[JOB_UPDATE:@${sound.id}|source:${change}|interview:2027-04-12 14:00]]`,
        `[[JOB_UPDATE:戊|title:交互设计|source:${design}]]`);
    expect(updated.rejected).toEqual([]);
    const proposal = await loadSuggestion(db, await source(change));
    if (proposal.kind !== 'edit') throw new Error('应为改期建议');
    await approveEdit(db, proposal, sound, ['interviewAt']);
    const interview = async () => (await DB.getJobPositions()).find(p => p.id === sound.id)!;
    expect((await interview()).interviewAt).toBe(new Date(2027, 3, 12, 14).getTime());
    expect((await source(change)).evidence).toMatchObject([{position: sound.id, fields: ['interviewAt']}]);

    const old = await receive('转存旧版面试通知：音效 2027-04-08 10:00');
    const extra = '补充：请带两份样张';
    expect(isJobMaterial('text', extra)).toBe(false);
    expect(isJobMaterial('text', extra, {role:'user',type:'text',content:posting})).toBe(true);
    const supplement = await receive(extra, {replyTo: {id: design, name: '我', content: posting}});
    const motion = await receive('招聘岗位：动画师');
    const broken = await receive(JSON.stringify({messages: [{type: 'image', content: ''}]}), {type: 'chat_forward'});
    const ui = await receive('岗位：界面设计');
    const rows = await inbox();
    expect(rows).toHaveLength(15);
    expect(await source(broken)).toMatchObject({blocked: 'incomplete', issue: expect.stringContaining('缺少原图')});
    expect(await source(supplement)).toMatchObject({replyTo: design});
    const designer = (await DB.getJobPositions()).find(p => p.title === '交互设计')!;
    expect(targets(await source(design))).toEqual([designer.id]);
    for (const id of [textOnly, sendOnly, photo]) expect(isPendingSource(await source(id))).toBe(true);
    const received = () => DB.getMessagesByCharId(role).then(messages=>messages.filter(m=>m.role==='user'));
    const originals = await received();
    expect(originals).toHaveLength(15);
    for (const row of rows) expect(currentSource(row, originals.find(m => m.id === row.message))).toBe(true);
    const third = await claim([old, supplement, motion, ui]);
    const last = await reply(third,
        `[[JOB_UPDATE:@${sound.id}|source:${old}|interview:2027-04-08 10:00]]`,
        `[[JOB_UPDATE:@${designer.id}|source:${supplement}|next:带两份样张]]`,
        `[[JOB_UPDATE:己|title:动画师|source:${motion}]]`,
        `[[JOB_UPDATE:庚|title:界面设计|source:${ui}]]`);
    expect(last.rejected).toEqual([]);
    expect((await source(old)).review).toBeTruthy();
    expect((await interview()).interviewAt).toBe(new Date(2027, 3, 12, 14).getTime());
    expect((await source(supplement)).evidence).toMatchObject([{position: designer.id, fields: ['nextStep']}]);
    const final = await DB.getJobPositions();
    expect(final).toHaveLength(8);
    expect(final.find(p => p.id === designer.id)?.nextStep).toBe('带两份样张');
    expect(queue()).toBeUndefined();
    expect(await received()).toEqual(originals);
    const receipts = (await DB.getMessagesByCharId(role)).filter(m=>m.type==='job_card');
    expect(receipts).toHaveLength(3);
    expect(receipts.at(-1)?.metadata?.jobCards).toEqual(last.cards);
});

it('手工核对改期后撤销，换轮拒收旧委托，不丢上一轮原件和岗位', async () => {
    const invite = await receive('面试通知：剪辑 2027-05-01 10:00');
    await reply(await claim([invite]), `[[JOB_UPDATE:甲|title:剪辑|source:${invite}|interview:2027-05-01 10:00]]`);
    const [before] = await DB.getJobPositions();
    const change = await receive('剪辑面试改期至 2027-05-02 11:00');
    await reply(await claim([change]), `[[JOB_UPDATE:@${before.id}|source:${change}|interview:2027-05-02 11:00]]`);
    const db = await openDB();
    const proposal = await loadSuggestion(db, await source(change));
    if (proposal.kind !== 'edit') throw new Error('应为改期建议');
    await approveEdit(db, proposal, before, ['interviewAt']);
    expect((await DB.getJobPositions())[0].interviewAt).toBe(new Date(2027, 4, 2, 11).getTime());
    await DB.undoJobBatch(await source(change));
    expect(await DB.getJobPositions()).toEqual([before]);
    expect(isPendingSource(await source(change))).toBe(true);
    expect((await source(change)).evidence).toBeUndefined();
    const pending = await receive('岗位：摄影');
    const task = await claim([pending]);
    const archived = await inbox();
    const next = await DB.changeJobPlan('main', {create: '新一轮'});
    await DB.changeJobPlan(next.active, {role, access});
    expect(queue()).toBeUndefined();
    await expect(checkJobTask(task)).rejects.toThrow();
    expect((await reply(task, `[[JOB_UPDATE:乙|title:摄影|source:${pending}]]`)).cards).toEqual([]);
    expect(await DB.getJobInbox(next.active)).toEqual([]);
    expect(await DB.getJobPositions()).toEqual([]);
    expect(await inbox()).toEqual(archived);
    expect(await DB.getJobPositions('main')).toEqual([before]);
    expect((await DB.getMessageById(invite))?.content).toBe('面试通知：剪辑 2027-05-01 10:00');
});

it('费用未确认时新件不重启请求，撤销字段授权只收件，迟到回执不能写入', async () => {
    const id = await receive('招聘岗位：灯光师');
    const task = await claim([id]);
    pauseJobBatch(queue()!, '费用未确认');
    const next = await receive('岗位：录音师');
    expect(queue()).toMatchObject({paused: true, problem: '费用未确认', messages: [id, next]});
    expect(claimJobBatch(jobQueueSnapshot(role)!, queue()!, [id, next], await inbox())).toBeUndefined();
    changeJobQueue(queue()!, 'continue');
    const resumed = await claim([id, next]);
    expect(resumed.attempt).not.toBe(task.attempt);
    await expect(checkJobTask(task)).rejects.toThrow();
    await DB.changeJobPlan('main', {role, access: {...access, revision: 1, aiPerms: {...access.aiPerms, posFields: false}}});
    const later = await receive('岗位：作曲');
    expect(queue()).toBeUndefined();
    await expect(checkJobTask(resumed)).rejects.toThrow();
    expect((await reply(resumed, `[[JOB_UPDATE:甲|title:灯光师|source:${id}]]`)).cards).toEqual([]);
    expect((await inbox()).filter(isPendingSource).map(r => r.message)).toEqual([later, next, id]);
    expect(await DB.getJobPositions()).toEqual([]);
});
