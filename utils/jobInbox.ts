import {blobStore} from './blobStore';
import {isVisibleChatMessage} from './chatMessageVisibility';
import type {Message,JobPosition,JobDocumentReceipt} from '../types';
import {readDocumentReceipt} from './jobDocumentReceipt';
import type {JobPlans} from './jobPlans';
import {activePlan,canOrganize} from './jobPlans';
import {currentJobBatch,enqueueJobSource,isPendingSource,type JobRetry} from './jobQueue';
export {isPendingSource,nextJobBatch} from './jobQueue';

export const jobFieldLabels = {
    code:'代号', title:'岗位名', projectName:'项目', location:'地点', stage:'阶段',
    jd:'岗位描述', salary:'薪资', notes:'岗位笔记', nextStep:'下一步', deadlineAt:'投递截止',
    interviewAt:'面试时间', submittedAt:'提交状态', submittedResumeId:'投递简历', waitingSince:'等反馈', rounds:'面试与笔试',
} as const;
export type JobFact = keyof typeof jobFieldLabels;
export const jobFacts = Object.keys(jobFieldLabels) as JobFact[];

export function manualJobEdit(after: JobPosition, before?: JobPosition): JobPosition {
    const fields = new Set(before?.manualFields);
    for (const key of jobFacts) {
        if (before ? before[key] !== after[key] : key !== 'stage' && after[key] !== undefined) fields.add(key);
    }
    return {...after,manualFields:[...fields],updatedAt:before ? Math.max(after.updatedAt,before.updatedAt+1) : after.updatedAt};
}

export type JobSource = {
    receipt?: JobDocumentReceipt;
    assignment?: string;
    id: string;
    planId: string;
    role: string;
    message: number;
    received: number;
    kind: Message['type'];
    position?: string;
    additional?: string[];
    batch?: string;
    skipped?: boolean;
    fingerprint?: string;
    jobCopy?: string;
    length?: number;
    archived?:boolean;
    duplicateOf?: number;
    review?: string;
    issue?: string;
    blocked?: 'changed' | 'missing' | 'incomplete';
    evidence?: { position: string; fields: JobFact[]; updatedAt?:number }[];
    replyTo?: number;
};
export const evidenceKey=(plan:string,id:number)=>'evidence/'+plan+'/'+id;
export const sourceKey = (planId: string, message: number) => 'source/' + planId + '/' + message;
export const sourceRange = (planId: string) => IDBKeyRange.bound('source/'+planId+'/', 'source/'+planId+'/\uffff');
const jobFollowUp = (text:string) => /改期|改到|提前|延期|截止|改成|推迟|(?:^|[，。\s])(?:补充|更新)(?:说明|资料|材料|通知)?\s*[：:，,]|(?:补交|请带|请携带|需要带|另附).*(?:作品|证件|材料|附件|样张|简历|原件)/.test(text);
export function isJobMaterial(type: Message['type'], content: string, quoted?: Pick<Message,'type'|'content'|'role'>):boolean {
    if(type==='text'&&quoted?.role==='user'&&isJobMaterial(quoted.type,quoted.content)&&
        (jobFollowUp(content)||/补充|更新/.test(content)))return true;
    return ['image','chat_forward','collaboration_file'].includes(type) ||
        (type === 'text' && /求职|投递|面试|[一二三四终]面|初面|复试|笔试|岗位|招聘|应聘|简历|校招|秋招|春招|网申|猎头|录用|求职资料|入职|职位|薪资|上岸计划|面邀|作品集提交|\b(?:offer|JD|HR)\b/i.test(content));
}

export const canSubmit = (msg: Message, role: string) => msg.charId === role && msg.role === 'user' && !msg.groupId
    && isVisibleChatMessage(msg) && ['text','image','chat_forward','collaboration_file'].includes(msg.type);

