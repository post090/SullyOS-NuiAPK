import { it, expect } from 'vitest';
import { indexedDB } from 'fake-indexeddb';
import type {JobPosition} from '../types';
import { matchPosition, accessFor, initialPlans, activePlan } from './jobPlans';
import { changePlan, listPlanItems, writePlanItem, readPlans } from './jobPlanStore';
import {DEFAULT_JH_SETTINGS} from './jobHuntSettings';

const pos = (id: string, title: string) => ({id, title, code:'A司'} as JobPosition);
const positions = [pos('a','系统策划'), pos('b','战斗策划')];
it('同一公司不同岗位保持独立，单凭代号不乱选', () => {
    expect(() => matchPosition(positions,'A司')).toThrow('多个');
    expect(matchPosition(positions,'A司','战斗策划')).toBe(positions[1]);
    expect(matchPosition(positions,'A司','数值策划')).toBeUndefined();
    expect(matchPosition(positions,'@b')).toBe(positions[1]);
    expect(() => matchPosition(positions,'@a',undefined,'b')).toThrow();
});
it('角色单独授权，不把旧轮授权带入下一轮', () => {
    const plan = activePlan(initialPlans());
    const legacy = accessFor(plan,'a',true,DEFAULT_JH_SETTINGS);
    plan.roles.a = {...legacy,enabled:false};
    expect(accessFor(plan,'a',true,DEFAULT_JH_SETTINGS).enabled).toBe(false);
    expect(accessFor(plan,'b',true,DEFAULT_JH_SETTINGS).enabled).toBe(true);
    expect(accessFor({...plan,id:'next'},'b',true,DEFAULT_JH_SETTINGS).enabled).toBe(false);
});
const open = () => new Promise<IDBDatabase>((resolve,reject) => {
    const create = indexedDB.open(crypto.randomUUID(), 1);
    create.onupgradeneeded = () => ['job_profile','job_positions'].forEach(n => create.result.createObjectStore(n,{keyPath:'id'}));
    create.onsuccess = () => resolve(create.result);
    create.onerror = () => reject(create.error);
});
it('旧记录无计划编号，归档、恢复与实际序列化还原，拒绝过期写入', async () => {
    const db = await open();
    db.transaction('job_positions','readwrite').objectStore('job_positions').put(positions[0]);
    await writePlanItem(db,'job_profile',{id:'main'});
    const p = await changePlan(db,'main',{create:'第二轮'});
    const id = p.active;
    expect(await listPlanItems(db,'job_positions')).toEqual([]);
    expect(await listPlanItems(db,'job_profile')).toEqual([]);
    await expect(writePlanItem(db,'job_positions',positions[0])).rejects.toThrow();
    await expect(writePlanItem(db,'job_positions',{id:'b',planId:'main'})).rejects.toThrow();
    await writePlanItem(db,'job_positions',{id:'b',planId:id});
    await writePlanItem(db,'job_profile',{id:'main',planId:id});
    await changePlan(db,id,{role:'mentor',access:accessFor(activePlan(p),'mentor',false,DEFAULT_JH_SETTINGS)});
    await expect(writePlanItem(db,'job_positions',{id:'b',planId:id},false,{role:'mentor',revision:0})).rejects.toThrow();
    const restored = await open();
    for (const table of ['job_profile','job_positions']) {
        const rows = await new Promise<any[]>(resolve => {
            const all = db.transaction(table).objectStore(table).getAll();
            all.onsuccess = () => resolve(JSON.parse(JSON.stringify(all.result)));
        });
        const tx = restored.transaction(table,'readwrite');
        rows.forEach(row => tx.objectStore(table).put(row));
    }
    expect((await readPlans(restored)).active).toBe(id);
    expect(await listPlanItems(restored,'job_profile')).toMatchObject([{id:'main',planId:id}]);
    await changePlan(restored,id,{activate:'main'});
    expect(await listPlanItems(restored,'job_positions')).toMatchObject([{id:'a',planId:'main'}]);
    expect(await listPlanItems(restored,'job_profile')).toMatchObject([{id:'main',planId:'main'}]);
    db.close(); restored.close();
});
