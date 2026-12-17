import {beforeEach,expect,it,vi} from 'vitest';
import type {Message} from '../types';
import {prepareJobForwards} from './jobForward';

const mocks=vi.hoisted(()=>({get:vi.fn(),describe:vi.fn(),update:vi.fn()}));
vi.mock('./db',()=>({DB:{updateMessageMetadata:mocks.update}}));
vi.mock('./blobStore',()=>({blobStore:{isRef:(url:string)=>url.startsWith('blobref:'),get:mocks.get}}));
vi.mock('./visionApi',()=>({isVisionApiReady:()=>true,describeImageWithVisionApi:mocks.describe}));

const vision={enabled:true,model:'mock',baseUrl:'',apiKey:''};
const a='blobref:img_a', b='blobref:img_b';
const forward=(...urls:string[]):Message=>({
    id:12,timestamp:1,role:'user',charId:'mentor',type:'chat_forward',
    content:JSON.stringify({messages:urls.map(content=>({type:'image',content}))}),
});
beforeEach(()=>{
    vi.resetAllMocks();
    mocks.get.mockResolvedValue(new Blob(['img'],{type:'image/png'}));
});

it('主模型直读时逐张检查原图，不能拿转发缓存代替丢失的文件',async()=>{
    const msg=forward(a,b);
    mocks.update.mockImplementation(async(_,update)=>{msg.metadata=update(msg.metadata);});
    mocks.describe.mockResolvedValue('岗位职责');
    await prepareJobForwards([msg],vision,false,'甲');
    mocks.get.mockImplementation(async url=>url===b?null:new Blob(['x'],{type:'image/png'}));
    await expect(prepareJobForwards([msg],undefined,false,'甲')).rejects.toThrow('第 2 条原图');
    expect(mocks.describe).toHaveBeenCalledTimes(2);
    mocks.get.mockResolvedValue(new Blob(['img'],{type:'image/png'}));
    const [direct]=await prepareJobForwards([msg],undefined,false,'甲');
    expect(direct.metadata.jobForward).toEqual({images:[{index:1,url:a},{index:2,url:b}]});
});

it('转发中途失败，重试按原文签名和位置复用成功图，换图后不再复用',async()=>{
    const msg=forward(a,b);
    mocks.update.mockImplementation(async(_,update)=>{msg.metadata=update(msg.metadata);});
    mocks.describe.mockResolvedValueOnce('岗位职责').mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce('投递时间');
    await expect(prepareJobForwards([msg],vision,false,'甲')).rejects.toThrow('费用未确认');
    expect(msg.metadata.jobImageDescriptions.items).toEqual({1:'岗位职责'});
    mocks.get.mockImplementation(async url=>url===a?null:new Blob(['x'],{type:'image/png'}));
    const [retry]=await prepareJobForwards([msg],vision,false,'甲');
    expect(retry.metadata.jobForward.descriptions).toEqual(['转发第 1 条图片：岗位职责','转发第 2 条图片：投递时间']);
    expect(mocks.describe.mock.calls.map(([url])=>url)).toEqual([a,b,b]);
    msg.content=forward(a).content;
    await expect(prepareJobForwards([msg],vision,false,'甲')).rejects.toThrow('原图已不可用');
});

it('识图占位不写入转发缓存',async()=>{
    mocks.describe.mockResolvedValue('[图片]');
    await expect(prepareJobForwards([forward(a)],vision,false,'甲')).rejects.toThrow('未返回有效内容');
    expect(mocks.update).not.toHaveBeenCalled();
});
