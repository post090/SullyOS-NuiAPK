import {hashBlob} from '@rei-standard/blob-store';
import {readDocumentReceipt} from './jobDocumentReceipt';
import type {JobNote,JobPosition,JobProfile,JobResume,JobSession,Message} from '../types';
import {openDB,DB} from './db';
import {openBackupArchiveWriter} from './backupArchiveWriter';
import {openBackupZip} from './backupZipReader';
import {dataUrlToBlob,getBlobForRef,isBlobRef,putImageBlobDeduped} from './blobRef';
import {currentSource,evidenceKey,jobDocumentText,jobFacts,sourceKey,targets,type JobSource} from './jobInbox';
import {readJobArchive} from './jobArchive';
import {initialPlans,type JobPlan,type JobPlans} from './jobPlans';
import {shareOrDownloadBlob} from './shareExport';
import {exportStamp} from './jobNoteExport';

type Piece={text:string;image?:string};
type RecordKind='job_positions'|'job_notes'|'job_resumes'|'job_sessions'|'profile'|'receipt';
type Entry={kind:RecordKind;id:string;digest:string};
type Index={format:'sully-job-round';version:1;title:string;entries:Entry[];media:{type:string;hash:string}[];missing:number[]};
type Row=Record<string,any>;
const stores=['job_positions','job_notes','job_sessions','job_resumes'] as const;
const catalog='job_profile';
const invalid=()=>new Error('求职备份有缺失或格式不正确，未加入归档');
const checksum=async (text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
async function read<T>(store:string,id:string){
    const db=await openDB();
    return new Promise<T>((resolve,reject)=>{
        const req=db.transaction(store).objectStore(store).get(id);
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
    });
}

export async function readJobEvidence(row:JobSource):Promise<Piece[]>{
    if(row.archived){
        const evidence=await read<{pieces:Piece[]}>(catalog,evidenceKey(row.planId,row.message));
        return evidence.pieces;
    }
    const msg=await DB.getMessageById(row.message);
    if(!msg || !currentSource(row,msg))return [];
    if(msg.type==='collaboration_file'){
        if(row.id!==sourceKey(row.planId,row.message))return [];
        const text=await jobDocumentText(msg,row.planId);
        return text?[{text}]:[];
    }
    if(msg.type==='image')return [{text:'原图',image:msg.content}];
    if(msg.type==='chat_forward'){
        const messages:Message[]=JSON.parse(msg.content).messages;
        return messages.map((p,i)=>p.type==='image'?{text:'转发第 '+(i+1)+' 条',image:p.content}:
            {text:(i+1)+'　'+(p.role==='user'?'我':'对方')+'　'+(p.type==='text'?p.content:'['+p.type+']')});
    }
    return [{text:msg.content}];
}

function fields(row:Row,keys:string) {
    const result:Row={};
    for(const k of keys.split(' ')){
        const v=row[k];
        if(v==null)continue;
        if(!['boolean','number','string'].includes(typeof v))throw invalid();
        result[k]=v;
    }
    return result;
}
function strings(values?:string[]){
    if(values===undefined)return;
    if(!Array.isArray(values)||values.some(s=>typeof s!=='string'))throw invalid();
    return values;
}
function noteFields(n:JobNote):Row {
    return {...fields(n,'id title content kind positionId sessionId charId createdAt updatedAt'),
        positionIds:strings(n.positionIds),tags:strings(n.tags)};
}
function positionFields(p:JobPosition):Row{
    return {...fields(p,'id code title stage deadlineAt submittedAt submittedResumeId nextStep companyNameLocal jd hrName projectName location salary notes interviewAt waitingSince codeLocked charId createdAt updatedAt'),
        manualFields:strings(p.manualFields),timeline:p.timeline.map(t=>fields(t,'ts stage note')),
        rounds:p.rounds?.map(r=>fields(r,'id kind index status at')),
        finishedStep:p.finishedStep&&fields(p.finishedStep,'key text at')};
}
function sessionFields(s:JobSession):Row {
    return {...fields(s,'id charId topic positionId title createdAt updatedAt'),
        messages:s.messages.map(m=>fields(m,'role content ts')),
        interview:s.interview&&{...fields(s.interview,'currentIndex finished evaluationIndex expressionReview'),questions:strings(s.interview.questions)},
        practiceTarget:s.practiceTarget&&fields(s.practiceTarget,'kind resumeId positionId mode extraPrompt'),
        pendingReview:s.pendingReview&&noteFields(s.pendingReview)};
}
function profileFields(p:JobProfile):Row {
    return {...fields(p,'resumeId autoDirection direction resumeDigest updatedAt'),
        strengths:p.strengths.map(s=>fields(s,'id text source')),gaps:p.gaps.map(g=>fields(g,'id text kind source'))};
}
function resumeFields(r:JobResume):Row{
    return {...fields(r,'id name rawText digest sectionText sourceFormat createdAt'),receipt:readDocumentReceipt(r.receipt),
        sections:r.sections?.map(p=>fields(p,'start end digest'))};
}
const project={job_positions:positionFields,job_notes:noteFields,job_resumes:resumeFields,job_sessions:sessionFields,profile:profileFields};

export async function backupJobRound(plan:JobPlan){
    const {entries,positions,profile,sources}=await readJobArchive(plan);
    const writer=await openBackupArchiveWriter({limitMemoryFallback:true});
    const index:Index={format:'sully-job-round',version:1,title:plan.title,entries:[],media:[],missing:[]};
    const append=async(kind:RecordKind,id:string,row:Row)=>{
        const text=JSON.stringify(row);
        await writer.add('rows/'+index.entries.length+'.json',text);
        index.entries.push({kind,id,digest:await checksum(text)});
    };
    const refs=new Map<string,string>();
    const saveImage=async (ref:string)=>{
        if(refs.has(ref))return refs.get(ref);
        const blob=isBlobRef(ref)?await getBlobForRef(ref):ref.startsWith('data:image/')?dataUrlToBlob(ref):undefined;
        if(!blob || !/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i.test(blob.type))return;
        const id=String(index.media.length);
        await writer.add('images/'+id,blob,{compression:'STORE'});
        if(isBlobRef(ref))refs.set(ref,id);
        index.media.push({type:blob.type,hash:await hashBlob(blob)});
        return id;
    };
    try{
        if(profile)await append('profile',plan.id,profileFields(profile));
        for(const p of positions)await append('job_positions',p.id,positionFields(p));
        for(const kind of ['job_notes','job_resumes','job_sessions'] as const){
            for(const record of entries[kind]){
                const raw=await read<any>(kind,record.id);
                if(!raw||(raw.planId??'main')!==plan.id || (raw.updatedAt??raw.createdAt)!==record.ts)throw new Error('求职资料已变化，请重新备份');
                await append(kind,record.id,project[kind](raw));
            }
        }
        for(const source of sources){
            const pieces=await readJobEvidence(source);
            let missing=!pieces.length;
            for(const piece of pieces)if(piece.image){
                piece.image=await saveImage(piece.image);
                if(!piece.image)missing=true;
            }
            if(missing)index.missing.push(source.message);
            await append('receipt',String(source.message),{
                ...fields(source,'kind role received skipped duplicateOf replyTo issue'),positions:targets(source),receipt:readDocumentReceipt(source.receipt),
                evidence:source.evidence?.map(e=>({position:e.position,fields:e.fields})),pieces,
                review:!!source.review,missing,
            });
        }
        await writer.add('round.json',JSON.stringify(index));
        return {archive:await writer.close(),missing:index.missing};
    }catch(error){await writer.abort();throw error;}
}

export async function shareJobRound(plan:JobPlan,approveMissing:(ids:number[])=>Promise<boolean>){
    const {archive,missing}=await backupJobRound(plan);
    try{
        if(missing.length&&!await approveMissing(missing))return 'cancelled';
        return await shareOrDownloadBlob({blob:archive.blob,fileName:'上岸计划_本轮备份_'+exportStamp()+'.zip',
            nativeChunked:true,shareTitle:'上岸计划本轮备份',preferDownloadOnWeb:true});
    }finally{await archive.dispose();}
}

type Staged={store:typeof stores[number]|'job_profile';value:Row};
function validateShape(kind:RecordKind,row:Row){
    const required:Record<RecordKind,string>={
        job_positions:'id code title stage',job_notes:'id title kind content',job_sessions:'id title topic charId',
        job_resumes:'id name rawText sourceFormat',profile:'direction resumeDigest',receipt:'kind role',
    };
    if(required[kind].split(' ').some(k=>typeof row[k]!=='string'))throw invalid();
    if(kind==='job_positions'&&!['watching','applied','written','interview','offer_talk','offer','rejected'].includes(row.stage))throw invalid();
    if(kind==='job_sessions'&&(!Array.isArray(row.messages)||row.messages.some((m:Row)=>typeof m.content!=='string'||!['char','user'].includes(m.role))
        ||row.interview&&!Array.isArray(row.interview.questions)))throw invalid();
    if(kind==='receipt'&&(!['text','image','chat_forward','collaboration_file'].includes(row.kind)||!Array.isArray(row.pieces)))throw invalid();
}
const readIndex=(raw:string):Index=>{
    const index:Index=JSON.parse(raw);
    if(index.format!=='sully-job-round'||index.version!==1||typeof index.title!=='string'||!index.title.trim()
        ||!Array.isArray(index.media)||!Array.isArray(index.entries)||!Array.isArray(index.missing))throw invalid();
    const ids=new Set<string>();
    for(const entry of index.entries){
        const key=entry.kind+'/'+entry.id;
        if(![...stores,'receipt','profile'].includes(entry.kind)||typeof entry.id!=='string'||!entry.id||ids.has(key))throw invalid();
        ids.add(key);
    }
    return index;
};

function writeStage(db:IDBDatabase,id:string,rows:Staged[],digest:string){
    return new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(catalog,'readwrite');
        tx.onabort=()=>reject(tx.error);
        tx.oncomplete=()=>resolve();
        tx.objectStore(catalog).put({id,rows,digest});
    });
}