function contentKey(text: string) {
    let hash = 2166136261;
    for (let i=0; i<text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return text.length + '-' + (hash >>> 0).toString(36);
}

export function currentSource(row: JobSource, m: Message | undefined) {
    return !!m && canSubmit(m,row.role) && m.timestamp === row.received && m.type === row.kind
        && (!row.fingerprint || row.fingerprint === contentKey(m.content));
}

export function isForwardImage(value:unknown):value is string {
    return typeof value==='string' && (/^data:image\/[a-z0-9.+-]+;base64,.+/i.test(value)||blobStore.isRef(value));
}

export async function jobTextHash(text:string){
    const value=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(value),n=>n.toString(16).padStart(2,'0')).join('');
}

function fileReference(msg:Message) {
    const {collaborationAssetId:asset,collaborationSessionId:session,collaborationMessageId:item,collaborationAttachmentKind:kind}=msg.metadata ?? {};
    if(msg.type!=='collaboration_file' || kind==='installable' ||
        ![msg.charId,session,item,asset].every(id=>typeof id==='string' && id.trim()))return;
    return [msg.charId,session,item,asset] as const;
}

export async function jobFileIdentity(planId:string,msg:Message):Promise<string|undefined> {
    const ref=fileReference(msg);
    if(planId && ref)return jobTextHash(JSON.stringify([planId,...ref]));
}

export async function jobDocumentText(msg:Message,planId?:string):Promise<string|undefined> {
    const ref=fileReference(msg);
    if(!ref)return;
    const {CollaborationStore}=await import('../features/collaboration/store');
    const original=await CollaborationStore.documentText(...ref);
    if(original!==null)return original;
    if(!planId)return;

    const {openDB,requestResult}=await import('./db');
    const tx=(await openDB()).transaction(['job_profile','messages']);
    const store=tx.objectStore('job_profile');
    const [row,current,evidence]=await Promise.all([
        requestResult<JobSource|undefined>(store.get(sourceKey(planId,msg.id))),
        requestResult<Message|undefined>(tx.objectStore('messages').get(msg.id)),
        requestResult(store.get(evidenceKey(planId,msg.id))),
    ]);
    if(!row?.jobCopy || row.archived || row.planId!==planId || row.message!==msg.id || row.role!==msg.charId ||
        !current || !currentSource(row,current) || !currentSource(row,msg) || current.content!==msg.content)return;
    const live=fileReference(current);
    if(!live || live.some((id,i)=>id!==ref[i]))return;
    if(evidence?.jobCopy!==row.jobCopy || !Array.isArray(evidence.pieces) || evidence.pieces.length!==1)return;
    const piece=evidence.pieces[0];
    if(typeof piece?.text!=='string' || !piece.text.trim() || Object.keys(piece).length!==1)return;
    const identity=await jobFileIdentity(planId,current);
    if(identity && await jobTextHash(identity+piece.text)===row.jobCopy)return piece.text;
}

function unreadable(msg:Message) {
    if (msg.type==='collaboration_file') {
        if(!msg.metadata?.collaborationAssetId || !msg.metadata?.collaborationSessionId || !msg.metadata?.collaborationMessageId)
            return '只有附件名，请用选文件补发正文';
        return;
    }
    if (msg.type!=='chat_forward') return;
    try {
        const forward=JSON.parse(msg.content);
        let length=0;
        for(const [index,row] of forward.messages.entries()) {
            if(row.type==='image'&&!isForwardImage(row.content)) return '转发第 '+(index+1)+' 条缺少原图';
            if(row.type==='collaboration_file') return '转发第 '+(index+1)+' 条只有附件名，请补发正文';
            const name=row.senderName || (row.role==='user' ? forward.fromUserName || '用户' : forward.fromCharName || '角色');
            length+=name.length+row.content.length+5;
        }
        if(!length) return '没读到转发正文';
    } catch { return '没读到转发正文'; }
}

