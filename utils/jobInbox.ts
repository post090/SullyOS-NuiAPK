import {isVisibleChatMessage} from './chatMessageVisibility';
import type {Message} from '../types';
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

export function fileSources(tx: IDBTransaction, ids: number[], planId: string, role: string, position: string) {
    const store = tx.objectStore('job_profile');
    for (const id of ids) {
        const req = store.get(sourceKey(planId,id));
        req.onsuccess = () => {
            const source: JobSource | undefined = req.result;
            if (!source || source.role !== role || source.skipped || source.position) return tx.abort();
            const original = tx.objectStore('messages').get(id);
            original.onsuccess = () => {
                const m: Message = original.result;
                if (!m || m.role !== 'user' || m.charId !== role || m.timestamp !== source.received || m.type !== source.kind || m.groupId) return tx.abort();
                store.put({...source,position});
            };
        };
    }
}

export function assignSource(db: IDBDatabase, source: JobSource, destination?: string, skip = false): Promise<void> {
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
                if (row.position !== source.position || row.skipped !== source.skipped) return tx.abort();
                const pending = {...row,position:undefined, skipped:skip};
                store.put(pending);
                if (destination) {
                    const p = tx.objectStore('job_positions').get(destination);
                    p.onsuccess = () => {
                        if (!p.result || (p.result.planId ?? 'main') !== source.planId) return tx.abort();
                        fileSources(tx,[source.message],source.planId,source.role,destination);
                    };
                }
            };
        };
    });
}