function finishRestore(db:IDBDatabase,planId:string,title:string,prefix:string,count:number){
    return new Promise<JobPlans>((resolve,reject)=>{
        const tx=db.transaction([catalog,...stores],'readwrite');
        const profiles=tx.objectStore(catalog);
        const req=profiles.get('plans');
        let plans:JobPlans;
        tx.onabort=()=>reject(tx.error??invalid());
        tx.oncomplete=()=>resolve(plans);
        req.onsuccess=()=>{
            plans=req.result??initialPlans();
            const range=IDBKeyRange.bound(prefix,prefix+'\uffff');
            if(plans.entries.some(p=>p.id===planId)){profiles.delete(range);return;}
            const page=profiles.openCursor(range);
            let copied=0;
            page.onsuccess=()=>{
                const row=page.result;
                if(!row){
                    if(copied!==count)return tx.abort();
                    plans.entries.push({id:planId,title,roles:{}});
                    profiles.put(plans);
                    return;
                }
                for(const part of row.value.rows as Staged[]){
                    if(![catalog,...stores].includes(part.store) || !(part.value.planId===planId || part.value.id.startsWith('evidence/'+planId+'/')))return tx.abort();
                    tx.objectStore(part.store).add(part.value);
                }
                copied++;
                row.delete();
                row.continue();
            };
        };
    });
}

