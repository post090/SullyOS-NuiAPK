import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DB,openDB} from './db';
import {applyJobDirectives,buildJobHuntPromptBlock,checkJobTask} from './jobDirectives';
import {parseJobHuntCommands} from './jobHuntParser';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {claimJobBatch,changeJobQueue,jobQueueSnapshot,jobRetryScope,pauseJobBatch,readJobQueue,startJobQueue,type JobRetry} from './jobQueue';
import type {CharacterProfile} from '../types';

const attachment=vi.hoisted(()=>vi.fn());
vi.mock('../features/collaboration/store',()=>({CollaborationStore:{documentText:attachment}}));
vi.mock('./analytics',()=>({trackEvent:vi.fn()}));
const role='mentor';
const current=()=>readJobQueue(jobQueueSnapshot(role),role)!;
const apply=(t:JobRetry,scope=jobRetryScope(t))=>applyJobDirectives(parseJobHuntCommands(
    '[[JOB_UPDATE:A|title:策划|source:'+t.messages[0]+']]'),role,undefined,scope,t);
beforeEach(async()=>{
    localStorage.clear();
    const db=await openDB();
    const tx=db.transaction(['job_profile','job_positions','messages'],'readwrite');
    for(const name of Array.from(tx.objectStoreNames))tx.objectStore(name).clear();
    await DB.changeJobPlan('main',{role,access:{enabled:true,collect:true,inject:DEFAULT_JH_SETTINGS.inject,aiPerms:DEFAULT_JH_SETTINGS.aiPerms}});
    vi.spyOn(DB,'getCharacter').mockResolvedValue({id:role,jobHuntEnabled:true} as CharacterProfile);
    vi.stubGlobal('window',new EventTarget());
});
afterEach(()=>{
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
});
it('回执写入被打断时岗位、来源和卡片一并回滚，保留重整入口',async()=>{
    const id=await send();
    const task=await claim(id);
    const original=IDBObjectStore.prototype.add;
    const add=vi.spyOn(IDBObjectStore.prototype,'add').mockImplementation(function(this:IDBObjectStore,item,key){
        const request=original.call(this,item,key);
        if(this.name==='messages'&&item.type==='job_card')this.transaction.abort();
        return request;
    });
    const failed=await apply(task);
    add.mockRestore();
    expect(failed.rejected).toHaveLength(1);
    expect(failed.cards).toEqual([]);
    expect(await DB.getJobPositions()).toEqual([]);
    expect((await DB.getJobInbox('main'))[0].position).toBeUndefined();
    expect((await DB.getMessagesByCharId(role)).map(m=>m.id)).toEqual([id]);
    const retry=await claim(id);
    expect((await apply(retry)).cards).toHaveLength(1);
    const messages=await DB.getMessagesByCharId(role);
    expect(messages).toHaveLength(2);
    expect(messages[1].metadata?.deliveryId).toBe('job/'+retry.attempt+'/0');
});

const send=()=>DB.saveMessage({charId:role,role:'user',type:'text',content:'岗位：策划'},undefined,true);
async function claim(id:number,restart=true){
    if(restart)startJobQueue({kind:'retry',plan:'main',role,revision:1,messages:[id]},301,crypto.randomUUID());
    const rows=await DB.getJobInbox('main',role);
    return claimJobBatch(jobQueueSnapshot(role)!,current(),[id],rows)!;
}
it('同一份资料结束后重新委托，旧回执不得动新队列和来源',async()=>{
    const id=await send();
    const first=await claim(id);
    expect((await buildJobHuntPromptBlock(role,first))!.prompt).toContain('[[JOB_SCOPE:'+jobRetryScope(first)+']]');
    changeJobQueue(current(),'stop');
    const newest=await claim(id);
    expect(jobRetryScope(newest)).not.toBe(jobRetryScope(first));
    await expect(checkJobTask(first)).rejects.toThrow('委托已变更');
    expect((await apply(first)).cards).toEqual([]);
    expect(current().attempt).toBe(newest.attempt);
    expect((await DB.getJobInbox('main'))[0].issue).toBeUndefined();
    expect((await apply(newest)).cards).toHaveLength(1);
    expect((await apply(newest)).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toHaveLength(1);
});
it('费用未确认后手动继续，旧尝试失效；本批后暂停仍可接收当前回执',async()=>{
    const id=await send();
    const old=await claim(id);
    pauseJobBatch(current(),'费用未确认');
    changeJobQueue(current(),'continue');
    const next=await claim(id,false);
    expect(old.dispatch).toBe(next.dispatch);
    expect((await apply(old)).cards).toHaveLength(0);
    expect(current().processing).toEqual([id]);
    changeJobQueue(current(),'pause');
    expect((await apply(next)).cards).toHaveLength(1);
});
it('改归后再次解除归属也拒绝旧结果，允许新委托',async()=>{
    const id=await send();
    const old=await claim(id);
    const [row]=await DB.getJobInbox('main');
    await DB.assignJobSource(row,undefined,true);
    await DB.assignJobSource((await DB.getJobInbox('main'))[0],[]);
    await expect(buildJobHuntPromptBlock(role,old)).rejects.toThrow('资料已变动');
    expect((await apply(old)).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toEqual([]);
    expect((await DB.getJobInbox('main'))[0].issue).toBeUndefined();
    expect((await apply(await claim(id))).cards).toHaveLength(1);
});
it('协同文件名不变但授权正文已撤回，旧回复不再入岗',async()=>{
    const id=await DB.saveMessage({charId:role,role:'user',type:'collaboration_file',content:'招聘.pdf',
        metadata:{collaborationSessionId:'sess',collaborationAssetId:'file',collaborationMessageId:'m'}},undefined,true);
    attachment.mockResolvedValueOnce('岗位：策划').mockResolvedValueOnce(undefined);
    const sent=await claim(id);
    await buildJobHuntPromptBlock(role,sent);
    expect(sent.attachments?.[id]).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(sent)).not.toContain('策划');
    expect((await apply(JSON.parse(JSON.stringify(sent)))).cards).toHaveLength(0);
    expect(await DB.getJobPositions()).toEqual([]);
    expect((await DB.getJobInbox('main'))[0].issue).toContain('附件正文');
});
