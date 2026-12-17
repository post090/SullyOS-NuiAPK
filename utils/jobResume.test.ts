import {beforeEach,expect,it,vi} from 'vitest';
import JSZip from 'jszip';
import {DB,openDB} from './db';
import {assembleV2Backup,writeV2Backup} from './backupFormat';
import {interviewMaterials,parseResumeIntoProfile} from './jobProfileGen';
import {activePlan} from './jobPlans';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';
import type {APIConfig,CharacterProfile,FullBackupData,JobPosition,JobResume} from '../types';
const complete=vi.hoisted(()=>vi.fn());
vi.mock('./safeApi',async importOriginal=>({...await importOriginal<typeof import('./safeApi')>(),safeFetchJson:complete}));

const resume=(id:string):JobResume=>({planId:'main',id,name:id,rawText:'曾完成一次完整的版本迭代，跟进产品试用并组织每周成果演示。'+id,sourceFormat:'txt',createdAt:1});
const api={baseUrl:'https://example.invalid/v1',apiKey:'mock',model:'mock'} as APIConfig;
const reply=(digest:string)=>({choices:[{message:{content:JSON.stringify({digest,direction:'开发',strengths:[digest+'的优势'],gaps:{strategy:[],resume:[]}})}}]});
const a=resume('策划版'), b=resume('研发版');
const job:JobPosition={id:'job',charId:'c',code:'A',title:'策划',stage:'applied',timeline:[],createdAt:1,updatedAt:1,submittedResumeId:a.id};
async function reset(){
    const db=await openDB();
    const tx=db.transaction(['job_positions','job_profile','job_resumes'],'readwrite');
    for(const name of Array.from(tx.objectStoreNames))tx.objectStore(name).clear();
}
beforeEach(async()=>{
    await reset();
    complete.mockReset();
    await DB.saveJobResume(a);
    await DB.saveJobResume(b);
    await DB.saveJobPosition(job);
});
it('简历按投递版本选摘要，档案只带通用或这一版的条目，不混用最新一份',async()=>{
    await DB.saveJobProfile({id:'main',direction:'本人填写方向',strengths:[{id:'manual',source:'user',text:'手写优势'}],gaps:[],resumeDigest:'',updatedAt:1});
    complete.mockResolvedValueOnce(reply('策划用')).mockResolvedValueOnce(reply('研发用'));
    await parseResumeIntoProfile(a,api);
    await parseResumeIntoProfile(b,api);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(complete.mock.calls[0][4]).toMatchObject({purpose:'解析简历',appId:'job_hunt'});
    const data=await DB.exportFullData();
    const zip=new JSZip();
    await writeV2Backup(zip,{jobPositions:data.jobPositions,jobProfiles:data.jobProfiles,jobResumes:data.jobResumes});
    const archive=await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'}));
    const contents=await assembleV2Backup(archive,JSON.parse(await archive.file('manifest.json')!.async('string')));
    await reset();
    await DB.importFullData(contents as FullBackupData);
    const profile=await DB.getJobProfile(), files=await DB.getJobResumes(), plan=activePlan(await DB.getJobPlans());
    const [position]=await DB.getJobPositions();
    const materials=(list:JobResume[],pos?:JobPosition)=>interviewMaterials(plan,DEFAULT_JH_SETTINGS,{id:'c'} as CharacterProfile,[position],profile,list,pos);
    expect(profile).toMatchObject({resumeId:b.id,resumeDigest:'研发用',direction:'本人填写方向'});
    expect(materials(files,position).text).toContain('策划用');
    expect(materials(files,position).text).toContain('手写优势');
    expect(materials(files,position).text).not.toContain('研发用');
    expect(materials(files).text).toContain('研发用');
    expect(materials([a,b],position).text).not.toContain('研发用');
    expect(materials([b],position).text).not.toContain('研发用');
    plan.roles.c={enabled:true,aiPerms:DEFAULT_JH_SETTINGS.aiPerms,inject:{positions:true,notes:false,resume:'none',profile:false}};
    expect(materials(files,position).text).not.toMatch(/策划用|研发用|手写优势/);
});
it('删除前核对档案版本，只带走该版的自动分析，留住投递与自己修改的条目',async()=>{
    complete.mockResolvedValueOnce(reply('策划版自动内容')).mockResolvedValueOnce(reply('研发版自动内容'));
    const first=await parseResumeIntoProfile(a,api);
    const latest=await parseResumeIntoProfile(b,api);
    const [version]=(await DB.getJobResumes()).filter(r=>r.id===b.id);
    await expect(DB.deleteJobResume(version,first.updatedAt)).rejects.toThrow('已变化');
    expect((await DB.getJobResumes()).length).toBe(2);
    const edited={...latest,updatedAt:latest.updatedAt+1,direction:'人工方向',autoDirection:false,
        strengths:[...latest.strengths,{id:'u',text:'手写',source:'user' as const}],gaps:[{id:'c',text:'角色建议',source:'char' as const,kind:'strategy' as const}]};
    await DB.saveJobProfile(edited);
    await DB.deleteJobResume(version,edited.updatedAt);
    const after=await DB.getJobProfile();
    expect(after).toMatchObject({direction:'人工方向',resumeDigest:'',strengths:[{text:'手写'}],gaps:[{text:'角色建议'}]});
    expect(after?.resumeId).toBeUndefined();
    expect(await DB.getJobResumes()).toMatchObject([{id:a.id,digest:'策划版自动内容'}]);
    expect(await DB.getJobPositions()).toMatchObject([{submittedResumeId:a.id}]);
});
it('自动方向不跨投递版本，删掉唯一来源后不再用于练习',async()=>{
    complete.mockResolvedValueOnce(reply('研发用'));
    const profile=await parseResumeIntoProfile(b,api);
    const files=await DB.getJobResumes();
    const plan=activePlan(await DB.getJobPlans());
    expect(interviewMaterials(plan,DEFAULT_JH_SETTINGS,{id:'c'} as CharacterProfile,[job],profile,files,job).text).not.toContain('开发');
    await DB.deleteJobResume(files.find(r=>r.id===b.id)!,profile.updatedAt);
    expect(await DB.getJobProfile()).toMatchObject({direction:'',strengths:[],resumeDigest:''});
});
it('无效结果、删除和换轮时不会把旧摘要写给别的简历或复活原件',async()=>{
    complete.mockResolvedValueOnce(reply('有效版')).mockResolvedValueOnce(reply(''));
    await parseResumeIntoProfile(a,api);
    await expect(parseResumeIntoProfile(b,api)).rejects.toThrow('不完整');
    complete.mockImplementationOnce(async()=>{await DB.deleteJobResume(b,(await DB.getJobProfile())!.updatedAt);return reply('过期版');});
    await expect(parseResumeIntoProfile(b,api)).rejects.toThrow('变化');
    expect(await DB.getJobResumes()).toHaveLength(1);
    complete.mockImplementationOnce(async()=>{await DB.changeJobPlan('main',{create:'下一轮'});return reply('另一轮');});
    await expect(parseResumeIntoProfile(a,api)).rejects.toThrow('变化');
    expect((await DB.getJobProfile('main'))?.resumeDigest).toBe('有效版');
    expect(await DB.getJobProfile()).toBeNull();
    await expect(parseResumeIntoProfile(a,api)).rejects.toThrow('变更');
    expect(complete).toHaveBeenCalledTimes(4);
});
