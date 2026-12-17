import {jobCalendar,jobEvents,jobAgenda,nextInterviewTs,waitingDays,finishAction} from './jobActions';
import {canMentionJobs,claimJobCheckIn,nextJobCheckIn} from './jobCheckIn';
import type {JobPosition} from '../types';
import {classifyLLMOutput} from '../worker/amsg/src/classifier';
import JSZip from 'jszip';
import type {FullBackupData} from '../types';
import {writeV2Backup,assembleV2Backup} from './backupFormat';
import {beforeEach, expect, it, vi} from 'vitest';
import {DB,openDB} from './db';
import type {CharacterProfile, JobSession} from '../types';
import {applyJobDirectives,buildJobHuntPromptBlock,buildPositionPromptLine} from './jobDirectives';
import {parseJobHuntCommands} from './jobHuntParser';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {isJobMaterial,manualJobEdit,nextJobBatch,prepareJobRetry,useEditedSource} from './jobInbox';
import {approveEdit,commitMove,dismissSuggestion,loadSuggestion,previewMove} from './jobReview';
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
    expect(conflict.rejected).toEqual([]);
    expect(conflict.awaiting?.join()).toContain('冲突');
    expect((await DB.getJobInbox('main'))[0].position).toBeUndefined();
});
it('错误轮次、缺时分、无效状态和不存在的日期不改约定或生成错误事件',async()=>{
    await apply('[[JOB_UPDATE:A|title:项目助理]][[JOB_INTERVIEW:A|2028-05-01 09:00]][[JOB_ROUND:A|第1轮|interview|scheduled|2028-05-01 09:00]]');
    const [p] = await DB.getJobPositions();
    expect(p.rounds).toHaveLength(1);
    const result = await apply('[[JOB_ROUND:A|1|面试|通过|2028-04-31 09:00]][[JOB_ROUND:A|1..0|笔试|通过]][[JOB_ROUND:A|2|笔试|好像可以]][[JOB_INTERVIEW:A|2028-05-02]][[JOB_INTERVIEW:A|2028-04-31 16:00]]');
    expect(result.rejected).toHaveLength(5);
    expect(result.cards).toEqual([]);
    expect(await DB.getJobPositions()).toEqual([p]);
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
    await DB.deleteJobResume(copy,0);
    await expect(DB.changeJobPlan(next.active,{create:'不可见',resume:r.id})).rejects.toThrow();
    expect((await DB.getJobPlans()).active).toBe(next.active);
    expect(await DB.getJobResumes('main')).toContainEqual({...r,planId:'main'});
});

const command = {plan:'main',role,revision:1};
it('相同正文重发只归一次，短回复和其他角色独立，重复件可明确单列',async()=>{
    const doc = '系统策划岗位在本月招收三名应届生，面试需要准备作品和原型';
    const a=await receive(role,doc), b=await receive(role,doc);
    await DB.changeJobPlan('main',{role:'second',access});
    const c=await receive('second',doc);
    const d=await receive(role),e=await receive(role);
    const rows=await DB.getJobInbox('main');
    expect(rows.filter(row=>row.duplicateOf)).toMatchObject([{message:b,duplicateOf:a}]);
    expect((await buildJobHuntPromptBlock(role))!.sourceIds).toEqual(new Set([a,d,e]));
    expect((await buildJobHuntPromptBlock('second'))!.sourceIds).toEqual(new Set([c]));
    expect((await apply('[[JOB_UPDATE:A|title:甲|source:'+b+']]')).cards).toHaveLength(0);
    await DB.assignJobSource(rows.find(row=>row.message===b)!,[]);
    expect((await buildJobHuntPromptBlock(role))!.sourceIds.has(b)).toBe(true);
    const next=await DB.changeJobPlan('main',{create:'另一轮'});
    await DB.changeJobPlan(next.active,{role,access});
    const f=await receive(role,doc);
    expect((await buildJobHuntPromptBlock(role))!.sourceIds).toEqual(new Set([f]));
});

