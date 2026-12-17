import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {APIConfig,CharacterProfile,JobSession,UserProfile} from '../types';
import {DB,openDB} from './db';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import {practiceReply} from './jobPractice';
import {practicePages} from './jobTranscript';

const generate=vi.hoisted(()=>vi.fn());
vi.mock('./safeApi',async original=>({...await original<typeof import('./safeApi')>(),safeFetchJson:generate}));
vi.mock('./context',()=>({ContextBuilder:{buildCharacterRequest:async (_:unknown,history:unknown[])=>history}}));
vi.mock('./realtimeContext',()=>({defaultRealtimeConfig:{weatherEnabled:false,newsEnabled:false}}));
const access={enabled:true,aiPerms:DEFAULT_JH_SETTINGS.aiPerms,inject:DEFAULT_JH_SETTINGS.inject};
const example=():JobSession & {planId:string}=>({
    id:'practice',planId:'main',charId:'mentor',topic:'interview',title:'策划练习',
    createdAt:1,updatedAt:2,interview:{questions:['说说项目'],currentIndex:1,finished:true},
    messages:['甲','乙','丙'].map((s,i)=>({ts:i+1,role:'user',content:s.repeat(9500)})),
});
const reload=async()=>(await DB.getJobSessions())[0];
const run=(session:JobSession,revision=1,material='作品集')=>practiceReply({
    session,revision,material,appApi:null,purpose:'面试评价',
    speaker:{id:'mentor',name:'教练'} as CharacterProfile,profile:{name:'小雪'} as UserProfile,
    apiConfig:{baseUrl:'https://model.invalid',apiKey:'not-a-key',model:'fake/eval'} as APIConfig,
    savePart:(page,part)=>DB.updatePractice(session,{page,part,revision}),
});
const answer=(content:string)=>({choices:[{message:{content}}]});
beforeEach(async()=>{
    const db=await openDB();
    const tx=db.transaction(['job_profile','job_sessions','job_notes'],'readwrite');
    for(const table of Array.from(tx.objectStoreNames))tx.objectStore(table).clear();
    await DB.changeJobPlan('main',{role:'mentor',access});
});
afterEach(()=>{generate.mockReset();});

it('关掉后重进，第三段中断只补第三段，汇总中断只补汇总，写回后清除临时摘要',async()=>{
    expect(practicePages(example())).toHaveLength(3);
    await DB.saveJobSession(example());
    generate.mockResolvedValueOnce(answer('第一段')).mockResolvedValueOnce(answer('第二段'))
        .mockRejectedValueOnce(new Error('中断')).mockResolvedValueOnce(answer('第三段'))
        .mockRejectedValueOnce(new Error('汇总失败')).mockResolvedValueOnce(answer('评价'));
    await expect(run(await reload())).rejects.toThrow('中断');
    const progress=await reload();
    expect(progress.interview?.evaluationParts?.map(p=>p.summary)).toEqual(['第一段','第二段']);
    expect(JSON.stringify(progress.interview)).not.toContain('not-a-key');
    await DB.updatePractice(progress,{index:0,voiceKey:'local'});
    await expect(run(await reload())).rejects.toThrow('汇总失败');
    const ready=await reload();
    expect(await run(ready)).toBe('评价');
    expect(generate).toHaveBeenCalledTimes(6);
    const request=JSON.parse(generate.mock.calls[5][1].body).messages;
    expect(request.slice(0,3).map((m:{content:string})=>m.content.split('\n').at(-1))).toEqual(['第一段','第二段','第三段']);
    const saved=await DB.updatePractice(ready,{message:{role:'char',content:'评价',ts:4},revision:1,
        interview:{...ready.interview!,evaluationIndex:3}});
    expect(saved.interview?.evaluationParts).toBeUndefined();
    expect(saved.messages[0].voiceKey).toBe('local');
    await expect(DB.updatePractice(progress,{page:0,part:{fingerprint:'late',summary:'迟到'},revision:1})).rejects.toThrow();
});

it('评价材料或授权有更新时不沿用旧摘要，生成途中撤权不再发下一段',async()=>{
    await DB.saveJobSession(example());
    generate.mockResolvedValueOnce(answer('旧摘要')).mockRejectedValueOnce(new Error('断线'));
    await expect(run(await reload())).rejects.toThrow('断线');
    generate.mockResolvedValueOnce(answer('新的第一段')).mockRejectedValueOnce(new Error('断线'));
    await expect(run(await reload(),1,'新投递版本')).rejects.toThrow('断线');
    expect((await reload()).interview?.evaluationParts?.[0].summary).toBe('新的第一段');
    await DB.changeJobPlan('main',{role:'mentor',access:{...access,revision:1}});
    generate.mockImplementationOnce(async()=>{
        await DB.changeJobPlan('main',{role:'mentor',access:{...access,enabled:false,revision:2}});
        return answer('已撤权');
    });
    await expect(run(await reload(),2,'新投递版本')).rejects.toThrow();
    expect(generate).toHaveBeenCalledTimes(5);
    expect((await reload()).interview?.evaluationParts?.[0].summary).toBe('新的第一段');
});

it.each(['关闭新建笔记','挂起期间撤权','通话期间授权改变'])('%s，原计划保留练习和表达复盘，不新增笔记',async kind=>{
    const session=example();
    const pendingReview={id:'review',charId:'mentor',kind:'analysis' as const,content:'表达建议',sessionId:session.id,planId:'main',title:'复盘',createdAt:4};
    await DB.saveCallPractice({...session,pendingReview});
    await DB.changeJobPlan('main',{role:'mentor',access:{...access,revision:1,enabled:kind!=='挂起期间撤权',
        aiPerms:{...access.aiPerms,noteCreate:kind!=='关闭新建笔记'}}});
    const kept=await DB.commitJobReview(session.id,'main',kind==='通话期间授权改变'?1:undefined);
    expect(kept?.interview?.expressionReview).toBe('表达建议');
    await DB.commitJobReview(session.id);
    expect(await DB.getJobNotes()).toEqual([]);
    expect((await reload()).messages).toEqual(session.messages);
    expect((await reload()).pendingReview).toBeUndefined();
});
