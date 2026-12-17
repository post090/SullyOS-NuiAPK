import {practicePages,practiceEvidence} from './jobTranscript';
import type {JobSession} from '../types';
import {expect,it,vi} from 'vitest';
import {prepareJobForwards} from './jobForward';
import {jobDocumentText} from './jobInbox';
import {CollaborationStore} from '../features/collaboration/store';
import {extractPdfDocumentText} from './pdfText';
import {readResumeSections} from './jobProfileGen';
import {DB} from './db';
import type {Message} from '../types';
const describe=vi.hoisted(()=>vi.fn());
vi.mock('./visionApi',async imp=>({...await imp<typeof import('./visionApi')>(),describeImageWithVisionApi:describe}));

const image='data:image/png;base64,QQ==';
const forward=(url=image):Message=>({id:5,charId:'a',role:'user',type:'chat_forward',timestamp:5,content:JSON.stringify({messages:[
    {type:'text',content:'第一条'},{type:'image',content:url},{type:'image',content:url},
]})});
it('只对本次委托里的转发保留原图，不带入外部地址或陈旧的识图内容',async()=>{
    const original=forward();
    original.metadata={jobForward:{images:[{index:1,url:'private'}]}};
    const [selected]=await prepareJobForwards([original],undefined,false,'甲');
    expect(selected.metadata?.jobForward.images).toEqual([{index:2,url:image},{index:3,url:image}]);
    await expect(prepareJobForwards([forward('http://example.invalid')],undefined,false,'甲')).rejects.toThrow('第 2 条');
    await expect(prepareJobForwards([original],undefined,true,'甲')).rejects.toThrow('开启识图');
    expect(describe).not.toHaveBeenCalled();
});
it('重复原图只识别一次，断开后能按原文指纹复用已写入的结果',async()=>{
    const m=forward();
    describe.mockResolvedValue('面试改到周三');
    const spy=vi.spyOn(DB,'updateMessageMetadata').mockImplementation(async(_,update)=>{m.metadata=update(m.metadata);});
    try{
        const cfg={enabled:true,model:'m',apiKey:'mock',baseUrl:'https://example.invalid'};
        await prepareJobForwards([m],cfg,true,'甲');
        const [again]=await prepareJobForwards([m],cfg,true,'甲');
        expect(again.metadata?.jobForward.descriptions[1]).toContain('第 3 条');
        expect(again.metadata?.jobForward.images).toBeUndefined();
        expect(describe).toHaveBeenCalledTimes(1);
        m.content=forward('data:image/png;base64,Qg==').content;
        await prepareJobForwards([m],cfg,true,'甲');
        expect(describe).toHaveBeenCalledTimes(2);
    }finally{spy.mockRestore();}
});
it('文件名相同也不能跨角色或跨会话读协同附件',async()=>{
    await CollaborationStore.saveSession({id:'s',charId:'a',title:'本轮',createdAt:1,updatedAt:1} as any);
    await CollaborationStore.saveMessage({id:'m',sessionId:'s',content:'简历',role:'user',createdAt:1,attachments:[
        {assetId:'f',kind:'document',name:'简历',extractedText:'正确材料'},
    ]} as any);
    const message:Message={...forward(),type:'collaboration_file',metadata:{collaborationAssetId:'f',collaborationSessionId:'s',collaborationMessageId:'m'}};
    expect(await jobDocumentText(message)).toBe('正确材料');
    expect(await jobDocumentText({...message,charId:'b'})).toBeUndefined();
    expect(await jobDocumentText({...message,metadata:{...message.metadata,collaborationSessionId:'other'}})).toBeUndefined();
    expect(await jobDocumentText({...message,metadata:{fileName:'简历'}})).toBeUndefined();
});
it('PDF 逐页清理，空白、读取失败和第 51 页之后分开保留',async()=>{
    const cleanup=vi.fn(),failed=vi.fn(),page=vi.fn();
    const pdf=await extractPdfDocumentText({numPages:57,getPage:async n=>({
        getTextContent:async()=>{
            if(n===7)throw new Error('坏页');
            return {items:n===9?[]:[{str:'本页'+n}]};
        },cleanup,
    })},{onPageFailure:failed,onPageText:page});
    expect(pdf.emptyPages).toEqual([7,9]);
    expect(failed).toHaveBeenCalledWith(7,expect.any(Error));
    expect(page).toHaveBeenLastCalledWith(57,'本页57');
    expect(cleanup).toHaveBeenCalledTimes(57);
});
it('面试长于 40 条时保留开场回答、原题序与未问范围',()=>{
    const session:JobSession={id:'s',title:'模拟',createdAt:1,updatedAt:2,charId:'a',topic:'interview',
        interview:{questions:['一','二','三'],currentIndex:1,finished:false},
        messages:Array.from({length:65},(_,i)=>({role:i%2?'char':'user',content:i+'答'.repeat(580)+'结尾',ts:i})),
    };
    const pages=practicePages(session);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flat().map(m=>m.content.replace(/^\[记录 \d+\] /,''))).toEqual(session.messages.map(m=>m.content));
    expect(practiceEvidence(session)).toContain('第 2 题：二');
    expect(practiceEvidence(session)).toContain('尚未提问：第 3');
});

it('长简历解析按原文顺序读完并查到最后一段',async()=>{
    const source='经历一\n'+'经验'.repeat(18000)+'末页彩蛋';
    const replies:string[]=[];
    const result=await readResumeSections(source,async(_,input)=>{
        replies.push(input);
        return {digest:'摘要'+replies.length,direction:'求职',gaps:{strategy:[],resume:[]},strengths:[]};
    });
    expect(result.sections).toHaveLength(3);
    expect(result.sections.map(p=>source.slice(p.start,p.end)).join('')).toBe(source);
    expect(replies[2]).toContain('末页彩蛋');
    expect(replies[3]).toContain('摘要3');
});