it('任务只处理明确选中的资料，遗漏和看不清各留原因，多余改写无效',async()=>{
    const a=await receive(role,'待办：策划'),b=await receive(role,'面试'),c=await receive(role,'岗位'),d=await receive(role,'招聘');
    const task={...command,kind:'retry' as const,messages:[a,b,c]};
    const scope='main/1/retry/'+task.messages.join(',');
    const documents=await buildJobHuntPromptBlock(role,task);
    expect(documents!.sourceIds).toEqual(new Set([a,b,c]));
    expect(documents!.sourceMessages.map(m=>m.id)).toEqual([a,b,c]);
    const history=ChatPrompts.buildMessageHistory(await DB.getMessagesByCharId(role),1,{id:role} as CharacterProfile,{name:'测试'} as any,[],undefined,
        {jobSourceIds:documents!.sourceIds,jobMaterials:documents!.sourceMessages});
    const output=JSON.stringify(history.apiMessages);
    expect(output.match(/待核对资料编号 \d+/g)).toHaveLength(3);
    expect(output.match(/待办：策划/g)).toHaveLength(1);
    const parsed=parseJobHuntCommands('[[JOB_UPDATE:A|title:策划|source:#'+a+'|next:准备作品]]'
        +'[[JOB_UPDATE:?|source:'+b+'|check:unreadable]]'
        +'[[JOB_UPDATE:D|title:不能登记|source:'+d+']][[JOB_SET:A|stage|面试]][[JOB_VIEW]]');
    const result=await applyJobDirectives(parsed,role,undefined,scope,task);
    expect(result.cards).toHaveLength(1);
    expect(result.toolResults).toEqual([]);
    const [p]=await DB.getJobPositions();
    expect(p.stage).toBe('watching');
    const rows=await DB.getJobInbox('main');
    expect(rows[0].issue).toBeUndefined();
    expect(rows[1].issue).toContain('没有整理结果');
    expect(rows[2].issue).toContain('没有读到');
    expect(rows[3].evidence).toEqual([{position:p.id,updatedAt:p.updatedAt,fields:['code','title','stage','nextStep']}]);
    expect((await applyJobDirectives(parsed,role,undefined,'main/1',task)).cards).toHaveLength(0);
    expect((await DB.getJobInbox('main'))[1].issue).toContain('未收到对应');
    expect((await applyJobDirectives(parsed,role,undefined,scope)).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toHaveLength(1);
});

it('单题陪练不带本机字段或其它岗位，不写岗位，过期委托不发送',async()=>{
    await apply('[[JOB_UPDATE:A|title:技术美术]][[JOB_UPDATE:B|title:无关岗位]]');
    const p=(await DB.getJobPositions()).find(row=>row.code==='A')!;
    await DB.saveJobPosition({...p,companyNameLocal:'真名',salary:'薪资机密',hrName:'HR真名',jd:'真名招人'});
    const task={...command,kind:'practice' as const,position:p.id};
    const {prompt}=(await buildJobHuntPromptBlock(role,task))!;
    expect(prompt).toContain('技术美术');
    expect(prompt).not.toMatch(/真名|薪资机密|无关岗位/);
    const edit=parseJobHuntCommands('[[JOB_SET:A|title|错误]]');
    expect((await applyJobDirectives(edit,role,undefined,'main/1',task)).cards).toHaveLength(0);
    const msg={charId:role,type:'text' as const,role:'user' as const,content:'练一题'};
    await DB.saveMessage(msg,undefined,{...command,command:true});
    expect(await DB.getJobInbox('main')).toHaveLength(0);
    await DB.changeJobPlan('main',{role,access:{...access,revision:1,enabled:false}});
    await expect(DB.saveMessage(msg,undefined,command)).rejects.toThrow('委托已变化');
    await expect(buildJobHuntPromptBlock(role,task)).rejects.toThrow('委托');
    expect(await DB.getMessagesByCharId(role)).toHaveLength(1);
});

it('编辑过的原消息不按旧内容入岗，旧资料重整不跨角色或消息可见范围',async()=>{
    const id=await receive(role,'岗位信息');
    await DB.updateMessage(id,'修订内容');
    const task={...command,kind:'retry' as const,messages:[id]};
    await expect(buildJobHuntPromptBlock(role,task)).rejects.toThrow('修改');
    await expect(buildJobHuntPromptBlock('other',task)).rejects.toThrow('委托');
    expect((await apply('[[JOB_UPDATE:A|title:美术|source:'+id+']]')).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toHaveLength(0);
});

it('资料入岗后的空字段经真实压缩包恢复仍能撤销，回到变动前',async()=>{
    await apply('[[JOB_UPDATE:Z|title:音效]]');
    const [before]=await DB.getJobPositions();
    const id=await receive(role);
    await apply('[[JOB_UPDATE:@'+before.id+'|next:交作品|source:'+id+'|deadline:2027-01-20 14:00]]');
    const data=await DB.exportFullData(), zip=new JSZip();
    await writeV2Backup(zip,{messages:data.messages,jobPositions:data.jobPositions,jobProfiles:data.jobProfiles});
    const archive=await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'}));
    const manifest=JSON.parse(await archive.file('manifest.json')!.async('string'));
    const restored=await assembleV2Backup(archive,manifest);
    const db=await openDB();
    const tx=db.transaction(['job_profile','job_positions','messages'],'readwrite');
    for(const name of Array.from(tx.objectStoreNames)) tx.objectStore(name).clear();
    await DB.importFullData(restored as FullBackupData);
    const [source]=await DB.getJobInbox('main');
    expect((await DB.getJobPositions())[0].nextStep).toBe('交作品');
    await DB.undoJobBatch(source);
    expect(await DB.getJobPositions()).toEqual([before]);
});

it('即时对话收件范围只随本机当前请求保存和清除',async()=>{
    const {setInstantChatPending,getInstantChatPending,clearInstantChatPending}=await import('./instantChatPending');
    const task={...command,kind:'retry' as const,messages:[1,2]};
    setInstantChatPending(role,'one',1,'教练',task);
    expect(getInstantChatPending(role)?.jobTask).toEqual(task);
    setInstantChatPending(role,'two',2,'教练');
    expect(getInstantChatPending(role)?.jobTask).toBeUndefined();
    clearInstantChatPending(role);
    expect(getInstantChatPending(role)).toBeNull();
});

it('批量改阶段和删除整批校验，保护后来的人工作业及用户清空的字段',async()=>{
    await apply('[[JOB_UPDATE:A|title:第一岗|next:旧值]][[JOB_UPDATE:B|title:第二岗]]');
    const rows=await DB.getJobPositions();
    const a=rows.find(r=>r.code==='A')!;
    const edited=manualJobEdit({...a,nextStep:undefined},a);
    await DB.saveJobPosition(edited,{expectedUpdatedAt:a.updatedAt});
    await expect(DB.changeJobPositions('main',rows,'interview')).rejects.toThrow();
    await expect(DB.changeJobPositions('main',rows,'delete')).rejects.toThrow();
    const current=await DB.getJobPositions();
    expect(current).toHaveLength(2);
    expect(current.every(p=>p.stage==='watching')).toBe(true);
    expect((await apply('[[JOB_SET:A|next|覆盖]]')).cards).toHaveLength(0);
    await DB.changeJobPositions('main',current,'interview');
    const moved=await DB.getJobPositions();
    await DB.changeJobPositions('main',moved,'interview');
    expect(moved.every(p=>p.stage==='interview' && p.timeline.length===2 && p.manualFields?.includes('stage'))).toBe(true);
    expect(await DB.getJobPositions()).toEqual(moved);
    await DB.changeJobPositions('main',moved,'delete');
    expect(await DB.getJobPositions()).toHaveLength(0);
});

it('改期与手写待办冲突，可逐项核对，确认后旧日历撤下，撤销恢复改期前内容',async()=>{
    const db=await openDB(), a=await receive(role);
    await apply('[[JOB_UPDATE:A|title:音效|source:'+a+'|interview:2027-01-01 13:00]]');
    const [first]=await DB.getJobPositions();
    const old=manualJobEdit({...first,nextStep:'要带纸质简历'},first);
    await DB.saveJobPosition(old);
    const b=await receive(role), c=await receive(role);
    const update='[[JOB_UPDATE:@'+old.id+'|source:'+b+','+c+'|next:不用准备|interview:2027-01-02 10:00]]';
    const res=await apply(update);
    expect(res.cards).toHaveLength(0);
    const rows=await DB.getJobInbox('main');
    expect(rows[0].review).toBeTruthy();
    expect(rows[1].review).toBe(rows[0].review);
    expect(await DB.getJobPositions()).toEqual([old]);
    const p=await loadSuggestion(db,rows[0]);
    if(p.kind!=='edit') throw new Error('应是改期');
    expect(p.changes).toEqual({interviewAt:new Date(2027,0,2,10).getTime(),nextStep:'不用准备'});
    await expect(DB.assignJobSource(rows[0],old.id)).rejects.toThrow();
    expect((await apply(update)).cards).toHaveLength(0);
    expect((await buildJobHuntPromptBlock(role))!.sourceIds).toEqual(new Set());
    await approveEdit(db,p,old,['interviewAt']);
    const [updated]=await DB.getJobPositions();
    expect(updated.nextStep).toBe('要带纸质简历');
    expect(jobCalendar([updated]).map(e=>e.date)).toEqual(['2027-01-02']);
    const [after]=await DB.getJobInbox('main');
    expect(after.review).toBeUndefined();
    expect(after.evidence![0].fields).toEqual(['interviewAt']);
    await expect(approveEdit(db,p,old,['nextStep'])).rejects.toThrow();
    await DB.undoJobBatch(after);
    expect(await DB.getJobPositions()).toEqual([old]);
});

it('换轮、改授权或后写入内容均拦下旧审批，退回后可重整',async()=>{
    const db=await openDB(), a=await receive(role);
    await apply('[[JOB_UPDATE:Z|source:'+a+'|title:美术|location:北京]]');
    const [before]=await DB.getJobPositions();
    const b=await receive(role);
    await apply('[[JOB_UPDATE:@'+before.id+'|location:上海|source:'+b+']]');
    const [row]=await DB.getJobInbox('main');
    const p=await loadSuggestion(db,row);
    if(p.kind!=='edit') throw new Error('应是修改');
    await DB.changeJobPlan('main',{role,access:{...access,revision:1,collect:false}});
    await expect(approveEdit(db,p,before,['location'])).rejects.toThrow();
    expect(await DB.getJobPositions()).toEqual([before]);
    const other=await DB.changeJobPlan('main',{create:'另一轮'});
    await expect(dismissSuggestion(db,p)).rejects.toThrow();
    await DB.changeJobPlan(other.active,{activate:'main'});
    await dismissSuggestion(db,p);
    expect((await DB.getJobInbox('main'))[0].review).toBeUndefined();
    await expect(dismissSuggestion(db,p)).rejects.toThrow();
});

it('一句话改归只提建议，允许带走明确的下一步和选中练习，不改手动笔记或另一岗位',async()=>{
    await apply('[[JOB_UPDATE:B|title:角色原画]][[JOB_UPDATE:C|title:场景]]');
    const db=await openDB(), a=await receive(role);
    await apply('[[JOB_UPDATE:A|source:'+a+'|title:美术|next:带作品|deadline:2027-03-01 13:00]]');
    const rows=await DB.getJobPositions();
    const [from,to,third]=['A','B','C'].map(code=>rows.find(p=>p.code===code)!);
    const session:JobSession={id:'s',charId:role,title:'已练过',topic:'interview',positionId:from.id,messages:[],
        createdAt:11,updatedAt:11,practiceTarget:{kind:'position',positionId:from.id}};
    await DB.saveJobSession(session);
    const note={id:'n',title:'笔记',content:'面试记录',positionId:from.id,charId:role,kind:'eval' as const,createdAt:1};
    await DB.saveJobNote(note);
    await DB.saveJobNote({...note,id:'custom',positionIds:[from.id,third.id]});
    expect((await buildJobHuntPromptBlock(role))!.prompt).toContain('#'+a+' 对应 @'+from.id);
    const move='[[JOB_UPDATE:@'+to.id+'|move:@'+from.id+'|source:'+a+']]';
    expect((await apply(move)).cards).toHaveLength(0);
    const [row]=await DB.getJobInbox('main');
    expect(row.position).toBe(from.id);
    expect((await loadSuggestion(db,row))).toMatchObject({kind:'move',position:to.id,from:from.id});
    const preview=await previewMove(db,row,from,to);
    expect(preview.available).toEqual(['nextStep','deadlineAt']);
    expect(preview.notes.map(n=>n.id)).toEqual(['n']);
    expect(preview.sessions.map(s=>s.id)).toEqual(['s']);
    await commitMove(db,preview,{fields:['nextStep'],notes:['n'],sessions:['s']});
    const [after]=await DB.getJobInbox('main');
    expect(after.position).toBe(to.id);
    expect(after.review).toBeUndefined();
    expect(after.batch).toBeUndefined();
    const next=await DB.getJobPositions();
    expect(next).toContainEqual(third);
    expect(next.find(p=>p.id===from.id)?.deadlineAt).toBe(from.deadlineAt);
    expect(next.find(p=>p.id===from.id)?.nextStep).toBeUndefined();
    expect(next.find(p=>p.id===to.id)?.nextStep).toBe('带作品');
    expect((await DB.getJobSessions())[0]).toMatchObject({positionId:to.id,practiceTarget:{positionId:to.id}});
    expect((await DB.getJobNotes()).find(n=>n.id==='n')?.positionId).toBe(to.id);
    expect((await DB.getJobNotes()).find(n=>n.id==='custom')?.positionIds).toEqual([from.id,third.id]);
    await expect(commitMove(db,preview,{fields:[],notes:[],sessions:[]})).rejects.toThrow();
});

it('改归预览后练习有新回答则整批不动，目标已有安排时不挪用，另一个来源保留',async()=>{
    await apply('[[JOB_UPDATE:B|title:动画|next:吃饭]]');
    const db=await openDB(), a=await receive(role);
    await apply('[[JOB_UPDATE:A|source:'+a+'|title:UI|next:改作品]]'
        +'[[JOB_UPDATE:C|title:交互|source:'+a+']]');
    const rows=await DB.getJobPositions(),[source]=await DB.getJobInbox('main');
    const [from,to,third]=['A','B','C'].map(code=>rows.find(p=>p.code===code)!);
    const s:JobSession={id:'q',charId:role,positionId:from.id,topic:'interview',title:'答题',createdAt:1,updatedAt:1,messages:[]};
    await DB.saveJobSession(s);
    const preview=await previewMove(db,source,from,to);
    expect(preview.available).toEqual([]);
    await DB.updatePractice(s,{message:{role:'user',content:'新答案',ts:2},interview:undefined});
    await expect(commitMove(db,preview,{fields:[],notes:[],sessions:['q']})).rejects.toThrow();
    expect(await DB.getJobInbox('main')).toEqual([source]);
    expect(await DB.getJobPositions()).toEqual(rows);
    await commitMove(db,preview,{fields:[],notes:[],sessions:[]});
    expect((await DB.getJobInbox('main'))[0]).toMatchObject({position:to.id,additional:[third.id]});
    expect((await DB.getJobSessions())[0].positionId).toBe(from.id);
});

it('原件有改动、删除、转发含附件分别处理，有效部分继续，确认新版时再核对一次',async()=>{
    const db=await openDB(), good=await receive(role,'真的还在'),changed=await receive(role,'之前'),gone=await receive(role,'没了');
    const forward=await DB.saveMessage({role:'user',charId:role,type:'chat_forward',content:JSON.stringify({messages:[{type:'image',content:'图片'}]})},undefined,true);
    await DB.updateMessage(changed,'第一次编辑');
    await DB.deleteMessage(gone);
    expect(await prepareJobRetry(db,command,[good,changed,gone,forward])).toEqual([good]);
    const rows=await DB.getJobInbox('main');
    expect(rows.map(r=>r.blocked)).toEqual(['incomplete','missing','changed',undefined]);
    const first=await DB.getMessageById(changed);
    await DB.updateMessage(changed,'第二次编辑');
    await expect(useEditedSource(db,rows[2],first!)).rejects.toThrow();
    await useEditedSource(db,rows[2],(await DB.getMessageById(changed))!);
    expect(await prepareJobRetry(db,command,[changed,good])).toEqual([changed,good]);
    expect((await apply('[[JOB_UPDATE:A|title:音效|source:'+forward+']]')).cards).toHaveLength(0);
    expect((await apply('[[JOB_UPDATE:A|title:音效|source:'+changed+']]')).cards).toHaveLength(1);
    expect((await apply('[[JOB_UPDATE:B|title:美术|source:'+gone+']]')).cards).toHaveLength(0);
});

it('一次主动重整控制正文、图片和件数，未选的留在下一批',async()=>{
    const a=await receive(role,'岗'.repeat(15999)), b=await receive(role,'位'.repeat(15999)), c=await receive(role);
    const rows=(await DB.getJobInbox('main')).reverse();
    expect(nextJobBatch(rows)).toEqual([a]);
    expect(nextJobBatch(rows.slice(1))).toEqual([b,c]);
    expect(nextJobBatch(Array(30).fill(rows[2]))).toHaveLength(12);
    expect(nextJobBatch(Array(30).fill({...rows[2],kind:'image'}))).toHaveLength(8);
});

it('笔试与面试共用排程，已结束的同一时间不复活，建议和已提交截止不再提醒',async()=>{
    const now=new Date(2027,0,31,20).getTime(), at=now+86400000;
    const row:JobPosition={id:'pos',code:'J',charId:role,title:'策划',timeline:[],createdAt:1,updatedAt:1,stage:'applied',
        interviewAt:at,deadlineAt:now+30000,submittedAt:1,rounds:[
            {id:'first',index:1,status:'passed',kind:'interview',at},
            {id:'written',index:1,status:'scheduled',kind:'written',at:now+3600000},
        ]};
    expect(nextInterviewTs(row,now)).toBeNull();
    expect(jobEvents(row)).toEqual([{label:'笔试',kind:'written',at:now+3600000,round:'written'}]);
    expect(jobCalendar([row]).map(e=>e.title)).toEqual(['21:00 笔试']);
    const done=finishAction(row,now+3700000);
    expect(jobCalendar([done])).toHaveLength(0);
    expect(waitingDays(done,new Date(2027,1,1,0,1).getTime())).toBe(2);
    const open={...row,stage:'watching' as const,submittedAt:undefined,interviewAt:undefined,rounds:[]};
    const sent=finishAction(open,now);
    expect(sent.stage).toBe('applied');
    expect(sent.submittedAt).toBe(now);
    expect(jobCalendar([sent])).toHaveLength(0);
    const simple={...sent,nextStep:'自制作品集'};
    expect(jobAgenda([simple],now)[0].action.text).toBe(simple.nextStep);
    expect(jobAgenda([finishAction(simple,now)],now)).toEqual([]);
    expect(jobAgenda([{...simple,stage:'offer'},{...simple,stage:'rejected'}],now)).toEqual([]);
});

it('主动关心按角色授权和事项去重，遵守勿扰、暂停和归档，同一天能跟进不同变更',async()=>{
    const db=await openDB();
    const char={id:role,jobHuntEnabled:true} as CharacterProfile;
    const now=new Date(2027,0,31,12).getTime();
    expect(canMentionJobs(char,access,now)).toBe(false);
    const grant={...access,checkIn:true,revision:1};
    const plans=await DB.changeJobPlan('main',{role,access:grant});
    const scope=plans.entries[0].roles[role];
    expect(canMentionJobs(char,scope,now)).toBe(true);
    expect(canMentionJobs(char,scope,new Date(2027,0,31,21).getTime())).toBe(true);
    expect(canMentionJobs({...char,awayMessage:{enabled:true,quietHours:{start:600,end:800}}},scope,now)).toBe(false);
    expect(canMentionJobs(char,{...scope,pauseUntil:now+1},now)).toBe(false);
    const p:JobPosition={id:'k',charId:role,code:'B',title:'活动运营',timeline:[],stage:'watching',updatedAt:111,createdAt:1,deadlineAt:now+10000000};
    await DB.saveJobPosition(p);
    expect(nextJobCheckIn([{...p,charId:'other'}],role,now)).toBeUndefined();
    expect(nextJobCheckIn([{...p,submittedAt:now}],role,now)).toBeUndefined();
    expect(nextJobCheckIn([{...p,deadlineAt:now-1}],role,now)).toBeUndefined();
    const moved={...p,deadlineAt:now+86400000,updatedAt:222};
    await DB.saveJobPosition(moved);
    expect(await claimJobCheckIn(db,char,'main',scope,[p],now)).toBeUndefined();
    const claims=await Promise.all([1,2].map(()=>claimJobCheckIn(db,char,'main',scope,[moved],now)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await claimJobCheckIn(db,char,'main',scope,[moved],now+80000000)).toBeUndefined();
    const second={...moved,deadlineAt:now+87000000,updatedAt:333};
    await DB.saveJobPosition(second);
    expect((await claimJobCheckIn(db,char,'main',scope,[second],now+1000000))?.at).toBe(second.deadlineAt);
    expect(await claimJobCheckIn(db,char,'main',scope,[second],now+1000001)).toBeUndefined();
    expect(nextJobCheckIn([{...p,deadlineAt:now+7*86400000}],role,now)?.at).toBe(now+7*86400000);
    expect(nextJobCheckIn([{...p,deadlineAt:undefined,waitingSince:now}],role,now)?.days).toBe(1);
    expect(nextJobCheckIn([{...p,deadlineAt:undefined,nextStep:'准备作品集'}],role,now)?.event).toBe('准备作品集');
    await DB.changeJobPlan('main',{create:'下一轮'});
    expect(await claimJobCheckIn(db,char,'main',scope,[second],now+80000000)).toBeUndefined();
});

it('挂起的电话只往发起那一轮保存，重复挂断不挤掉人工复盘，授权变化后模型不能写回',async()=>{
    const id='voice-unique';
    const session:JobSession & {planId:string}={
        planId:'main', id, title:'视频面试', charId:role, topic:'interview',
        messages:[{content:'一段作答',ts:4,role:'user'}],
        pendingReview:{planId:'main',id:'review1',kind:'analysis',title:'记录',content:'复盘',createdAt:9,sessionId:id,charId:role},
        createdAt:2,updatedAt:10,memorySyncedCount:0,
    };
    const plans=await DB.changeJobPlan('main',{create:'秋招'});
    await DB.saveCallPractice(session);
    await DB.commitJobReview(id,'main');
    expect(await DB.getJobSessions()).toHaveLength(0);
    expect(await DB.getJobNotes()).toHaveLength(0);
    await DB.changeJobPlan(plans.active,{activate:'main'});
    const [note]=await DB.getJobNotes();
    await DB.saveJobNote({...note,content:'我改过的'});
    await DB.saveCallPractice(session);
    await DB.commitJobReview(id,'main');
    const [saved]=await DB.getJobSessions();
    expect(saved.pendingReview).toBeUndefined();
    expect(saved.messages).toHaveLength(1);
    expect((await DB.getJobNotes())[0].content).toBe('我改过的');
    await expect(DB.saveCallPractice({...session,planId:plans.active})).rejects.toThrow();
    await expect(DB.saveCallPractice({...session,charId:'other'})).rejects.toThrow();
    await DB.changeJobPlan('main',{role,access:{...access,enabled:false,revision:1}});
    await expect(DB.updatePractice(saved,{revision:1,interview:undefined,message:{role:'char',content:'迟到的点评',ts:12}})).rejects.toThrow();
    expect((await DB.getJobSessions())[0].messages).toHaveLength(1);
});

it('岗位自由字段里的联系人、未授权薪资和公司不进出题和单聊提示',()=>{
    const p:JobPosition={id:'acme-321',code:'A',charId:role,title:'蓝溪工作室策划',timeline:[],createdAt:1,updatedAt:1,stage:'applied',
        companyNameLocal:'蓝溪工作室',hrName:'陈招聘',salary:'21k',location:'蓝溪工作室',notes:'谈薪21k，问陈招聘',jd:'联系陈招聘 13122225555',nextStep:'写信给陈招聘'};
    const text=buildPositionPromptLine(p,[p],false);
    expect(text).toContain('@acme-321');
    expect(text).toContain('策划');
    expect(text).not.toMatch(/陈招聘|21k|蓝溪工作室|13122225555/);
    expect(buildPositionPromptLine(p,[p],true)).toContain('21k');
});

it('快捷面试和面试轮次互相改期，清除时保留其他轮次和笔试',async()=>{
    await apply('[[JOB_UPDATE:A|title:项目助理]][[JOB_INTERVIEW:A|2028-05-01 09:00]][[JOB_ROUND:A|1|interview|scheduled|2028-05-01 09:00]][[JOB_ROUND:A|1|written|scheduled|2028-04-26 09:00]]');
    await apply('[[JOB_ROUND:A|1|interview|scheduled|2028-05-03 09:00]]');
    const [moved]=await DB.getJobPositions();
    expect(jobCalendar([moved]).map(e=>e.date)).toEqual(['2028-04-26','2028-05-03']);
    expect(moved.interviewAt).toBe(new Date(2028,4,3,9).getTime());
    await apply('[[JOB_INTERVIEW:A|2028-05-02 10:00]]');
    expect(jobCalendar(await DB.getJobPositions()).map(e=>e.date)).toEqual(['2028-04-26','2028-05-02']);
    await apply('[[JOB_INTERVIEW:A|清除]]');
    expect(jobCalendar(await DB.getJobPositions()).map(e=>e.date)).toEqual(['2028-04-26']);
});

it('同一岗位的待办、笔试结果、投递和面试都能完成各自的动作',()=>{
    const now=Date.now();
    const p:JobPosition={id:'p',code:'X',charId:role,title:'策划',stage:'watching',createdAt:1,updatedAt:1,timeline:[],
        nextStep:'整理作品集', deadlineAt:now+9000, interviewAt:now+20000,
        rounds:[{index:1,kind:'written',id:'test',status:'scheduled',at:now-90000}]};
    const agenda=jobAgenda([p],now).map(row=>row.action);
    expect(agenda).toHaveLength(4);
    const task=agenda.find(a=>a.text===p.nextStep)!;
    const done=finishAction(p,now,task.key);
    expect(done.nextStep).toBeUndefined();
    expect(done.submittedAt).toBeUndefined();
    expect(jobCalendar([done])).toHaveLength(3);
    const written=agenda.find(a=>a.event?.kind==='written')!;
    expect(finishAction(p,now,written.key)).toMatchObject({waitingSince:now,nextStep:p.nextStep});
    expect(()=>finishAction(done,now,task.key)).toThrow('变化');
});
