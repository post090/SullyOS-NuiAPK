// @vitest-environment jsdom
import React, { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppID, type CharacterProfile, type DailySchedule } from '../types';
import { ScheduleWidget } from '../components/launcher/builtin/ScheduleWidget';
import type { LauncherWidgetProps } from '../components/launcher/widgetTypes';
import { LauncherOverlayContext } from '../components/launcher/builtin/overlayHost';
import CharStatusWidget from '../components/launcher/widgets/CharStatusWidget';
import { DB } from './db';
import * as daily from './dailySchedule';
import { getScheduleDateKey } from './scheduleTime';
import { landDailyScheduleResponse } from './scheduleGenerator';
import { requestHomeVisit } from './homeVisits';
import { DAILY_SCHEDULE_SAVED } from './scheduleEvents';
import { putCloudGenJob } from './cloudGen/registry';

const os = vi.hoisted(() => ({
    theme: { skin: '' }, characters: [] as CharacterProfile[], activeCharacterId: '',
    activeApp: '' as AppID, isDataLoaded: true, virtualTime: { hours: 12, minutes: 0 },
}));
vi.mock('../context/OSContext', () => ({ useOS: () => os, isPaperWallpaper: () => false }));
vi.mock('../components/schedule/ScheduleAppearanceButton', () => ({ default: () => null, ScheduleCustomCssStyle: () => null }));
vi.mock('./analytics', () => ({ trackEvent: vi.fn() }));