function jobEvidenceText(text:string) {
    if (/【求职资料】|招聘岗位|岗位职责|任职要求|职位描述|投递方式|投递截止|面试邀请|面试通知|面试时间|笔试通知|录用通知|招聘\S*(?:工程师|专员|经理|策划|设计师|实习生)/.test(text))return true;
    if (/(?:岗位|职位|招聘|面试|笔试|薪资|投递|JD|offer)\s*[：:]\s*\S|已投递\S|投递了\S|正在招聘|招聘中|收到面邀|参加面试/i.test(text))return true;
    return /面试|笔试|二面|三面|终面|投递|网申/.test(text) &&
        /\d+(?:月|日|号|点|时|[:：]\d+)|今天|明天|后天|周[一二三四五六日天]|改期|延期|通过|未过|截止/.test(text);
}
function hasJobEvidence(msg:Message) {
    if(msg.metadata?.jobDocument || msg.metadata?.jobDispatch)return false;
    if(msg.type==='text')return jobEvidenceText(msg.content);
    if(msg.type==='image')return typeof msg.metadata?.visionDescription==='string' && jobEvidenceText(msg.metadata.visionDescription);
    if(msg.type==='chat_forward')return JSON.parse(msg.content).messages.some((row:Message)=>row.type==='text' && jobEvidenceText(row.content));
    return false;
}

function addSource(tx: IDBTransaction, planId: string, msg: Message, manual = false, autoRevision?:number, followUp=false) {
    const store = tx.objectStore('job_profile');
    const row: JobSource = {
        id: sourceKey(planId,msg.id), planId, role: msg.charId, message: msg.id, received: msg.timestamp,
        ...(manual && {assignment:crypto.randomUUID()}),
        ...(msg.metadata?.jobDocument && {receipt:readDocumentReceipt(msg.metadata.jobReceipt)}),
        kind: msg.type, fingerprint:contentKey(msg.content), replyTo:msg.replyTo?.id, length:msg.content.length,
    };
    const issue=unreadable(msg);
    if (issue) {
        store.add({...row,issue,blocked:'incomplete'});
        return;
    }
    const automatic=autoRevision!==undefined && (followUp||hasJobEvidence(msg));
    // 短回复只在涉及自动请求时查重。
    if (!automatic && msg.type !== 'image' && msg.type !== 'chat_forward' && !(msg.type === 'text' && (msg.metadata?.jobDocument || msg.content.length >= 24))) {
        store.add(row);
        return;
    }
    const id = ['match',planId,encodeURIComponent(msg.charId),msg.type,row.fingerprint].join('/');
    const match = store.get(id);
    const remember = () => {
        store.put({id, message:msg.id});
        store.add(row);
        if(automatic && typeof window!=='undefined'){
            tx.addEventListener('complete',()=>enqueueJobSource(planId,msg.charId,autoRevision,msg.id));
        }
    };
    match.onsuccess = () => {
        if (!match.result || manual) return remember();
        const message = match.result.message;
        const source = store.get(sourceKey(planId,message));
        const original = tx.objectStore('messages').get(message);
        original.onsuccess = () => {
            const other: JobSource = source.result;
            if (!other || other.skipped || other.role !== msg.charId || other.replyTo!==row.replyTo || !currentSource(other,original.result)
                || original.result.content !== msg.content) return remember();
            store.add({...row,duplicateOf:message});
        };
    };
}

export function includeSources(db: IDBDatabase, plan: string, role: string, messages: number[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(['messages','job_profile'],'readwrite');
        tx.onabort = () => reject(tx.error ?? new Error('委托或原消息已变化，请重新核对'));
        tx.oncomplete = () => resolve();
        const store = tx.objectStore('job_profile');
        const req = store.get('plans');
        req.onsuccess = () => {
            const scope = activePlan(req.result).roles[role];
            if (req.result.active !== plan || !scope?.enabled || !scope.collect) return tx.abort();
            for (const message of messages) {
                const get = tx.objectStore('messages').get(message);
                get.onsuccess = () => {
                    const m: Message = get.result;
                    if (!m || !canSubmit(m,role)) return tx.abort();
                    addSource(tx,plan,m,true);
                };
            }
        };
    });
}

export type JobDelivery = {plan: string; role: string; revision: number; command?: true};

