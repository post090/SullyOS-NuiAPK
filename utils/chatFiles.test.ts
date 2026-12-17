// @vitest-environment jsdom
import {beforeEach,expect,it,vi} from 'vitest';
import {sendChatFiles} from './chatFiles';

const mock = vi.hoisted(()=>({image:vi.fn(),audio:vi.fn(),duration:vi.fn(),prepare:vi.fn()}));
vi.mock('./blobRef',()=>({putImageBlobDeduped:mock.image,putImageBlob:mock.audio}));
vi.mock('./audioApi',()=>({ensureAudioBlob:(file:File)=>file,readAudioDuration:mock.duration}));
vi.mock('./chatImageQuality',()=>({prepareChatImage:mock.prepare}));

const photo = (name:string)=>({file:new File(['img'],name,{type:'image/png'}),kind:'image' as const});
const track = {file:new File(['sound'],'a.ogg',{type:'audio/ogg'}),kind:'audio' as const};
beforeEach(()=>{
    vi.resetAllMocks();
    mock.prepare.mockImplementation(async(file:File)=>file);
    mock.image.mockImplementation(async(file:File)=>({token:file.name}));
    mock.audio.mockResolvedValue('original');
    mock.duration.mockResolvedValue(4);
});

it('图片保存失败不会占用引用，后续按原次序提交，单条回执对应原索引',async()=>{
    const settle=vi.fn();
    const commit=vi.fn().mockRejectedValueOnce(new Error('写入未完成'));
    const result=await sendChatFiles([photo('a'),track,photo('b')],()=>true,settle,undefined,commit);
    expect(settle.mock.calls).toEqual([[0,'写入未完成'],[1],[2]]);
    expect(commit.mock.calls).toEqual([
        [{type:'image',content:'a'},true],
        [{type:'audio',content:'original',metadata:{fileName:'a.ogg',mimeType:'audio/ogg',fileSize:5,duration:4}},true],
        [{type:'image',content:'b'},false],
    ]);
    expect(result).toEqual({images:['b'],count:2});
});
it('音频读取时切换会话不写消息，不继续处理下一份',async()=>{
    let active=true;
    mock.duration.mockImplementationOnce(async()=>{active=false;return 2;});
    const commit=vi.fn(),settle=vi.fn();
    const result=await sendChatFiles([track,photo('a')],()=>active,settle,undefined,commit);
    expect(mock.image).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(result.count).toBe(0);
});
it('大音频原件入聊天，预处理读取异常只丢回失败行',async()=>{
    const big={file:new File(['real'],'long.ogg',{type:'audio/ogg'}),kind:'audio' as const};
    Object.defineProperty(big.file,'size',{value:42*1024*1024});
    const commit=vi.fn(),settle=vi.fn();
    mock.prepare.mockRejectedValueOnce(new Error('图片无法读取'));
    await sendChatFiles([photo('a'),big],()=>true,settle,undefined,commit);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][0].metadata.fileSize).toBe(42*1024*1024);
    expect(settle.mock.calls).toEqual([[0,'图片无法读取'],[1]]);
});
