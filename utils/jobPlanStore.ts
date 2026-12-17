import type { JobChatMessage, JobSession } from '../types';
import { activePlan, initialPlans, type JobAccess, type JobPlans } from './jobPlans';

const catalog = 'job_profile';
const getPlans = (tx: IDBTransaction, read: (p: JobPlans) => void) => {
    const req = tx.objectStore(catalog).get('plans');
    req.onsuccess = () => read(req.result ?? initialPlans());
};

export function readPlans(db: IDBDatabase): Promise<JobPlans> {
    const tx = db.transaction(catalog);
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('无法读取求职计划'));
        getPlans(tx, resolve);
    });
}

type PlanEdit = { create: string; resume?: string } | { activate: string } | { role: string; access: JobAccess; legacyEnabled?: boolean } | { rename: string };
export function changePlan(db: IDBDatabase, expected: string, edit: PlanEdit): Promise<JobPlans> {
    const resume = 'create' in edit ? edit.resume : undefined;
    const tx = db.transaction(resume ? [catalog,'job_resumes'] : catalog, 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('计划已切换，请刷新后重试'));
        getPlans(tx, plans => {
            if (plans.active !== expected) return tx.abort();
            if ('create' in edit) {
                plans.active = crypto.randomUUID();
                if (resume) {
                    const resumes = tx.objectStore('job_resumes');
                    const read = resumes.get(resume);
                    read.onsuccess = () => {
                        if (!read.result || (read.result.planId ?? 'main') !== expected) return tx.abort();
                        resumes.add({...read.result, id:crypto.randomUUID(), planId:plans.active});
                    };
                }
                plans.entries.unshift({ id: plans.active, title: edit.create.trim(), roles: {} });
            } else if ('activate' in edit) {
                if (!plans.entries.some(p => p.id === edit.activate)) return tx.abort();
                plans.active = edit.activate;
            } else if ('rename' in edit) {
                activePlan(plans).title = edit.rename.trim();
            } else {
                const roles = activePlan(plans).roles;
                if ((roles[edit.role]?.revision ?? 0) !== (edit.access.revision ?? 0)) return tx.abort();
                if (expected !== 'main' && edit.legacyEnabled === false) {
                    const main = plans.entries.find(p => p.id === 'main')!;
                    main.roles[edit.role] ??= {...edit.access, enabled:false, collect:false};
                }
                roles[edit.role] = {...edit.access, revision: (roles[edit.role]?.revision ?? 0) + 1};
            }
            tx.objectStore(catalog).put(plans);
            tx.oncomplete = () => resolve(plans);
        });
    });
}

type PlanItem = { id: string; planId?: string };
export function listPlanItems<T extends PlanItem>(db: IDBDatabase, name: string, planId?: string): Promise<T[]> {
    const tx = db.transaction([catalog, name]);
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('求职记录读取失败'));
        getPlans(tx, plans => {
            const scope = planId ?? plans.active;
            const store = tx.objectStore(name);
            if (name === catalog) {
                const req = store.get(scope);
                req.onsuccess = () => resolve(req.result ? [{...req.result, id: 'main', planId: scope}] : []);
            } else {
                const rows: T[] = [];
                const req = store.openCursor();
                req.onsuccess = () => {
                    const cursor = req.result;
                    if (!cursor) return resolve(rows);
                    const value = cursor.value;
                    if ((value.planId ?? 'main') === scope) rows.push({...value, planId: scope});
                    cursor.continue();
                };
            }
        });
    });
}

export function writePlanItem(db: IDBDatabase, name: string, row: PlanItem, remove = false, accessCheck?: { role: string; revision: number; expectedUpdatedAt?: number } | { expectedUpdatedAt: number }): Promise<void> {
    const tx = db.transaction([catalog, name], 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('计划或授权已变更，请刷新后重试'));
        tx.oncomplete = () => resolve();
        getPlans(tx, plans => {
            if (row.planId && row.planId !== plans.active) return tx.abort();
            if (accessCheck && 'role' in accessCheck && (activePlan(plans).roles[accessCheck.role]?.revision ?? 0) !== accessCheck.revision) return tx.abort();
            const store = tx.objectStore(name);
            const id = name === catalog ? plans.active : row.id;
            const existing = store.get(id);
            existing.onsuccess = () => {
                if (existing.result && (existing.result.planId ?? 'main') !== plans.active) return tx.abort();
                if (accessCheck?.expectedUpdatedAt !== undefined && existing.result?.updatedAt !== accessCheck.expectedUpdatedAt) return tx.abort();
                if (remove) store.delete(id);
                else store.put({...row, id, planId: plans.active});
            };
        });
    });
}

export type PracticeUpdate =
    | { index: number; voiceKey: string }
    | { synced: true }
    | { message?: JobChatMessage; interview: JobSession['interview'] };

export function updatePractice(db: IDBDatabase, base: JobSession, change: PracticeUpdate): Promise<JobSession> {
    const tx = db.transaction([catalog, 'job_sessions'], 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error ?? new Error('练习或计划已变化，请重新打开'));
        const sessions = tx.objectStore('job_sessions');
        getPlans(tx, plans => {
            const read = sessions.get(base.id);
            read.onsuccess = () => {
                const current: JobSession = read.result;
                if (!current || current.charId !== base.charId || (current.planId ?? 'main') !== plans.active ||
                    (base.planId ?? 'main') !== plans.active || current.createdAt !== base.createdAt) return tx.abort();
                // 朗读和沉淀可能晚于下一题，只更新当时处理的消息。
                if (base.messages.some((m, i) => {
                    const saved = current.messages[i];
                    return !saved || m.ts !== saved.ts || m.role !== saved.role || m.content !== saved.content;
                })) return tx.abort();
                if ('voiceKey' in change) {
                    current.messages[change.index].voiceKey = change.voiceKey;
                } else if ('synced' in change) {
                    current.memorySyncedCount = Math.max(current.memorySyncedCount ?? 0, base.messages.length);
                } else {
                    if (current.updatedAt !== base.updatedAt || current.messages.length !== base.messages.length) return tx.abort();
                    if (change.message) current.messages.push(change.message);
                    current.interview = change.interview;
                    current.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
                }
                sessions.put(current);
                tx.oncomplete = () => resolve(current);
            };
        });
    });
}

export function commitJobReview(db: IDBDatabase, id: string): Promise<void> {
    const tx = db.transaction([catalog,'job_sessions','job_notes'],'readwrite');
    return new Promise((resolve,reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('练习或计划已变化，请重新打开'));
        const sessions = tx.objectStore('job_sessions');
        const notes = tx.objectStore('job_notes');
        getPlans(tx, plans => {
            const read = sessions.get(id);
            read.onsuccess = () => {
                const session: JobSession = read.result;
                if (!session || (session.planId ?? 'main') !== plans.active) return tx.abort();
                const review = session.pendingReview;
                if (!review) return;
                const existing = notes.get(review.id);
                existing.onsuccess = () => {
                    if (existing.result && existing.result.sessionId !== id) return tx.abort();
                    if (!existing.result) notes.add({...review,sessionId:id,planId:plans.active});
                    delete session.pendingReview;
                    sessions.put(session);
                };
            };
        });
    });
}
