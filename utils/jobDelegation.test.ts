import {classifyLLMOutput} from '../worker/amsg/src/classifier';
import JSZip from 'jszip';
import type {FullBackupData} from '../types';
import {writeV2Backup,assembleV2Backup} from './backupFormat';
import {beforeEach, expect, it, vi} from 'vitest';
import {DB,openDB} from './db';
import type {CharacterProfile} from '../types';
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
    const tx = db.transaction(['job_profile','job_positions','job_notes','messages'],'readwrite');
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