let host: HTMLDivElement, overlay: HTMLDivElement, root: Root;
let first: CharacterProfile, other: CharacterProfile;
let sequence = 0;
const makeChar = (name: string) => ({
    id: 'desktop-' + ++sequence, name, scheduleFeatureEnabled: true, avatar: '',
    customTimezoneEnabled: true, customTimezone: 'Asia/Tokyo',
} as CharacterProfile);
function plan(char: CharacterProfile, activity: string): DailySchedule {
    const date = getScheduleDateKey(char);
    return { id: char.id + '_' + date, date, charId: char.id, generatedAt: Date.now(), slots: [{ startTime: '00:00', activity }] };
}
const render = async (pinned?: string) => {
    const props: LauncherWidgetProps = { id: 'widget:schedule', size: { w: 4, h: 2 }, editing: false, staticPreview: false, config: pinned ? { charId: pinned } : {} };
    await act(async () => root.render(h(LauncherOverlayContext.Provider, { value: overlay },
        h(ScheduleWidget, props), h(CharStatusWidget, { ...props, id: 'widget:charStatus', size: { w: 2, h: 2 } }))));
};
const card = () => host.querySelector<HTMLElement>('.sully-schedule-widget')!;
const settle = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 12)); });
};
const shown = (value: string) => vi.waitFor(async () => {
    await settle();
    expect(card().textContent).toContain(value);
}, { timeout: 1200, interval: 15 });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T03:00:00Z'));
    first = makeChar('甲');
    other = makeChar('乙');
    os.characters = [first, other];
    os.activeApp = AppID.Launcher;
    os.activeCharacterId = first.id;
    os.theme.skin = '';
    host = document.createElement('div');
    overlay = document.createElement('div');
    document.body.append(host, overlay);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    overlay.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('常驻桌面的角色日程', () => {
    it('桌面先读到空，生成成功时无需新消息，卡片、已打开的面板和角色此刻一起刷新', async () => {
        await render();
        await shown('尚未生成日程');
        act(() => card().click());
        expect(overlay.textContent).toContain('暂无日程');
        const slots = plan(first, '去花店').slots;
        await act(async () => {
            const saved = await landDailyScheduleResponse({ choices: [{ message: { content: JSON.stringify({ slots }) } }] },
                first, { date: getScheduleDateKey(first), generatedAt: Date.now(), homePrompt: false });
            expect(saved?.slots).toMatchObject(slots);
        });
        expect((await DB.getDailySchedule(first.id, getScheduleDateKey(first)))?.slots).toMatchObject(slots);
        await shown('去花店');
        expect(overlay.textContent).toContain('去花店');
        expect(host.textContent?.match(/去花店/g)).toHaveLength(2);
        await act(async () => DB.saveDailySchedule(plan(first, '回家插花')));
        await shown('回家插花');
        expect(overlay.textContent).not.toContain('去花店');
    await act(async () => DB.deleteDailySchedule(first.id, getScheduleDateKey(first)));
    await shown('尚未生成日程');
    expect(overlay.textContent).toContain('暂无日程');
    });

    it('动森桌面返回时显示私聊里刚保存的日程，固定角色不受其他角色影响', async () => {
        os.theme.skin = 'animalcrossing';
        await render(first.id);
        await shown('尚未生成日程');
        os.activeApp = AppID.Chat;
        await render(first.id);
        await act(async () => DB.saveDailySchedule(plan(first, '整理车票')));
        os.activeCharacterId = other.id;
        os.activeApp = AppID.Launcher;
        await render(first.id);
        await shown('整理车票');
        const read = vi.spyOn(daily, 'getDailyScheduleForChar');
        await act(async () => DB.saveDailySchedule(plan(other, '看电影')));
        expect(read).not.toHaveBeenCalled();
        expect(host.textContent).not.toContain('看电影');
    });

    it.each([true, false])('切换全屏查看对象后恢复固定或跟随角色，固定 = %s', async pinned => {
        await DB.saveDailySchedule(plan(first, '甲的安排'));
        await DB.saveDailySchedule(plan(other, '乙的安排'));
        const pin = pinned ? first.id : undefined;
        await render(pin);
        await shown('甲的安排');
        act(() => card().click());
        const otherButton = [...overlay.querySelectorAll('button')].find(button => button.lastElementChild?.textContent === other.name)!;
        act(() => otherButton.click());
        await shown('乙的安排');
        expect(overlay.textContent).toContain('乙的安排');
        act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
        expect(overlay.textContent).toBe('');
        await shown(pinned ? '甲的安排' : '乙的安排');
        os.activeApp = AppID.Chat;
        await render(pin);
        os.activeApp = AppID.Launcher;
        await render(pin);
        await shown('甲的安排');
    });

    it('切换角色立即移除旧数据，慢查询不能盖掉后来刷新的日程', async () => {
        await DB.saveDailySchedule(plan(first, '旧活动'));
        await render();
        await shown('旧活动');
        let finish!: (result: DailySchedule | null) => void;
        const slow = new Promise<DailySchedule | null>(resolve => { finish = resolve; });
        vi.spyOn(daily, 'getDailyScheduleForChar').mockReturnValueOnce(slow);
        os.activeCharacterId = other.id;
        await render();
        expect(host.textContent).not.toContain('旧活动');
        await act(async () => DB.saveDailySchedule(plan(other, '放映星空')));
        await shown('放映星空');
        await act(async () => finish(null));
        expect(card().textContent).toContain('放映星空');
    });

    it('读库出错和没有记录分开显示，回来重读也能恢复', async () => {
        await DB.saveDailySchedule(plan(first, '散步'));
        vi.spyOn(daily, 'getDailyScheduleForChar').mockRejectedValueOnce(new Error('数据库正忙'));
        await render();
        await shown('日程读取失败');
        expect(card().textContent).not.toContain('尚未生成日程');
        act(() => { window.dispatchEvent(new Event('focus')); });
        await shown('散步');
    });

    it('固定约定变更后按角色当地日期重读，过了午夜不再显示昨天的安排', async () => {
        await DB.saveDailySchedule(plan(first, '午休'));
        await render();
        await shown('午休');
        await act(async () => DB.saveAnniversary({
            id: 'date-' + first.id, title: '看花', charId: first.id, date: getScheduleDateKey(first),
            appointment: { charId: first.id, time: '10:30', timeZone: 'Asia/Shanghai', activity: '一起看花' },
        }));
        await shown('一起看花');
        vi.setSystemTime(new Date('2026-12-17T15:01:00Z'));
        act(() => { window.dispatchEvent(new Event('focus')); });
        await shown('尚未生成日程');
        expect(host.textContent).not.toContain('午休');
        expect(host.textContent).not.toContain('一起看花');
    });

    it('串门与日程同一事务，提交后才通知，冲突回滚不刷新', async () => {
        await DB.saveCharacter(first);
        await DB.saveCharacter({ ...other, home3D: { version: 1, activeRoomId: 'r', rooms: [{ id: 'r', name: '客厅', level: 0, x: 0, z: 0, wall: 'white', items: [] }] } });
        await render();
        await shown('尚未生成日程');
        const now = Date.now();
        const visit = { hostId: other.id, guestId: first.id, startsAt: now + 60_000, endsAt: now + 3600_000, purpose: '一起看星星' };
        const events: unknown[] = [];
        const saved = (event: Event) => events.push((event as CustomEvent).detail);
        window.addEventListener(DAILY_SCHEDULE_SAVED, saved);
        try {
            await act(async () => { await requestHomeVisit(visit, now, plan(first, '准备串门')); });
            await shown('准备串门');
            await expect(requestHomeVisit({ ...visit, startsAt: now + 120_000 }, now, plan(first, '不应出现'))).rejects.toThrow('冲突');
            expect(events).toEqual([{ charId: first.id }]);
            expect(card().textContent).toContain('准备串门');
        } finally {
            window.removeEventListener(DAILY_SCHEDULE_SAVED, saved);
        }
    });

    it('云端还在生成和失败时不提示未生成，稍后保存成功立即显示', async () => {
        const job = {
            jobId: 'job-' + first.id, purpose: 'schedule' as const, charId: first.id, charName: first.name, uuid: first.id,
            submittedAt: Date.now(), snapshotAt: Date.now(), notify: false, context: { date: getScheduleDateKey(first) },
        };
        putCloudGenJob({ ...job, status: 'running' });
        await render();
        await shown('正在生成日程');
        act(() => { putCloudGenJob({ ...job, status: 'failed', settledAt: Date.now() }); });
        await shown('日程生成失败');
        await act(async () => DB.saveDailySchedule(plan(first, '喝茶')));
        await shown('喝茶');
        expect(host.textContent).not.toContain('日程生成失败');
    });
});
