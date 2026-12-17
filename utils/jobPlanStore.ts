import { manualJobEdit } from './jobInbox';
import type { JobChatMessage, JobProfile, JobResume, JobSession, JobStage, JobPosition } from '../types';
import { activePlan, canOrganize, initialPlans, type JobAccess, type JobPlans } from './jobPlans';
import { retireJobQueue } from './jobQueue';
import { loadJhSettings } from './jobHuntSettings';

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
            const previous=activePlan(plans);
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
                    main.roles[edit.role] ??= {...edit.access, enabled:false, collect:false, autoOrganize:false};
                }
                roles[edit.role] = {...edit.access, autoOrganize:canOrganize(edit.access) && edit.access.autoOrganize,
                    revision: (roles[edit.role]?.revision ?? 0) + 1};
            }
            tx.objectStore(catalog).put(plans);
            tx.oncomplete = () => {
                resolve(plans);
                if (typeof window === 'undefined') return;
                if ('role' in edit) retireJobQueue(expected, edit.role);
                else if (plans.active !== expected) {
                    for (const role of Object.keys(previous.roles)) retireJobQueue(expected, role);
                }
            };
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
                if (accessCheck?.expectedUpdatedAt !== undefined && (existing.result?.updatedAt ?? existing.result?.createdAt ?? 0) !== accessCheck.expectedUpdatedAt) return tx.abort();
                if (remove) store.delete(id);
                else store.put({...row, id, planId: plans.active});
            };
        });
    });
}

export function deleteResume(db: IDBDatabase, resume: JobResume, expectedProfileAt: number) {
    const tx = db.transaction([catalog, 'job_resumes'], 'readwrite');
    return new Promise<void>((resolve, reject) => {
        tx.onabort = () => reject(tx.error ?? new Error('简历或档案已变化，请重新核对'));
        tx.oncomplete = () => resolve();
        getPlans(tx, ({active}) => {
            if ((resume.planId ?? 'main') !== active) return tx.abort();
            const profiles = tx.objectStore(catalog), files = tx.objectStore('job_resumes');
            const profile = profiles.get(active), source = files.get(resume.id);
            source.onsuccess = () => {
                const p: JobProfile | undefined = profile.result;
                const file: JobResume | undefined = source.result;
                if (!file || (file.planId ?? 'main') !== active || file.createdAt !== resume.createdAt ||
                    file.rawText !== resume.rawText || file.digest !== resume.digest || (p?.updatedAt ?? 0) !== expectedProfileAt) return tx.abort();
                files.delete(resume.id);
                if (p?.resumeId !== resume.id) return;
                profiles.put({
                    ...p, resumeId: undefined, resumeDigest: '',
                    direction: p.autoDirection ? '' : p.direction, autoDirection: false,
                    strengths: p.strengths.filter(s => s.source !== 'ai'),
                    gaps: p.gaps.filter(g => g.source !== 'ai'),
                    updatedAt: Math.max(Date.now(), p.updatedAt + 1),
                });
            };
        });
    });
}

export function changePositions(db: IDBDatabase, planId: string, selected: JobPosition[], stage: JobStage | 'delete'): Promise<void> {
    const tx = db.transaction([catalog,'job_positions'],'readwrite');
    const store = tx.objectStore('job_positions');
    const now = Date.now();
    return new Promise((resolve,reject) => {
        tx.onabort = () => reject(tx.error ?? new Error('岗位或计划已变化，本次未操作，请重新选择'));
        tx.oncomplete = () => resolve();
        getPlans(tx, plans => {
            if (plans.active !== planId) return tx.abort();
            for (const {id,updatedAt} of selected) {
                const req = store.get(id);
                req.onsuccess = () => {
                    const p:JobPosition = req.result;
                    if (!p || p.updatedAt !== updatedAt || (p.planId ?? 'main') !== planId) return tx.abort();
                    if (stage === 'delete') store.delete(id);
                    else if (p.stage !== stage) store.put(manualJobEdit({
                        ...p,stage,timeline:[...p.timeline,{ts:now,stage}],updatedAt:now,
                    },p));
                };
            }
        });
    });
}

