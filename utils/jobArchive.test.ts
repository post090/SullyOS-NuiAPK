import {beforeEach,expect,it,vi} from 'vitest';
import {DB,openDB} from './db';
import {initialPlans} from './jobPlans';
import {createJobArchive,shareJobArchive} from './jobArchive';
import {openBackupZip} from './backupZipReader';
import {exportTextEntries} from './jobNoteExport';
import {shareOrDownloadBlob} from './shareExport';

vi.mock('./shareExport',()=>({shareOrDownloadBlob:vi.fn(async()=>'cancelled')}));

beforeEach(async()=>{
    const db=await openDB();
    const tx=db.transaction(['job_positions','job_profile','job_sessions','job_notes','job_resumes','messages'],'readwrite');
    for(const store of Array.from(tx.objectStoreNames)) tx.objectStore(store).clear();
    vi.clearAllMocks();
});

it('直接导出归档轮，不激活、不导出凭据、角色编号、私聊原件或私人字段，选项只作用于这次分享',async()=>{
    const role='private-role';
    const main=initialPlans().entries[0];
    const id=await DB.saveMessage({role:'user',type:'text',content:'原件不应发出',charId:role});
    const db=await openDB();
    db.transaction('job_profile','readwrite').objectStore('job_profile').put({id:'source/main/'+id,message:id,planId:'main',role,position:'a',kind:'text',
        received:111, evidence:[{position:'a',fields:['title','salary']}],secret:'忽略额外字段'});
    await DB.saveJobPosition({id:'a',stage:'watching',code:'Z',title:'系统策划',companyNameLocal:'机密单位',hrName:'联系人小王',createdAt:1,
        timeline:[{ts:1,stage:'watching',note:'机密单位'}],jd:'JD 联系人小王 13900123456',charId:role,updatedAt:2,submittedResumeId:'cv',salary:'面议示例'});
    await DB.saveJobSession({id:'t',topic:'interview',title:'模拟练习',positionId:'a',createdAt:2,updatedAt:4,charId:role,
        messages:[{content:'练习正文 联系人小王',ts:3,role:'user',voiceKey:'本机音频'}]});
    await DB.saveJobNote({id:'n',kind:'eval',title:'评价',positionIds:['a'],sessionId:'t',charId:role,createdAt:4,content:'机密单位 联系人小王 13900123456 user@test.com 面议示例'});
    await DB.saveJobResume({id:'cv',name:'策划简历',sourceFormat:'txt',rawText:'简历正文',createdAt:1});
    const second=await DB.changeJobPlan('main',{create:'另一次求职'});
    await DB.saveJobNote({id:'x',kind:'note',title:'别的计划',createdAt:4,content:'另一轮内容',charId:role});
    const summary={practice:false,resume:false,salary:false};
    const read=async(all:boolean)=>{
        const archive=await createJobArchive(main,all?{practice:true,resume:true,salary:true}:summary);
        try{
            const zip=await openBackupZip(archive.blob);
            try{
                const combined=(await Promise.all(Object.values(zip.files).map(e=>e.async('string')))).join('\n');
                const index=JSON.parse(await zip.file('index.json')!.async('string'));
                expect(index.receipts).toMatchObject([{state:'已关联',positions:['P1']}]);
                expect(index.files.find((f:any)=>f.path==='笔记/N1.txt')).toMatchObject({positions:['P1']});
                expect(combined).toContain('系统策划');
                expect(combined).not.toMatch(/private-role|另一轮内容|机密单位|联系人小王|13900123456|user@test.com|原件不应发出|本机音频|忽略额外字段/);
                return combined;
            }finally{await zip.close();}
        }finally{await archive.dispose();}
    };
    expect(await read(false)).not.toMatch(/练习正文|简历正文|面议示例/);
    const all=await read(true);
    for(const text of ['面议示例','练习正文','简历正文','简历/R1.txt','练习/T1.txt'])expect(all).toContain(text);
    expect((await DB.getJobPlans()).active).toBe(second.active);
    expect(await shareJobArchive(main,summary)).toBe('cancelled');
    expect(shareOrDownloadBlob).toHaveBeenCalledWith(expect.objectContaining({nativeChunked:true}));
});

it('导出同名条目不互相覆盖，系统取消不报已下载',async()=>{
    expect(await exportTextEntries([{name:'同名',text:'原文'},{name:'同名',text:'第二份'}],{zipBaseName:'测试',shareTitle:'笔记'})).toBe('cancelled');
    const data=vi.mocked(shareOrDownloadBlob).mock.calls[0][0];
    const zip=await openBackupZip(data.blob);
    try{
        expect(await zip.file('同名.txt')!.async('string')).toBe('原文');
        expect(await zip.file('同名(2).txt')!.async('string')).toBe('第二份');
    }finally{await zip.close();}
});
