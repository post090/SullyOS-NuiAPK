import { fileSources } from './jobInbox';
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

type PlanEdit = { create: string } | { activate: string } | { role: string; access: JobAccess; legacyEnabled?: boolean } | { rename: string };
export function changePlan(db: IDBDatabase, expected: string, edit: PlanEdit): Promise<JobPlans> {
    const tx = db.transaction(catalog, 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('计划已切换，请刷新后重试'));
        getPlans(tx, plans => {
            if (plans.active !== expected) return tx.abort();
            if ('create' in edit) {
                plans.active = crypto.randomUUID();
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

export function writePlanItem(db: IDBDatabase, name: string, row: PlanItem, remove = false, accessCheck?: { role: string; revision: number; sources?: number[]; expectedUpdatedAt?: number }): Promise<void> {
    const tx = db.transaction(accessCheck?.sources?.length ? [catalog, name, 'messages'] : [catalog, name], 'readwrite');
    return new Promise((resolve, reject) => {
        tx.onabort = () => reject(tx.error || new Error('计划或授权已变更，请刷新后重试'));
        tx.oncomplete = () => resolve();
        getPlans(tx, plans => {
            if (row.planId && row.planId !== plans.active) return tx.abort();
            if (accessCheck && (activePlan(plans).roles[accessCheck.role]?.revision ?? 0) !== accessCheck.revision) return tx.abort();
            const store = tx.objectStore(name);
            const id = name === catalog ? plans.active : row.id;
            const existing = store.get(id);
            existing.onsuccess = () => {
                if (existing.result && (existing.result.planId ?? 'main') !== plans.active) return tx.abort();
                if (accessCheck?.expectedUpdatedAt !== undefined && existing.result?.updatedAt !== accessCheck.expectedUpdatedAt) return tx.abort();
                if (accessCheck?.sources?.length && !activePlan(plans).roles[accessCheck.role]?.collect) return tx.abort();
                if (accessCheck?.sources?.length) fileSources(tx, accessCheck.sources, plans.active, accessCheck.role, id);
                if (remove) store.delete(id);
                else store.put({...row, id, planId: plans.active});
            };
        });
    });
}
