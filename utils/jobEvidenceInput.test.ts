import {beforeEach,expect,it,vi} from 'vitest';
import type {Message} from '../types';
import {prepareJobEvidenceInput} from './jobEvidenceInput';
import {applyJobDirectives,buildJobHuntPromptBlock} from './jobDirectives';
import {parseJobHuntCommands} from './jobHuntParser';
import type {JobRetry} from './jobQueue';

const mocks=vi.hoisted(()=>({
    get:vi.fn(),describe:vi.fn(),ready:vi.fn(),finish:vi.fn(),plans:vi.fn(),inbox:vi.fn(),
    message:vi.fn(),update:vi.fn(),flag:vi.fn(),file:vi.fn(),
}));
vi.mock('./db',()=>({DB:{
    getJobPlans:mocks.plans,getJobInbox:mocks.inbox,getMessageById:mocks.message,
    getCharacter:async()=>({jobHuntEnabled:true}),getJobPositions:async()=>[],
    updateMessageMetadata:mocks.update,flagJobSources:mocks.flag,fileJobBatch:mocks.file,
}}));
vi.mock('./jobQueue',async original=>({...await original<typeof import('./jobQueue')>(),finishJobBatch:mocks.finish,currentJobBatch:()=>true}));
vi.mock('./jobHuntSettings',()=>({loadJhSettings:()=>({})}));
vi.mock('./analytics',()=>({trackEvent:vi.fn()}));
vi.mock('./blobStore',()=>({blobStore:{isRef:(url:string)=>url.startsWith('blobref:'),get:mocks.get}}));
vi.mock('./visionApi',()=>({
    readVisionDescription:(m:Message)=>m.metadata?.visionDescription ?? '',
    isVisionApiReady:mocks.ready,describeImageWithVisionApi:mocks.describe,
}));

const vision={enabled:true,baseUrl:'',apiKey:'',model:'mock'};
const access={enabled:true,collect:true,revision:2,autoOrganize:true,inject:{positions:true},aiPerms:{posProgress:true,posFields:true}};
const task:JobRetry={kind:'retry',plan:'main',role:'mentor',revision:2,messages:[1,2],commandId:2,dispatch:'batch'};
const image=(id:number,content:string):Message=>({id,content,type:'image',role:'user',charId:'mentor',timestamp:id});
const good='data:image/png;base64,QQ==';
const missing='blobref:img_missing';
const signal=()=>new AbortController().signal;
function setup(messages:Message[]){
    mocks.message.mockImplementation(async id=>messages.find(m=>m.id===id));
    mocks.inbox.mockResolvedValue(messages.map(m=>({message:m.id,planId:'main',role:'mentor',kind:m.type,received:m.timestamp})));
    mocks.update.mockImplementation(async(id,update)=>{
        const message=messages.find(m=>m.id===id)!;
        message.metadata=update(message.metadata);
    });
    return messages;
}
beforeEach(()=>{
    vi.resetAllMocks();
    mocks.get.mockResolvedValue(null);
    mocks.ready.mockReturnValue(true);
    mocks.plans.mockResolvedValue({active:'main',entries:[{id:'main',roles:{mentor:access}}]});
});

it('主模型直读时只带有效原图，缺图入口不进提示词，回包不能将失败件归岗',async()=>{
    const history=setup([image(1,good),{...image(2,missing),metadata:{visionDescription:'旧说明'}}]);
    const input=await prepareJobEvidenceInput(task,history,undefined,'甲',signal());
    expect(input.history).toEqual([history[0]]);
    expect(input.request).toMatchObject({messages:[1],commandId:1});
    expect(mocks.describe).not.toHaveBeenCalled();
    expect(mocks.flag).toHaveBeenCalledWith('main','mentor',2,[2],expect.stringContaining('原图'),task);
    const block=await buildJobHuntPromptBlock('mentor',input.request);
    expect(block?.sourceMessages).toEqual([history[0]]);
    expect(block?.prompt).toContain('[[JOB_SCOPE:main/2/retry/1]]');
    const pending=JSON.parse(JSON.stringify(input.reply));
    expect(pending).toEqual({...task,sentMessages:[1]});
    const result=await applyJobDirectives(parseJobHuntCommands('[[JOB_UPDATE:A|title:策划|source:2]]'),'mentor',undefined,'main/2/retry/1',pending);
    expect(result.rejected).toContain('仅可处理本次选中的资料');
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.flag).toHaveBeenLastCalledWith('main','mentor',2,[1],'这次没有整理结果',pending);
    expect(mocks.finish).toHaveBeenCalledWith(pending);
});

it('独立识图可复用当前消息缓存，失败的图单独重试，保留原文和来源',async()=>{
    const history=setup([{...image(1,missing),metadata:{visionDescription:'面试时间'}},image(2,good)]);
    mocks.describe.mockRejectedValueOnce(new Error('连接断开')).mockResolvedValueOnce('招聘要求');
    const input=await prepareJobEvidenceInput(task,history,vision,'甲',signal());
    expect(input.issues[0]).toContain('费用未确认');
    expect(input.history).toMatchObject([{id:1,type:'text',content:'[图片：面试时间]'}]);
    expect(mocks.get).not.toHaveBeenCalled();
    const retry={...task,messages:[2]};
    await prepareJobEvidenceInput(retry,history,vision,'甲',signal());
    const again=await prepareJobEvidenceInput(retry,history,vision,'甲',signal());
    expect(again.history).toMatchObject([{id:2,type:'text',content:'[图片：招聘要求]'}]);
    expect(history[1].content).toBe(good);
    expect(mocks.describe).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenCalledTimes(1);
});

it('重复原图失败不重复请求，整批均失败时结算原批次且不生成主模型输入',async()=>{
    const history=setup([image(1,good),image(2,good)]);
    mocks.describe.mockRejectedValue(new Error('连接断开'));
    const input=await prepareJobEvidenceInput(task,history,vision,'甲',signal());
    expect(input.request).toBeUndefined();
    expect(mocks.describe).toHaveBeenCalledTimes(1);
    expect(mocks.flag).toHaveBeenCalledTimes(2);
    expect(mocks.finish).toHaveBeenCalledWith(task);
});

it('文字备份占位及识图配置错误分别标记，不回退直发原图',async()=>{
    const history=setup([{...image(1,''),metadata:{visionDescription:'[图片]'}},image(2,good)]);
    mocks.ready.mockReturnValue(false);
    const input=await prepareJobEvidenceInput(task,history,vision,'甲',signal());
    expect(input.issues).toEqual([expect.stringContaining('缺少原图'),expect.stringContaining('配置不完整')]);
    expect(mocks.describe).not.toHaveBeenCalled();
    expect(input.request).toBeUndefined();
});

it('识图发出前再次核对委托，撤销自动授权时终止',async()=>{
    const history=setup([image(1,good),image(2,missing)]);
    mocks.plans.mockResolvedValueOnce({active:'main',entries:[{id:'main',roles:{mentor:access}}]})
        .mockResolvedValue({active:'main',entries:[{id:'main',roles:{mentor:{...access,autoOrganize:false}}}]});
    await expect(prepareJobEvidenceInput(task,history,vision,'甲',signal())).rejects.toThrow('委托已变更');
    expect(mocks.describe).not.toHaveBeenCalled();
    expect(mocks.finish).not.toHaveBeenCalled();
});
