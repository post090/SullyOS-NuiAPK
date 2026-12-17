import type { JobPosition, JobNote } from '../types';
import type { JobHuntSettings } from './jobHuntSettings';

export type JobAccess = Pick<JobHuntSettings, 'inject' | 'aiPerms'> & {
    enabled: boolean;
    revision?: number;
    collect?: boolean;
    autoOrganize?: boolean;
    checkIn?: boolean;
    pauseUntil?: number;
};
export function canOrganize(access: JobAccess) {
    return access.enabled && !!access.collect && access.inject.positions && access.aiPerms.posProgress && access.aiPerms.posFields;
}
export interface JobPlan {
    id: string;
    title: string;
    roles: Record<string, JobAccess>;
}
export interface JobPlans {
    id: 'plans';
    active: string;
    entries: JobPlan[];
}
export const initialPlans = (): JobPlans => ({
    id: 'plans', active: 'main', entries: [{id: 'main', title: '我的求职', roles: {}}],
});
export function activePlan(plans: JobPlans) {
    return plans.entries.find(p => p.id === plans.active)!;
}
export function accessFor(plan: JobPlan, charId: string, enabled: boolean, settings: JobHuntSettings): JobAccess {
    const known = plan.roles[charId];
    if (known) return { ...known, enabled: enabled && known.enabled, autoOrganize: enabled && canOrganize(known) && known.autoOrganize };
    const legacy = plan.id === 'main' && enabled;
    return {
        enabled: legacy,
        inject: legacy ? settings.inject : { ...settings.inject, resume: 'none' },
        aiPerms: { ...settings.aiPerms, posDelete: false, noteDelete: false, posSalary: legacy && settings.aiPerms.posSalary },
    };
}

export function verifyInterviewAccess(plans: JobPlans, planId: string, charId: string, revision: number) {
    if (plans.active !== planId || (activePlan(plans).roles[charId]?.revision ?? 0) !== revision) {
        throw new Error('计划或授权已变更，请回到上岸计划重新开始');
    }
}

export function matchPosition(all: JobPosition[], code: string, title?: string, boundId?: string) {
    if (code.startsWith('@')) {
        const found = all.find(p => p.id === code.slice(1));
        if (!found || (boundId && boundId !== found.id)) throw new Error('岗位不在本次范围内');
        return found;
    }
    const candidates = all.filter(p => p.code === code);
    if (boundId) {
        const exact = candidates.find(p => p.id === boundId);
        if (!exact || (title && exact.title !== title)) throw new Error('请核对当前会话的岗位');
        return exact;
    }
    const matches = title ? candidates.filter(p => p.title === title) : candidates;
    if (matches.length > 1) throw new Error('有多个同代号岗位，请确认具体岗位');
    return matches[0];
}

export function matchNote(all: JobNote[], title: string, boundId?: string) {
    const matches = all.filter(n => n.title === title && (!boundId || n.positionId === boundId));
    if (matches.length > 1) throw new Error('有多条同名笔记，请先指明岗位');
    return matches[0];
}
