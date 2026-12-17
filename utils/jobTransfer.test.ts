import {beforeEach,expect,it} from 'vitest';
import {DB,openDB} from './db';
import {initialPlans} from './jobPlans';
import {backupJobRound,restoreJobRound,readJobEvidence} from './jobTransfer';
import {isPendingSource,sourceKey} from './jobInbox';
import {getBlobForRef} from './blobRef';
import {createJobArchive} from './jobArchive';
import {openBackupZip} from './backupZipReader';
import JSZip from 'jszip';

const plan=initialPlans().entries[0];
const receipt={documentId:crypto.randomUUID(),part:1,parts:2,pages:['read','manual','skipped','recognized'] as const};
beforeEach(async()=>{
    const db=await openDB();
    const tx=db.transaction(['job_positions','job_profile','job_sessions','job_notes','job_resumes','messages'],'readwrite');
    for(const store of Array.from(tx.objectStoreNames))tx.objectStore(store).clear();
});
async function prepare(){
    const db=await openDB();
    const role='甲';
    await DB.saveMessage({charId:role,role:'user',type:'text',content:'私聊里的生活'});
    const files=['具体投递材料','data:image/png;base64,iVBORw0KGgo='];
    const ids=[];
    for(const [index,content] of files.entries()){
        const kind=index===0?'text':'image';
        const message=await DB.saveMessage({charId:role,role:'user',type:kind,content});
        const original=await DB.getMessageById(message);
        ids.push(message);
        db.transaction('job_profile','readwrite').objectStore('job_profile').put({
            id:sourceKey('main',message),planId:'main',role,message,kind,received:original!.timestamp,position:'one',
            receipt:kind==='text'?{...receipt,text:'不应打包'}:undefined,
            evidence:[{position:'one',fields:['stage']}],secret:'不应打包',batch:'旧的撤销批次',
        });
    }
    await DB.saveJobResume({id:'resume',name:'投递版',rawText:'经历',sourceFormat:'pdf',receipt:{...receipt,pages:[...receipt.pages],parts:1},createdAt:1});
    await DB.saveJobProfile({id:'main',resumeId:'resume',direction:'设计',strengths:[],gaps:[],resumeDigest:'方向',updatedAt:3});
    await DB.saveJobPosition({id:'one',code:'A',title:'策划',stage:'applied',timeline:[],charId:role,createdAt:2,updatedAt:3,submittedResumeId:'resume',companyNameLocal:'公司名'});
    await DB.saveJobSession({id:'sess',topic:'interview',title:'练习',charId:role,positionId:'one',practiceTarget:{kind:'position',positionId:'one',resumeId:'resume'},
        interview:{questions:['开场'],currentIndex:1,finished:true,expressionReview:'表达建议',evaluationParts:[{summary:'不应打包',fingerprint:'internal'}]},
        messages:[{content:'原练习',role:'user',ts:2,voiceKey:'缓存音频'}],createdAt:2,updatedAt:3});
    await DB.saveJobNote({id:'note',charId:role,content:'复盘内容',title:'面试',positionIds:['one'],sessionId:'sess',kind:'eval',createdAt:3});
    const active=await DB.changeJobPlan('main',{create:'下一轮'});
    return {active:active.active,ids};
}
it('整轮跨档恢复保留投递版本、原件、证据、练习和复盘，不串私聊、授权与当前轮',async()=>{
    const {active}=await prepare();
    const {archive,missing}=await backupJobRound(plan);
    try{
        expect(missing).toEqual([]);
        const zip=await openBackupZip(archive.blob);
        try{
            const text=(await Promise.all(Object.values(zip.files).filter(f=>f.name.endsWith('.json')).map(f=>f.async('string')))).join('');
            expect(text).not.toMatch(/私聊里的生活|缓存音频|旧的撤销批次|不应打包/);
            expect(text).toContain('具体投递材料');
        }finally{await zip.close();}
        const result=await restoreJobRound(archive.blob);
        expect(result.plans.active).toBe(active);
        const saved=result.plans.entries.at(-1)!;
        expect(saved.roles).toEqual({});
        const [resume]=await DB.getJobResumes(saved.id);
        const [position]=await DB.getJobPositions(saved.id);
        const [session]=await DB.getJobSessions(saved.id);
        const [note]=await DB.getJobNotes(saved.id);
        expect(resume.id).not.toBe('resume');
        expect(position).toMatchObject({submittedResumeId:resume.id,companyNameLocal:'公司名'});
        expect(session).toMatchObject({positionId:position.id,practiceTarget:{positionId:position.id,resumeId:resume.id}});
        expect(session.interview?.expressionReview).toBe('表达建议');
        expect(session.interview?.evaluationParts).toBeUndefined();
        expect(note).toMatchObject({positionIds:[position.id],sessionId:session.id});
        expect(await DB.getJobProfile(saved.id)).toMatchObject({resumeId:resume.id});
        const receipts=await DB.getJobInbox(saved.id);
        expect(receipts).toHaveLength(2);
        expect(receipts.find(r=>r.kind==='text')?.receipt).toEqual(receipt);
        expect((await DB.getJobResumes(saved.id))[0].receipt).toEqual({...receipt,parts:1});
        for(const row of receipts){
            expect(row.archived).toBe(true);
            expect(row.message).toBeLessThan(0);
            expect(isPendingSource(row)).toBe(false);
            expect(row.evidence?.[0].position).toBe(position.id);
            const [piece]=await readJobEvidence(row);
            if(row.kind==='text')expect(piece.text).toBe('具体投递材料');
            else expect((await getBlobForRef(piece.image!))?.size).toBe(8);
        }
        expect((await restoreJobRound(archive.blob)).duplicate).toBe(true);
        expect((await DB.getJobPlans()).entries).toHaveLength(3);
        expect((await DB.getRecentMessagesByCharId('甲',10))).toHaveLength(3);
        await DB.changeJobPlan(active,{activate:saved.id});
        await DB.assignJobSource(receipts[0],[]);
        const detached=(await DB.getJobInbox(saved.id))[0];
        await DB.assignJobSource(detached,[position.id]);
        expect((await DB.getJobInbox(saved.id))[0].position).toBe(position.id);
    }finally{await archive.dispose();}
});
it('中途退出没有半轮。重选同一份文件可恢复，修改过的行不发布',async()=>{
    await prepare();
    const {archive}=await backupJobRound(plan);
    try{
        await expect(restoreJobRound(archive.blob,done=>{if(done===2)throw new Error('中断');})).rejects.toThrow('中断');
        expect((await DB.getJobPlans()).entries).toHaveLength(2);
        const zip=await JSZip.loadAsync(await archive.blob.arrayBuffer());
        zip.file('rows/2.json','{}');
        await expect(restoreJobRound(new Blob([await zip.generateAsync({type:'arraybuffer'})]))).rejects.toThrow('未加入归档');
        expect((await DB.getJobPlans()).entries).toHaveLength(2);
        expect((await restoreJobRound(archive.blob)).duplicate).toBe(false);
    }finally{await archive.dispose();}
});
it('已撤回原件不去猜同名材料，普通整理包不能触发恢复',async()=>{
    const {ids}=await prepare();
    await DB.deleteMessage(ids[0]);
    const {archive,missing}=await backupJobRound(plan);
    try{expect(missing).toEqual([ids[0]]);}finally{await archive.dispose();}
    const report=await createJobArchive(plan,{practice:true,resume:true,salary:true});
    try{await expect(restoreJobRound(report.blob)).rejects.toThrow('请选择');}finally{await report.dispose();}
});
