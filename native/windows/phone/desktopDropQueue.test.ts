// @vitest-environment jsdom
import {expect,it,vi} from 'vitest';
import {collectFiles,moveItem,sendQueue} from './desktopDropQueue';

vi.mock('../../../utils/audioApi',()=>({
    audioMimeFromName:(name:string)=>name.endsWith('.opus')?'audio/ogg':null,
}));

const file=(name:string,type='',size=1)=>({name,type,size} as File);

it('保留多图、大音频和四种求职文件，跳过空文件及不支持的格式',()=>{
    const files=[
        file('剪贴板','image/png'),file('照片.JPG'),file('音轨.opus','',31*1024*1024),file('录音','audio/wav'),
        file('1.PDF'),file('2.docx'),file('3.txt'),file('4.md'),file('空.txt','',0),file('5.zip'),
    ];
    const items=collectFiles(files);
    expect(items.map(item=>item.kind)).toEqual(['image','image','audio','audio','job','job','job','job']);
    expect(items[1].file.type).toBe('image/jpeg');
    expect(items[2].file).toBe(files[2]);
});

it('混排后按普通附件的索引接收乱序回执，同名文件只重试失败项',async()=>{
    const a=file('图.png','image/png'),b=file('图.png','image/png'),c=file('录音.opus');
    const items=moveItem(collectFiles([a,file('a.md'),b,file('b.pdf'),c]),4,0);
    const remaining=await sendQueue(items,async(media,current,settle)=>{
        expect(current()).toBe(true);
        expect(media.map(item=>item.kind)).toEqual(['audio','image','image']);
        settle(2,'保存失败');settle(0);settle(1);
    },()=>true,vi.fn());
    expect(remaining.map(item=>item.id)).toEqual([1,2,3]);
    expect(remaining[1].error).toBe('保存失败');
    const retry=vi.fn(async(_media:unknown,_current:unknown,settle:(index:number)=>void)=>settle(0));
    const docs=await sendQueue(remaining,retry,()=>true,vi.fn());
    expect(retry).toHaveBeenCalledWith([{file:b,kind:'image'}],expect.any(Function),expect.any(Function));
    expect(docs.map(item=>item.file.name)).toEqual(['a.md','b.pdf']);
});

it('批次中断时不重发已成功的附件，离开会话后忽略迟到回执',async()=>{
    let current=true;
    const progress=vi.fn();
    const remaining=await sendQueue(collectFiles([file('a.png'),file('b.png')]),async(_,live,settle)=>{
        settle(0);
        current=false;
        if(!live())settle(1);
        throw new Error('已中断');
    },()=>current,progress);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(remaining).toMatchObject([{id:1,error:'已中断'}]);
});
