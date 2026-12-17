import {createHash} from 'node:crypto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {CharacterProfile,Message} from '../types';
import {CollaborationStore} from '../features/collaboration/store';
import {DB,openDB,requestResult} from './db';
import {applyJobDirectives,buildJobHuntPromptBlock} from './jobDirectives';
import {parseJobHuntCommands} from './jobHuntParser';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {evidenceKey,jobDocumentText,jobFileIdentity,prepareJobRetry,sourceKey,type JobSource} from './jobInbox';
import {jobRetryScope,type JobRetry} from './jobQueue';
import {readJobEvidence} from './jobTransfer';

vi.mock('./analytics',()=>({trackEvent:vi.fn()}));
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const role='导师',plan='main',text='岗位：策划\n要求：项目经历';
const access={enabled:true,collect:true,inject:DEFAULT_JH_SETTINGS.inject,aiPerms:DEFAULT_JH_SETTINGS.aiPerms};
let db:IDBDatabase,msg:Message,row:JobSource,task:JobRetry;
let evidence:{id:string;jobCopy:string;pieces:{text:string}[]};
const store=(name='job_profile')=>db.transaction(name,'readwrite').objectStore(name);
const read=()=>jobDocumentText(msg,plan);

beforeEach(async()=>{
    db=await openDB();
    for(const name of ['job_profile','messages','job_positions'])await requestResult(store(name).clear());
    await DB.changeJobPlan(plan,{role,access});
    const session=crypto.randomUUID(),item=crypto.randomUUID(),asset=crypto.randomUUID();
    const id=await DB.saveMessage({charId:role,role:'user',type:'collaboration_file',content:'招聘.pdf',
        metadata:{collaborationSessionId:session,collaborationMessageId:item,collaborationAssetId:asset}},undefined,true);
    msg=(await DB.getMessageById(id))!;
    const identity=sha(JSON.stringify([plan,role,session,item,asset]));
    const jobCopy=sha(identity+text);
    row={...(await DB.getJobInbox(plan,role))[0],jobCopy};
    evidence={id:evidenceKey(plan,id),jobCopy,pieces:[{text}]};
    await requestResult(store().put(row));
    await requestResult(store().put(evidence));
    task={kind:'retry',role,plan,revision:1,messages:[id],attachments:{}};
});
afterEach(()=>{
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it('仅指定计划可以按 UTF-8 指纹读回单份正文，重整、归类和写回使用同一份材料',async()=>{
    const {collaborationSessionId,collaborationMessageId,collaborationAssetId}=msg.metadata;
    expect(await jobFileIdentity(plan,msg)).toBe(sha(JSON.stringify([plan,role,collaborationSessionId,collaborationMessageId,collaborationAssetId])));
    expect(await jobDocumentText(msg)).toBeUndefined();
    expect(await readJobEvidence(row)).toEqual([{text}]);
    expect(await prepareJobRetry(db,task,task.messages)).toEqual([msg.id]);
    const block=await buildJobHuntPromptBlock(role,task);
    expect(block?.sourceMessages.map(m=>m.content)).toEqual([text]);
    expect(task.attachments).toEqual({[msg.id]:sha(text)});
    vi.spyOn(DB,'getCharacter').mockResolvedValue({id:role,name:role,jobHuntEnabled:true} as CharacterProfile);
    vi.stubGlobal('window',new EventTarget());
    const reply=parseJobHuntCommands('[[JOB_UPDATE:A|title:策划|source:'+msg.id+']]');
    expect((await applyJobDirectives(reply,role,undefined,jobRetryScope(task),task)).cards).toHaveLength(1);
});

it('缺来源、缺正文、混入其他片段、两处指纹不符或同为伪造值都不可读',async()=>{
    await requestResult(store().delete(evidence.id));
    expect(await read()).toBeUndefined();
    for(const pieces of [[],[{text:'改动'}],[{text},{text:'多余'}],[{text,image:'附带内容'}]]){
        await requestResult(store().put({...evidence,pieces}));
        expect(await read()).toBeUndefined();
    }
    const jobCopy=sha('伪造');
    await requestResult(store().put({...evidence,jobCopy}));
    expect(await read()).toBeUndefined();
    await requestResult(store().put({...row,jobCopy}));
    expect(await read()).toBeUndefined();
    await requestResult(store().put(evidence));
    await requestResult(store().delete(row.id));
    expect(await read()).toBeUndefined();
});

it('不能用旧聊天快照读取已改变、失效或已删除的消息',async()=>{
    for(const patch of [{content:'新文件名'},{role:'assistant'},{charId:'乙'},{type:'text'},{metadata:{}},
        {metadata:{...msg.metadata,collaborationAssetId:'另一文件'}},{metadata:{...msg.metadata,collaborationAttachmentKind:'installable'}}]){
        await requestResult(store('messages').put({...msg,...patch}));
        expect(await read()).toBeUndefined();
    }
    await requestResult(store('messages').delete(msg.id));
    expect(await read()).toBeUndefined();
});

it('拒绝跨计划复制、错角色、错消息和已归档的来源',async()=>{
    expect(await jobDocumentText(msg,'other')).toBeUndefined();
    await requestResult(store().put({...row,id:sourceKey('other',msg.id),planId:'other'}));
    await requestResult(store().put({...evidence,id:evidenceKey('other',msg.id)}));
    expect(await jobDocumentText(msg,'other')).toBeUndefined();
    for(const patch of [{planId:'other'},{role:'乙'},{message:msg.id+1},{archived:true},{jobCopy:undefined}]){
        await requestResult(store().put({...row,...patch}));
        expect(await read()).toBeUndefined();
    }
});

it('原窗口仍在时只认当前授权的协同正文，撤回后拒绝使用副本',async()=>{
    const {collaborationSessionId:sessionId,collaborationMessageId:id,collaborationAssetId:assetId}=msg.metadata;
    const session={id:sessionId,charId:role,title:'本轮',mode:'focused',createdAt:1,updatedAt:1} as const;
    const item={id,sessionId,content:'附件',role:'user' as const,createdAt:1,attachments:[
        {id:'file',assetId,kind:'source' as const,name:'招聘.pdf',mimeType:'application/pdf',size:1,createdAt:1,extractedText:'新正文'},
    ]};
    await CollaborationStore.saveSession(session);
    expect(await read()).toBeUndefined();
    await CollaborationStore.saveMessage({...item,sessionId:'另一窗口'});
    expect(await read()).toBeUndefined();
    await CollaborationStore.saveMessage(item);
    await CollaborationStore.saveSession({...session,charId:'乙'});
    expect(await read()).toBeUndefined();
    await CollaborationStore.saveSession(session);
    expect(await read()).toBe('新正文');
    await CollaborationStore.deleteLibraryFile(assetId);
    expect(await read()).toBeUndefined();
});

it('授权已撤销或批次已失效时不向模型提供副本',async()=>{
    await expect(buildJobHuntPromptBlock(role,{...task,dispatch:'expired'})).rejects.toThrow('勾选的资料已变动');
    await DB.changeJobPlan(plan,{role,access:{...access,enabled:false,revision:task.revision}});
    await expect(buildJobHuntPromptBlock(role,task)).rejects.toThrow('委托已变化');
    await expect(prepareJobRetry(db,task,task.messages)).rejects.toThrow('委托已变更');
    expect(task.attachments).toEqual({});
});
