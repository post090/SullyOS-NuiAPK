import {jobCalendar} from './jobActions';
import {classifyLLMOutput} from '../worker/amsg/src/classifier';
import JSZip from 'jszip';
import type {FullBackupData} from '../types';
import {writeV2Backup,assembleV2Backup} from './backupFormat';
import {beforeEach, expect, it, vi} from 'vitest';
import {DB,openDB} from './db';
import type {CharacterProfile, JobSession} from '../types';
import {applyJobDirectives,buildJobHuntPromptBlock} from './jobDirectives';
import {parseJobHuntCommands} from './jobHuntParser';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {isJobMaterial} from './jobInbox';
import {ChatPrompts} from './chatPrompts';

it('后台动作和编号不出现在通知正文', () => {
    const r = classifyLLMOutput('收到。[[JOB_SCOPE:main/1]][[JOB_UPDATE:A|title:系统策划|source:37]]');
    expect(r).toMatchObject({kind:'finish',cleanedText:'收到。',directives:[{type:'job_action'},{type:'job_action'}]});
});
const role = 'mentor';
const access = {enabled:true, collect:true, aiPerms:{...DEFAULT_JH_SETTINGS.aiPerms,posSalary:false},inject:DEFAULT_JH_SETTINGS.inject};
const apply = (raw: string, scope='main/1') => applyJobDirectives(parseJobHuntCommands(raw),role,undefined,scope);
const receive = (charId:string,content='岗位说明') => DB.saveMessage({role:'user',charId,type:'text',content},undefined,true);
beforeEach(async () => {
    const db = await openDB();
    const tx = db.transaction(['job_profile','job_positions','job_notes','job_sessions','messages'],'readwrite');
    for (const name of Array.from(tx.objectStoreNames)) tx.objectStore(name).clear();
    await DB.changeJobPlan('main',{role,access});
    vi.spyOn(DB,'getCharacter').mockImplementation(async id => ({id,jobHuntEnabled:true} as CharacterProfile));
    return () => { vi.restoreAllMocks(); };
});
it('只在委托单聊中为尚未归属的材料标号，普通聊天和其他场景不带编号',async () => {
    const a = await receive(role), b = await receive(role);
    await DB.saveMessage({role:'user',charId:role,type:'text',content:'晚安'});
    await apply('[[JOB_UPDATE:A司|title:系统策划|source:'+a+']]');
    const jobs = await buildJobHuntPromptBlock(role);
    expect(jobs!.sourceIds).toEqual(new Set([b]));
    const messages = await DB.getMessagesByCharId(role);
    const history = (jobSourceIds?: Set<number>) => JSON.stringify(ChatPrompts.buildMessageHistory(
        messages, 10, {id:role,name:'教练',jobHuntEnabled:true} as CharacterProfile, {name:'小云'} as any, [], undefined, {jobSourceIds}
    ).apiMessages);
    expect(history(jobs!.sourceIds).match(/待核对资料编号 \d+/g)).toEqual(['待核对资料编号 '+b]);
    expect(history()).not.toContain('资料编号');
});
it('先收件，逐份归属，岗位和资料同时写入；未授权角色、已删除原件和跨轮消息不能混入', async () => {
    expect(isJobMaterial('text','战斗策划二面')).toBe(true);
    expect(isJobMaterial('text','晚安')).toBe(false);
    const id = await receive(role), id2 = await receive(role);
    await receive('other');
    expect((await DB.getJobInbox('main')).map(row => row.message)).toEqual([id2,id]);
    const result = await apply('[[JOB_UPDATE:A司|title:系统策划|source:'+id+'|next:交作品]]');
    expect(result.rejected).toEqual([]);
    const [p] = await DB.getJobPositions();
    expect(p).toMatchObject({title:'系统策划',nextStep:'交作品',stage:'watching'});
    expect(await DB.getJobInbox('main')).toMatchObject([{message:id2},{message:id,position:p.id}]);
    await DB.deleteMessage(id2);
    expect((await apply('[[JOB_UPDATE:A司|title:测试|source:'+id2+']]')).rejected.length).toBe(1);
    expect(await DB.getJobPositions()).toHaveLength(1);
    const plans = await DB.changeJobPlan('main',{create:'春招'});
    expect(await DB.getJobInbox(plans.active)).toHaveLength(0);
    expect(await buildJobHuntPromptBlock(role)).toBeUndefined();
    expect((await apply('[[JOB_UPDATE:A司|title:战斗策划]]')).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toHaveLength(0);
});
it('同代号两份材料只问归属，按编号补充，改派和撤销不动转交前的原文', async () => {
    const a = await receive(role), b = await receive(role);
    const result = await apply('[[JOB_UPDATE:A司|title:系统策划|source:'+a+']][[JOB_UPDATE:A司|title:战斗策划|source:'+b+']]');
    expect(result.cards.length).toBe(2);
    const rows = await DB.getJobPositions();
    const target = rows.find(p => p.title === '战斗策划')!;
    expect((await apply('[[JOB_SET:A司|stage|面试]]')).rejected.join()).toContain('多个');
    expect((await apply('[[JOB_SET:@'+target.id+'|stage|面试]]')).rejected).toEqual([]);
    expect((await DB.getJobPositions()).filter(p => p.stage === 'interview').map(p=>p.title)).toEqual(['战斗策划']);
    const [receipt] = await DB.getJobInbox('main');
    await DB.assignJobSource(receipt,undefined,true);
    expect((await DB.getJobInbox('main'))[0].skipped).toBe(true);
    expect((await DB.getMessageById(b))?.content).toBe('岗位说明');
});
it('已关闭的读取与修改不经查阅、搜索、改写、撤回委托绕过', async () => {
    await apply('[[JOB_UPDATE:Z|title:策划]][[JOB_NOTE:note|测试|不能泄漏]]');
    await DB.changeJobPlan('main',{role,access:{...access,revision:1,inject:{...access.inject,positions:false,notes:false}}});
    const result = await apply('[[JOB_VIEW]][[JOB_SEARCH:策划]][[JOB_NOTE_READ:测试]][[JOB_DEL:Z]]','main/2');
    expect(result.toolResults.join()).not.toContain('不能泄漏');
    expect(result.toolResults.join()).not.toContain('Z ');
    expect(result.rejected.length).toBeGreaterThan(0);
    expect(await DB.getJobPositions()).toHaveLength(1);
    expect((await apply('[[JOB_UPDATE:Z|stage:面试]]')).cards).toHaveLength(0);
    await DB.changeJobPlan('main',{role,access:{...access,revision:2,enabled:false}});
    expect((await apply('[[JOB_VIEW]]','main/3')).toolResults).toHaveLength(0);
});

it('真实数据导出、打包、恢复后可切回归档并追到原消息', async () => {
    const id = await receive(role);
    await apply('[[JOB_UPDATE:A司|title:系统策划|source:'+id+']]');
    const plans = await DB.changeJobPlan('main',{create:'新计划'});
    const data = await DB.exportFullData();
    const zip = new JSZip();
    await writeV2Backup(zip, {messages:data.messages,jobPositions:data.jobPositions,jobProfiles:data.jobProfiles});
    const archive = await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'}));
    const manifest = JSON.parse(await archive.file('manifest.json')!.async('string'));
    const restored = await assembleV2Backup(archive,manifest);
    const db = await openDB();
    const tx = db.transaction(['job_profile','job_positions','messages'],'readwrite');
    for (const name of Array.from(tx.objectStoreNames)) tx.objectStore(name).clear();
    await DB.importFullData(restored as FullBackupData);
    expect((await DB.getJobPlans()).active).toBe(plans.active);
    await DB.changeJobPlan(plans.active,{activate:'main'});
    const [p] = await DB.getJobPositions();
    expect((await DB.getJobInbox('main'))[0]).toMatchObject({message:id,position:p.id});
    expect((await DB.getMessageById(id))?.content).toBe('岗位说明');
});

it('补选只接受当前角色可见的消息，有歧义的时间不会被改成另一日', async () => {
    const id = await DB.saveMessage({role:'user',charId:role,type:'text',content:'周四下午'});
    const other = await DB.saveMessage({role:'user',charId:'someone',type:'text',content:'别的对话'});
    await expect(DB.includeJobSources('main',role,[id,other])).rejects.toThrow();
    expect(await DB.getJobInbox('main')).toHaveLength(0);
    await DB.includeJobSources('main',role,[id]);
    const bad = await apply('[[JOB_UPDATE:A|title:测试|source:'+id+'|interview:2027-02-30 14:00]]');
    expect(bad.rejected).toHaveLength(1);
    expect(await DB.getJobPositions()).toHaveLength(0);
    const good = await apply('[[JOB_UPDATE:A|title:测试|source:'+id+'|interview:2027-02-25 14:00]]');
    expect(good.rejected).toEqual([]);
    const [p] = await DB.getJobPositions();
    expect(p.interviewAt).toBe(new Date(2027,1,25,14).getTime());
    const later = await receive(role);
    const conflict = await apply('[[JOB_UPDATE:@'+p.id+'|source:'+later+'|interview:2027-02-21 14:00]]');
    expect(conflict.rejected.join()).toContain('冲突');
    expect((await DB.getJobInbox('main'))[0].position).toBeUndefined();
});
it('新一轮首次委托不会自动开放历史计划，旧面板不能覆盖更新后的权限',async () => {
    const plans = await DB.changeJobPlan('main',{create:'新一轮'});
    const next = {role:'newcomer',access,legacyEnabled:false};
    await DB.changeJobPlan(plans.active,next);
    await expect(DB.changeJobPlan(plans.active,next)).rejects.toThrow();
    await DB.changeJobPlan(plans.active,{activate:'main'});
    expect(await buildJobHuntPromptBlock(next.role)).toBeUndefined();
});

it('跨资料多岗按来源成批提交和撤销，独立材料互不影响，重复发回不重复建岗',async () => {
    const a = await receive(role), b = await receive(role), c = await receive(role);
    const batch = '[[JOB_UPDATE:A|title:测试|source:'+a+']][[JOB_UPDATE:B|title:运营|source:'+b+']][[JOB_UPDATE:C|title:策划|source:'+a+','+b+']]';
    expect((await apply(batch)).cards).toHaveLength(3);
    expect((await apply(batch)).cards).toHaveLength(0);
    const receipts = await DB.getJobInbox('main');
    const rows = await DB.getJobPositions();
    expect(rows).toHaveLength(3);
    expect(receipts[1].additional).toEqual([rows.find(p=>p.code==='C')!.id]);
    expect(receipts[2].batch).toBe(receipts[1].batch);
    await DB.undoJobBatch(receipts[1]);
    expect(await DB.getJobPositions()).toHaveLength(0);
    const bad = await apply(batch.replace('title:运营','interview:日期不详')+'[[JOB_UPDATE:D|title:美术|source:'+c+']]');
    expect(bad.cards).toHaveLength(1);
    expect((await DB.getJobPositions()).map(p=>p.code)).toEqual(['D']);
    expect((await buildJobHuntPromptBlock(role))!.sourceIds).toEqual(new Set([a,b]));
});
it('撤销还原原岗位，后来的人工作业、其他资料和笔记受保护', async () => {
    await apply('[[JOB_UPDATE:Z|title:测试|next:等待]]');
    const [p] = await DB.getJobPositions();
    const id = await receive(role);
    const cmd = '[[JOB_UPDATE:@'+p.id+'|stage:面试|next:交作品|source:'+id+']][[JOB_UPDATE:B|title:运营|source:'+id+']]';
    await apply(cmd);
    const [source] = await DB.getJobInbox('main');
    await DB.undoJobBatch(source);
    expect(await DB.getJobPositions()).toEqual([p]);
    await apply(cmd);
    const [again] = await DB.getJobInbox('main');
    await expect(DB.undoJobBatch(source)).rejects.toThrow();
    const second = await receive(role);
    const [later] = await DB.getJobInbox('main');
    const created = again.additional![0];
    await DB.assignJobSource(later,[p.id,created]);
    await expect(DB.undoJobBatch(again)).rejects.toThrow();
    await DB.assignJobSource((await DB.getJobInbox('main'))[0],p.id);
    await DB.saveJobNote({id:'keep',positionIds:[created]} as any);
    await expect(DB.undoJobBatch(again)).rejects.toThrow();
    await DB.deleteJobNote('keep');
    const edited = {...p,updatedAt:p.updatedAt+2000,title:'人工修订'};
    await DB.saveJobPosition(edited);
    await expect(DB.undoJobBatch(again)).rejects.toThrow();
    expect(await DB.getJobPositions()).toContainEqual(edited);
    expect((await DB.getMessageById(second))?.content).toBe('岗位说明');
});

it('练习的迟到朗读和记忆沉淀保留新答案，过期回复、换轮和删除不能覆盖', async () => {
    const first: JobSession = {
        id:'p1', topic:'interview', title:'笔试', charId:role, createdAt:1, updatedAt:1,
        messages:[{role:'char',content:'第一题',ts:100}],
    };
    await DB.saveJobSession(first);
    const answer = {message:{role:'user', content:'我的回答', ts:101}, interview:undefined} as const;
    const next = await DB.updatePractice(first, answer);
    await DB.updatePractice(next, {synced:true});
    await Promise.all([
        DB.updatePractice(first, {index:0,voiceKey:'q1'}),
        DB.updatePractice(first, {synced:true}),
    ]);
    await expect(DB.updatePractice(first, answer)).rejects.toThrow();
    const after = await DB.updatePractice(next, {message:{role:'char',content:'第二题',ts:102}, interview:undefined});
    expect(after.messages.map(m=>m.content)).toEqual(['第一题','我的回答','第二题']);
    expect(after.messages[0].voiceKey).toBe('q1');
    expect(after.memorySyncedCount).toBe(2);
    const other = await DB.changeJobPlan('main',{create:'下轮'});
    await expect(DB.updatePractice(first, {synced:true})).rejects.toThrow();
    await DB.changeJobPlan(other.active,{activate:'main'});
    await DB.deleteJobSession(first.id);
    await expect(DB.updatePractice(first, {index:0,voiceKey:'q2'})).rejects.toThrow();
    expect(await DB.getJobSessions()).toHaveLength(0);
});

it('表达复盘补存只读已保存结果，换轮拒绝，重复补存不改人工内容',async () => {
    const id='practice';
    const note={id:'review1',kind:'analysis',sessionId:id,content:'已计算复盘',charId:role};
    await DB.saveJobSession({id,charId:role,topic:'interview',pendingReview:note} as any);
    const plans=await DB.changeJobPlan('main',{create:'春招'});
    await expect(DB.commitJobReview(id)).rejects.toThrow();
    await DB.changeJobPlan(plans.active,{activate:'main'});
    await Promise.all([DB.commitJobReview(id), DB.commitJobReview(id)]);
    expect(await DB.getJobNotes()).toEqual([{...note,planId:'main'}]);
    expect((await DB.getJobSessions())[0].pendingReview).toBeUndefined();
    await DB.saveJobNote({...note,content:'人工修订'} as any);
    await DB.commitJobReview(id);
    expect((await DB.getJobNotes())[0].content).toBe('人工修订');
});

it('建议不排期，明示截止需来源，改期不重复，已提交只保留面试，月历不含岗位详情', async () => {
    expect((await apply('[[JOB_UPDATE:X|title:策划|deadline:2027-01-01 10:00]]')).cards).toHaveLength(0);
    const id = await receive(role,'面试 2 月 20 日，招聘截止 1 月 15 日');
    const result = await apply('[[JOB_UPDATE:私人代号|title:系统策划|next:明天改简历|source:'+id+'|deadline:2027-01-15 17:00|interview:2027-02-20 13:00]]');
    expect(result.rejected).toEqual([]);
    const [p] = await DB.getJobPositions();
    const events = jobCalendar([p]);
    expect(events.map(e=>e.date).sort()).toEqual(['2027-01-15','2027-02-20']);
    expect(JSON.stringify(events)).not.toMatch(/私人代号|系统策划|简历/);
    const revised = {...p,submittedAt:1,interviewAt:new Date(2027,1,22,15).getTime()};
    expect(jobCalendar([revised]).map(e=>e.date)).toEqual(['2027-02-22']);
    expect(jobCalendar([{...revised,stage:'rejected'}])).toEqual([]);
});

it('新一轮只带选中的简历副本，删除副本不改原件，错误来源整轮回滚',async () => {
    const r={id:crypto.randomUUID(),name:'设计版',rawText:'测试',createdAt:1,sourceFormat:'txt' as const};
    await DB.saveJobResume(r);
    const next=await DB.changeJobPlan('main',{create:'新计划',resume:r.id});
    const [copy]=await DB.getJobResumes();
    expect(copy.id).not.toBe(r.id);
    expect(copy.rawText).toBe(r.rawText);
    expect(next.entries[0].roles).toEqual({});
    await DB.deleteJobResume(copy.id);
    await expect(DB.changeJobPlan(next.active,{create:'不可见',resume:r.id})).rejects.toThrow();
    expect((await DB.getJobPlans()).active).toBe(next.active);
    expect(await DB.getJobResumes('main')).toContainEqual({...r,planId:'main'});
});