export async function restoreJobRound(blob:Blob,onProgress?:(done:number,total:number)=>void){
    const zip=await openBackupZip(blob);
    try{
        const info=zip.file('round.json');
        if(!info)throw new Error('请选择上岸计划的本轮备份文件');
        const raw=await info.async('string');
        const index=readIndex(raw);
        const digest=await checksum(raw);
        const planId='archive-'+digest;
        const db=await openDB();
        const plans=await DB.getJobPlans();
        if(plans.entries.some(p=>p.id===planId))return {plans,duplicate:true,missing:index.missing.length};
        const prefix='restore-job/'+digest+'/';
        const entryIds=new Map(index.entries.map(({kind,id},i)=>[kind+'/'+id,planId+'-'+i]));
        const map=(kind:RecordKind,source?:string)=>source?entryIds.get(kind+'/'+source):undefined;
        const job=(id?:string)=>map('job_positions',id);
        const receipts=new Map(index.entries.filter(e=>e.kind==='receipt').map((e,i)=>[e.id,-1-i]));
        const note=(row:Row)=>({...row,planId,positionId:job(row.positionId),
            positionIds:row.positionIds?.map(job).filter(Boolean),sessionId:map('job_sessions',row.sessionId)});
        const refs=new Map<number,string>();
        const image=async (value?:string)=>{
            if(value===undefined)return;
            const i=Number(value);
            if(!Number.isSafeInteger(i)||i<0||i>=index.media.length)throw invalid();
            const {type,hash}=index.media[i];
            if(!/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/i.test(type))throw invalid();
            if(refs.has(i))return refs.get(i);
            const file=zip.file('images/'+i);
            if(!file)throw invalid();
            const blob=await (file.pagedBlob?.()??file.async('blob'));
            const original=blob.slice(0,blob.size,type);
            if(await hashBlob(original)!==hash)throw invalid();
            const {token}=await putImageBlobDeduped(original);
            refs.set(i,token);
            return token;
        };
        for(const [i,entry] of index.entries.entries()){
            const {kind}=entry;
            const file=zip.file('rows/'+i+'.json');
            if(!file)throw invalid();
            const rawRow=await file.async('string');
            if(await checksum(rawRow)!==entry.digest)throw invalid();
            const previous=await read<{digest:string;rows:Staged[]}>(catalog,prefix+i);
            if(previous?.digest===entry.digest){
                const pieces:Piece[]=previous.rows.find(r=>r.value.pieces)?.value.pieces??[];
                let complete=true;
                for(const part of pieces)if(part.image && !await getBlobForRef(part.image))complete=false;
                if(complete){
                    onProgress?.(i+1,index.entries.length);
                    continue;
                }
            }
            const row=JSON.parse(rawRow);
            validateShape(kind,row);
            const staged:Staged[]=[];
            if(kind==='receipt'){
                const message=receipts.get(entry.id)!;
                const pieces:Piece[]=[];
                for(const part of row.pieces){
                    if(typeof part.text!=='string')throw invalid();
                    pieces.push({text:part.text,image:await image(part.image)});
                }
                const [position,...additional]=(strings(row.positions)??[]).flatMap(id=>job(id)??[]);
                const evidence=row.evidence?.flatMap((e:Row)=>{
                    const position=job(e.position);
                    return position?[{position,fields:strings(e.fields)?.filter(f=>jobFacts.includes(f as any))??[]}]:[];
                });
                const source:JobSource={
                    ...fields(row,'skipped issue'),role:row.role,kind:row.kind,received:row.received,receipt:readDocumentReceipt(row.receipt),
                    id:sourceKey(planId,message),planId,message,archived:true,position,additional,evidence,
                    duplicateOf:receipts.get(String(row.duplicateOf)),replyTo:receipts.get(String(row.replyTo)),
                    ...(row.review&&{issue:'原归属待核对'}),...(row.missing&&{issue:'备份时缺少部分原件'}),
                };
                staged.push({store:catalog,value:source},{store:catalog,value:{id:evidenceKey(planId,message),pieces}});
            }else{
                const data=project[kind](row);
                const id=map(kind,entry.id)!;
                let value:Row={...data,id,planId};
                if(kind==='profile')value={...value,id:planId,resumeId:map('job_resumes',data.resumeId)};
                if(kind==='job_positions')value.submittedResumeId=map('job_resumes',data.submittedResumeId);
                if(kind==='job_notes')value=note(value);
                if(kind==='job_sessions'){
                    value.positionId=job(data.positionId);
                    value.memorySyncedCount=value.messages.length;
                    if(data.practiceTarget)value.practiceTarget={...data.practiceTarget,positionId:job(data.practiceTarget.positionId),resumeId:map('job_resumes',data.practiceTarget.resumeId)};
                    if(data.pendingReview)value.pendingReview=note({...data.pendingReview,id:'jnote-eval-'+id,sessionId:entry.id});
                }
                staged.push({store:kind==='profile'?catalog:kind,value});
            }
            await writeStage(db,prefix+i,staged,entry.digest);
            onProgress?.(i+1,index.entries.length);
        }
        return {plans:await finishRestore(db,planId,index.title,prefix,index.entries.length),duplicate:false,missing:index.missing.length};
    } finally {await zip.close();}
}