export function receiveSource(tx: IDBTransaction, msg: Omit<Message,'id'|'timestamp'>, id: number, received: number, delivery: true | JobDelivery) {
    const store = tx.objectStore('job_profile');
    const request = store.get('plans');
    request.onsuccess = () => {
        const plans: JobPlans | undefined = request.result;
        const scope = plans && activePlan(plans).roles[msg.charId];
        if (delivery !== true) {
            if (delivery.command && !scope && delivery.plan === 'main' && (!plans || plans.active === 'main') && delivery.revision === 0 && msg.charId === delivery.role) return;
            if (!scope?.enabled || plans?.active !== delivery.plan || msg.charId !== delivery.role || scope.revision !== delivery.revision) return tx.abort();
            if (delivery.command) return;
            if (!scope.collect) return tx.abort();
        }
        if (!plans || !scope?.enabled || !scope.collect) return;
        const message = {...msg,id,timestamp:received};
        if (canSubmit(message,msg.charId)) {
            // 带范围的文件由发送方在全部分段送达后决定是否整理。
            const automatic=delivery===true && scope.autoOrganize && canOrganize(scope);
            if(automatic && message.replyTo && message.type==='text' && !message.metadata?.jobDocument &&
                !message.metadata?.jobDispatch && jobFollowUp(message.content) && !jobEvidenceText(message.content)){
                const quoted=message.replyTo.id;
                const source=store.get(sourceKey(plans.active,quoted));
                const original=tx.objectStore('messages').get(quoted);
                original.onsuccess=()=>{
                    const row:JobSource|undefined=source.result;
                    const linked=!!row&&!row.skipped&&!row.blocked&&row.role===msg.charId&&currentSource(row,original.result)&&
                        (targets(row).length>0||hasJobEvidence(original.result));
                    addSource(tx,plans.active,message,false,scope.revision,linked);
                };
            }else addSource(tx,plans.active,message,false,automatic?scope.revision:undefined);
            if (typeof window !== 'undefined') tx.addEventListener('complete',()=>window.dispatchEvent(new CustomEvent('sully-job-updated')));
        }
    };
}

export function readInbox(db: IDBDatabase, plan: string, role?: string): Promise<JobSource[]> {
    return new Promise((resolve, reject) => {
        const store = db.transaction('job_profile').objectStore('job_profile');
        const req = store.getAll(sourceRange(plan));
        req.onsuccess = () => resolve((req.result as JobSource[]).filter(s => !role || s.role === role).sort((a,b) => b.message - a.message));
        req.onerror = () => reject(req.error);
    });
}

export const targets = (source: JobSource) => source.position ? [source.position,...source.additional ?? []] : [];

export type JobWrite = { before?: JobPosition; after: JobPosition; sources: number[] };
export type JobBatch = {
    id: string;
    deliveryId?:string;
    messages: number[];
    changes: { id: string; updatedAt: number; previous?: Partial<JobPosition>; clear?: (keyof JobPosition)[] }[];
};

export function releaseBatch(tx: IDBTransaction,row:JobSource) {
    const store=tx.objectStore('job_profile');
    const get=store.get(row.batch!);
    get.onsuccess=()=>{
        const batch: JobBatch=get.result;
        if (!batch) return tx.abort();
        for (const id of batch.messages) {
            if (id === row.message) continue;
            const sibling=store.get(sourceKey(row.planId,id));
            sibling.onsuccess=()=>{
                if(sibling.result?.batch!==batch.id) return tx.abort();
                store.put({...sibling.result,batch:undefined});
            };
        }
        store.delete(batch.id);
    };
}

export function link(tx: IDBTransaction, source: JobSource, ids: string[], batch?: string, evidence?: JobSource['evidence']) {
    const req=source.archived?tx.objectStore('job_profile').get(evidenceKey(source.planId,source.message)):tx.objectStore('messages').get(source.message);
    req.onsuccess=()=>{
        if(source.archived?!req.result:!currentSource(source,req.result))return tx.abort();
        tx.objectStore('job_profile').put({...source,assignment:crypto.randomUUID(),review:undefined,position:ids[0],additional:ids.slice(1),batch,skipped:false,duplicateOf:undefined,issue:undefined,
            evidence:evidence ?? source.evidence?.filter(item=>ids.includes(item.position))});
    };
}

