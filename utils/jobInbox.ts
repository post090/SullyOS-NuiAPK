import {isVisibleChatMessage} from './chatMessageVisibility';
import type {Message,JobPosition} from '../types';
import type {JobPlans} from './jobPlans';
import {activePlan} from './jobPlans';

export type JobSource = {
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
};
const sourceKey = (planId: string, message: number) => 'source/' + planId + '/' + message;
export function isJobMaterial(type: Message['type'], content: string) {
    return ['image','chat_forward','collaboration_file'].includes(type) ||
        (type === 'text' && /求职|投递|面试|[一二三四终]面|初面|复试|笔试|岗位|招聘|应聘|简历|校招|秋招|春招|网申|猎头|录用|求职资料|入职|职位|薪资|上岸计划|\b(?:offer|JD|HR)\b/i.test(content));
}

export const canSubmit = (msg: Message, role: string) => msg.charId === role && msg.role === 'user' && !msg.groupId
    && isVisibleChatMessage(msg) && ['text','image','chat_forward','collaboration_file'].includes(msg.type);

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
                    const source: JobSource = {id:sourceKey(plan,message), planId:plan, role, message, received:m.timestamp, kind:m.type};
                    store.add(source);
                };
            }
        };
    });
}

export function receiveSource(tx: IDBTransaction, msg: Pick<Message,'charId'|'type'>, id: number, received: number) {
    const store = tx.objectStore('job_profile');
    const request = store.get('plans');
    request.onsuccess = () => {
        const plans: JobPlans | undefined = request.result;
        if (!plans) return;
        const scope = activePlan(plans).roles[msg.charId];
        if (!scope?.enabled || !scope.collect) return;
        const source: JobSource = {id:sourceKey(plans.active,id), role:msg.charId, planId:plans.active, kind:msg.type, message:id, received};
        store.add(source);
    };
}

export function readInbox(db: IDBDatabase, plan: string, role?: string): Promise<JobSource[]> {
    return new Promise((resolve, reject) => {
        const store = db.transaction('job_profile').objectStore('job_profile');
        const prefix = 'source/' + plan + '/';
        const req = store.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'));
        req.onsuccess = () => resolve((req.result as JobSource[]).filter(s => !role || s.role === role).sort((a,b) => b.message - a.message));
        req.onerror = () => reject(req.error);
    });
}

export const targets = (source: JobSource) => source.position ? [source.position,...source.additional ?? []] : [];

export type JobWrite = { before?: JobPosition; after: JobPosition; sources: number[] };
type Batch = {
    id: string;
    messages: number[];
    changes: { id: string; updatedAt: number; previous?: Partial<JobPosition> }[];
};

function link(tx: IDBTransaction, source: JobSource, ids: string[], batch?: string) {
    const req = tx.objectStore('messages').get(source.message);
    req.onsuccess = () => {
        const m: Message = req.result;
        if (!m || !canSubmit(m,source.role) || m.timestamp !== source.received || m.type !== source.kind) return tx.abort();
        tx.objectStore('job_profile').put({...source,position:ids[0],additional:ids.slice(1),batch,skipped:false});
    };
}

export function fileBatch(db: IDBDatabase, planId: string, role: string, revision: number, writes: JobWrite[]): Promise<void> {
    return new Promise((resolve,reject) => {
        const tx = db.transaction(['job_profile','job_positions','messages'],'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('委托、资料或岗位已变化，请核对本批资料'));
        const store = tx.objectStore('job_profile');
        const plans = store.get('plans');
        plans.onsuccess = () => {
            const scope = activePlan(plans.result).roles[role];
            if (plans.result.active !== planId || !scope?.enabled || !scope.collect || scope.revision !== revision) return tx.abort();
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
            return {id:after.id,updatedAt:after.updatedAt,previous};
        });
        const batch: Batch = {id:'batch/'+planId+'/'+crypto.randomUUID(), messages:[...links.keys()], changes};
        store.add(batch);
        for (const [id,ids] of links) {
            const req = store.get(sourceKey(planId,id));
            req.onsuccess = () => {
                const source: JobSource = req.result;
                if (!source || source.role !== role || source.skipped || source.position) return tx.abort();
                link(tx,source,ids,batch.id);
            };
        }
    });
}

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
            const batch: Batch = req.result;
            if (!batch || !batch.messages.includes(source.message)) return tx.abort();
            const created = new Set(batch.changes.filter(c => !c.previous).map(c => c.id));
            const positions = tx.objectStore('job_positions');
            for (const change of batch.changes) {
                const get = positions.get(change.id);
                get.onsuccess = () => {
                    const row: JobPosition = get.result;
                    if (!row || row.planId !== source.planId || row.updatedAt !== change.updatedAt) return tx.abort();
                    if (change.previous) positions.put({...row,...change.previous});
                    else positions.delete(row.id);
                };
            }
            const prefix = 'source/'+source.planId+'/';
            const inbox = store.getAll(IDBKeyRange.bound(prefix,prefix+'\uffff'));
            inbox.onsuccess = () => {
                const receipts: JobSource[] = inbox.result;
                const own = receipts.filter(row => row.batch === batch.id);
                if (own.length !== batch.messages.length || receipts.some(row => row.batch !== batch.id && targets(row).some(id => created.has(id)))) return tx.abort();
                for (const row of own) store.put({...row,position:undefined,additional:undefined,batch:undefined});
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
                if (!row || row.batch !== source.batch || row.skipped !== source.skipped || JSON.stringify(targets(row)) !== JSON.stringify(targets(source))) return tx.abort();
                const ids = typeof destination === 'string' ? [destination] : destination ?? [];
                if (row.batch) {
                    const get = store.get(row.batch);
                    get.onsuccess = () => {
                        const batch: Batch = get.result;
                        for (const id of batch.messages) {
                            if (id === row.message) continue;
                            const sibling = store.get(sourceKey(source.planId,id));
                            sibling.onsuccess = () => store.put({...sibling.result,batch:undefined});
                        }
                        store.delete(batch.id);
                    };
                }
                if (!ids.length) return void store.put({...row,position:undefined,additional:undefined,batch:undefined,skipped:skip});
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