// 挂起后可能已切换计划。只允许补存这场面试，不能用旧通话覆盖后来的编辑。
export function saveCallPractice(db: IDBDatabase, session: JobSession & {planId: string}): Promise<void> {
    const tx = db.transaction([catalog, 'job_sessions'], 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error ?? new Error('练习已变化，无法保存到原计划'));
        tx.oncomplete = () => resolve();
        getPlans(tx, plans => {
            if (!plans.entries.some(p => p.id === session.planId)) return tx.abort();
            const sessions = tx.objectStore('job_sessions');
            const read = sessions.get(session.id);
            read.onsuccess = () => {
                const saved: JobSession = read.result;
                if (!saved) { sessions.add(session); return; }
                if (saved.planId !== session.planId || saved.charId !== session.charId || saved.createdAt !== session.createdAt ||
                    saved.positionId !== session.positionId || saved.messages.some((m, i) => {
                        const next = session.messages[i];
                        return !next || m.ts !== next.ts || m.role !== next.role || m.content !== next.content;
                    })) return tx.abort();
                if (saved.messages.length < session.messages.length) {
                    saved.messages.push(...session.messages.slice(saved.messages.length));
                    saved.interview = session.interview;
                    saved.pendingReview = session.pendingReview;
                    saved.updatedAt = session.updatedAt;
                    sessions.put(saved);
                }
            };
        });
    });
}

export type PracticeUpdate =
    | { index: number; voiceKey: string }
    | { synced: true }
    | { page: number; part: { fingerprint: string; summary: string }; revision: number }
    | { message?: JobChatMessage; interview: JobSession['interview']; revision?: number; review?: JobSession['pendingReview'] };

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
                    if (change.revision !== undefined && (activePlan(plans).roles[base.charId]?.revision ?? 0) !== change.revision) return tx.abort();
                    if ('page' in change) {
                        if (!current.interview || current.interview.evaluationIndex !== undefined) return tx.abort();
                        const parts = current.interview.evaluationParts ??= [];
                        const previous = parts[change.page];
                        if (change.page > parts.length || previous && previous.fingerprint !== base.interview?.evaluationParts?.[change.page]?.fingerprint
                            && previous.fingerprint !== change.part.fingerprint) return tx.abort();
                        parts[change.page] = change.part;
                    } else {
                        if (change.review) {
                            if (current.pendingReview) return tx.abort();
                            current.pendingReview = change.review;
                        }
                        if (change.message) current.messages.push(change.message);
                        current.interview = change.interview && { ...change.interview };
                        if (current.interview && change.message) delete current.interview.evaluationParts;
                        current.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
                    }
                }
                sessions.put(current);
                tx.oncomplete = () => resolve(current);
            };
        });
    });
}

export function commitJobReview(db: IDBDatabase, id: string, callPlanId?: string, revision?: number): Promise<JobSession | undefined> {
    const tx = db.transaction([catalog,'job_sessions','job_notes'],'readwrite');
    return new Promise((resolve,reject) => {
        let kept: JobSession | undefined;
        tx.oncomplete = () => resolve(kept);
        tx.onabort = () => reject(tx.error ?? new Error('练习或计划已变化，请重新打开'));
        const sessions = tx.objectStore('job_sessions');
        const notes = tx.objectStore('job_notes');
        getPlans(tx, plans => {
            const read = sessions.get(id);
            read.onsuccess = () => {
                const session: JobSession = read.result;
                const planId = callPlanId ?? plans.active;
                const plan = plans.entries.find(p => p.id === planId);
                if (!session || (session.planId ?? 'main') !== planId || !plan) return tx.abort();
                const review = session.pendingReview;
                if (!review) return;
                if (review.charId !== session.charId || (review.planId && review.planId !== planId) ||
                    (review.sessionId && review.sessionId !== id)) return tx.abort();
                const access = plan.roles[session.charId];
                const allowed = access ? access.enabled && access.aiPerms.noteCreate : loadJhSettings().aiPerms.noteCreate;
                if (!allowed || revision !== undefined && (access?.revision ?? 0) !== revision) {
                    if (review.kind === 'analysis') {
                        session.interview ??= { questions: [], currentIndex: session.messages.length, finished: true };
                        session.interview.expressionReview = review.content;
                    }
                    delete session.pendingReview;
                    sessions.put(session);
                    kept = session;
                    return;
                }
                const existing = notes.get(review.id);
                existing.onsuccess = () => {
                    if (existing.result && (existing.result.sessionId !== id || (existing.result.planId ?? 'main') !== planId)) return tx.abort();
                    if (!existing.result) notes.add({...review,sessionId:id,planId});
                    delete session.pendingReview;
                    sessions.put(session);
                };
            };
        });
    });
}