export function fileBatch(db: IDBDatabase, planId: string, role: string, revision: number, writes: JobWrite[], review?:string, task?:JobRetry,
                          putReceipt?: {deliveryId:string;write:(tx:IDBTransaction)=>void}): Promise<void> {
    return new Promise((resolve,reject) => {
        const tables=['job_profile','job_positions','messages'];
        if(putReceipt)tables.push('assets');
        const tx = db.transaction(tables,'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('委托、资料或岗位已变化，请核对本批资料'));
        const store = tx.objectStore('job_profile');
        const plans = store.get('plans');
        plans.onsuccess = () => {
            const scope = activePlan(plans.result).roles[role];
            if (plans.result.active !== planId || !scope?.enabled || !scope.collect || !scope.inject.positions || !scope.aiPerms.posProgress || scope.revision !== revision) return tx.abort();
        };
        const links = new Map<number,string[]>();
        const positions = tx.objectStore('job_positions');
        const all = positions.getAll();
        all.onsuccess = () => {
            const current: JobPosition[] = all.result.filter(p => (p.planId ?? 'main') === planId);
            for (const {before,after} of writes) {
                if (before) {
                    if (!current.some(p => p.id === before.id && p.updatedAt === before.updatedAt)) return tx.abort();
                    positions.put(after);
                } else {
                    if (current.some(p => p.code === after.code && p.title === after.title)) return tx.abort();
                    positions.add(after);
                }
            }
        };
        const changes = writes.map(({before,after,sources}) => {
            for (const id of sources) {
                const ids = links.get(id) ?? [];
                ids.push(after.id);
                links.set(id,ids);
            }
            const keys = Object.keys(after) as (keyof JobPosition)[];
            const previous = before && Object.fromEntries(keys.filter(k => after[k] !== before[k]).map(k => [k,before[k]]));
            const clear = before && keys.filter(k => before[k] === undefined && after[k] !== undefined);
            return {id:after.id,updatedAt:after.updatedAt,previous,clear};
        });
        const batch: JobBatch = {id:'batch/'+planId+'/'+crypto.randomUUID(), messages:[...links.keys()], changes};
        if(putReceipt)batch.deliveryId=putReceipt.deliveryId;
        store.add(batch);
        if(review) {
            const check=store.get(review);
            check.onsuccess=()=>{
                const proposal=check.result;
                if(proposal?.kind!=='edit' || proposal.position!==writes[0].after.id || proposal.updatedAt!==writes[0].before?.updatedAt
                    || proposal.role!==role || proposal.revision!==revision || proposal.messages.length!==links.size || proposal.messages.some((id:number)=>!links.has(id))) return tx.abort();
                store.delete(review);
            };
        }
        for (const [id,ids] of links) {
            const req = store.get(sourceKey(planId,id));
            req.onsuccess = () => {
                const source: JobSource = req.result;
                if (!source || !currentJobBatch(task,source) || source.blocked || source.review!==review || source.role !== role || source.skipped || source.position || source.duplicateOf) return tx.abort();
                const evidence = writes.filter(w=>w.sources.includes(id)).map(({before,after}) => ({
                    position:after.id, updatedAt:after.updatedAt, fields:jobFacts.filter(key=>after[key] !== before?.[key]),
                }));
                link(tx,source,ids,batch.id,evidence);
            };
        }
        if(putReceipt){
            try{putReceipt.write(tx);}catch(error){tx.abort();reject(error);}
        }
    });
}

export function flagSources(db: IDBDatabase, plan: string, role: string, revision: number, ids: number[], issue: string, task?:JobRetry): Promise<void> {
    const tx = db.transaction('job_profile','readwrite');
    const store = tx.objectStore('job_profile');
    return new Promise((resolve,reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        const plans = store.get('plans');
        plans.onsuccess = () => {
            const current = activePlan(plans.result);
            if (current.id !== plan || current.roles[role]?.revision !== revision) return;
            for (const id of ids) {
                const read = store.get(sourceKey(plan,id));
                read.onsuccess = () => {
                    const row: JobSource = read.result;
                    if (row && currentJobBatch(task,row) && row.role === role && isPendingSource(row)) store.put({...row,issue});
                };
            }
        };
    });
}

export async function prepareJobRetry(db:IDBDatabase,scope:JobDelivery,ids:number[],automatic=false):Promise<number[]> {
    const documents:Message[]=[];
    const tx=db.transaction(['job_profile','messages'],'readwrite');
    const store=tx.objectStore('job_profile');
    const valid:number[]=[];
    await new Promise<void>((resolve,reject)=>{
        tx.onabort=()=>reject(tx.error ?? new Error('委托已变更，请重新打开上岸计划'));
        tx.oncomplete=()=>resolve();
        const plans=store.get('plans');
        plans.onsuccess=()=>{
            const access=plans.result && activePlan(plans.result).roles[scope.role];
            if(!access?.enabled || !access.collect || !access.inject.positions || !access.aiPerms.posProgress || plans.result.active!==scope.plan || access.revision!==scope.revision) return tx.abort();
            if(automatic && (!access.autoOrganize || !canOrganize(access)))return tx.abort();
            for(const id of ids) {
                const row=store.get(sourceKey(scope.plan,id));
                const original=tx.objectStore('messages').get(id);
                original.onsuccess=()=>{
                    const source:JobSource=row.result;
                    const msg:Message=original.result;
                    if(!source || source.role!==scope.role || !isPendingSource(source) || (automatic && source.issue)) return;
                    if(currentSource(source,msg)){
                        const issue=unreadable(msg);
                        if(issue) store.put({...source,issue,blocked:'incomplete'});
                        else {
                            if(msg.type==='collaboration_file')documents.push(msg);
                            valid.push(id);
                        }
                    } else if(msg && canSubmit(msg,scope.role) && msg.type===source.kind && msg.timestamp===source.received) {
                        store.put({...source,issue:'原消息已修改',blocked:'changed'});
                    } else store.put({...source,issue:'原消息已删除或不可见',blocked:'missing'});
                };
            }
        };
    });
    const missing:number[]=[];
    for(const msg of documents)if(!await jobDocumentText(msg,scope.plan))missing.push(msg.id);
    if(!missing.length)return valid;
    await flagSources(db,scope.plan,scope.role,scope.revision,missing,'没有找到当前角色可读的附件正文');
    return valid.filter(id=>!missing.includes(id));
}

export function useEditedSource(db:IDBDatabase,source:JobSource,preview:Message):Promise<void> {
    const tx=db.transaction(['job_profile','messages'],'readwrite');
    const store=tx.objectStore('job_profile');
    return new Promise((resolve,reject)=>{
        tx.onabort=()=>reject(tx.error ?? new Error('原件或归属又有变化，请重新核对'));
        tx.oncomplete=()=>resolve();
        const plans=store.get('plans');
        const row=store.get(source.id);
        const original=tx.objectStore('messages').get(source.message);
        original.onsuccess=()=>{
            const access=plans.result && activePlan(plans.result).roles[source.role];
            const msg:Message=original.result;
            const actual:JobSource=row.result;
            if(!access?.enabled || !access.collect || plans.result.active!==source.planId || !actual || actual.blocked!=='changed' ||
                actual.role!==source.role || actual.position || actual.skipped || actual.review || !msg || !canSubmit(msg,source.role) ||
                msg.timestamp!==actual.received || msg.type!==actual.kind || msg.id!==preview.id || msg.content!==preview.content) return tx.abort();
            store.delete(source.id);
            addSource(tx,source.planId,msg,true);
        };
    });
}

export type JobChatTask = {
    commandId?:number;
    dispatch?:string;
    plan: string;
    role: string;
    revision: number;
} & ({kind:'retry'; messages:number[]; attempt?:string; assignments?:Record<number,string>; attachments?:Record<number,string>} | {kind:'practice'; position:string});

export function undoBatch(db: IDBDatabase, source: JobSource): Promise<void> {
    return new Promise((resolve,reject) => {
        const tx = db.transaction(['job_profile','job_positions','job_sessions','job_notes'],'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('本批已有改动或新增关联，未撤销'));
        const store = tx.objectStore('job_profile');
        const plans = store.get('plans');
        plans.onsuccess = () => { if (plans.result.active !== source.planId) tx.abort(); };
        const req = store.get(source.batch!);
        req.onsuccess = () => {
            const batch: JobBatch = req.result;
            if (!batch || !batch.messages.includes(source.message)) return tx.abort();
            const created = new Set(batch.changes.filter(c => !c.previous).map(c => c.id));
            const positions = tx.objectStore('job_positions');
            for (const change of batch.changes) {
                const get = positions.get(change.id);
                get.onsuccess = () => {
                    const row: JobPosition = get.result;
                    if (!row || row.planId !== source.planId || row.updatedAt !== change.updatedAt) return tx.abort();
                    if (change.previous) {
                        const restored = {...row,...change.previous};
                        for (const field of change.clear ?? []) delete restored[field];
                        positions.put(restored);
                    }
                    else positions.delete(row.id);
                };
            }
            const prefix = 'source/'+source.planId+'/';
            const inbox = store.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff'));
            inbox.onsuccess = () => {
                const receipts: JobSource[] = inbox.result;
                const own = receipts.filter(row => row.batch === batch.id);
                if (own.some(row=>row.review) || own.length !== batch.messages.length || receipts.some(row => row.batch !== batch.id && targets(row).some(id => created.has(id)))) return tx.abort();
                for (const row of own) store.put({...row,assignment:crypto.randomUUID(),position:undefined,additional:undefined,batch:undefined,evidence:undefined});
                store.delete(batch.id);
            };
            if (created.size) for (const name of ['job_sessions','job_notes']) {
                const scan = tx.objectStore(name).openCursor();
                scan.onsuccess = () => {
                    const cursor = scan.result;
                    if (!cursor) return;
                    const row = cursor.value;
                    if (created.has(row.positionId) || created.has(row.practiceTarget?.positionId) || row.positionIds?.some((id:string) => created.has(id))) return tx.abort();
                    cursor.continue();
                };
            }
        };
    });
}

export function assignSource(db: IDBDatabase, source: JobSource, destination?: string | string[], skip = false): Promise<void> {
    return new Promise((resolve,reject) => {
        const tx = db.transaction(['job_profile','job_positions','messages'],'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('原消息或岗位已变更，请刷新'));
        const store = tx.objectStore('job_profile');
        const check = store.get('plans');
        check.onsuccess = () => {
            if (check.result.active !== source.planId) return tx.abort();
            const req = store.get(source.id);
            req.onsuccess = () => {
                const row: JobSource = req.result;
                if (!row || row.assignment !== source.assignment || row.review || row.role !== source.role || row.message !== source.message || row.planId !== source.planId || row.duplicateOf !== source.duplicateOf || row.batch !== source.batch || row.skipped !== source.skipped || JSON.stringify(targets(row)) !== JSON.stringify(targets(source))) return tx.abort();
                const ids = typeof destination === 'string' ? [destination] : destination ?? [];
                if (row.batch) releaseBatch(tx,row);
                if (!ids.length) return void store.put({...row,assignment:crypto.randomUUID(),position:undefined,additional:undefined,batch:undefined,skipped:skip,duplicateOf:undefined,issue:row.blocked ? row.issue : undefined,evidence:undefined});
                for (const id of ids) {
                    const p = tx.objectStore('job_positions').get(id);
                    p.onsuccess = () => {
                        if (!p.result || (p.result.planId ?? 'main') !== source.planId) tx.abort();
                    };
                }
                link(tx,row,ids);
            };
        };
    });
}
