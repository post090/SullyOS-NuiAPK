import React, { useCallback, useMemo, useRef } from 'react';
import { useOS } from '../../../context/OSContext';
import TimeContractCalendar from '../../schedule/TimeContractCalendar';
import { isContractPact, pactCharId, resolveTimeContractTheme } from '../../../utils/timeContract';
import { DB } from '../../../utils/db';
import { useWidgetRead } from '../widgetData/useWidgetRead';
import { jobCalendar } from '../../../utils/jobActions';
import { useLauncherLook, type LauncherWidgetProps } from '../widgetTypes';

/**
 * 时光契约月历：纪念日和待办，时光契约里改了数据或窗口回到前台时重读。静态预览里不读库，显示空月历。
 * 月历每次要排 42 个日期格，而 OSContext 每分钟、每条新消息都会变，所以月历本体只在它用到的值变了时重画。
 */
export const CalendarWidget = ({ config, staticPreview }: LauncherWidgetProps) => {
    const { theme, characters, activeCharacterId, openApp } = useOS();
    // openApp 随 OSContext 每次渲染重建，经 ref 转一道得到稳定引用，下面的 useMemo 才挡得住
    const openAppRef = useRef(openApp);
    openAppRef.current = openApp;
    const stableOpenApp = useCallback((id: Parameters<typeof openApp>[0]) => openAppRef.current(id), []);
    const { contentColor, acnh, paper } = useLauncherLook();
    const calendar = useWidgetRead(staticPreview ? null : 'calendar', async () => {
        const [anniversaries,tasks] = await Promise.all([DB.getAllAnniversaries(), DB.getAllTasks()]);
        return {anniversaries,tasks};
    }, {events:['time-contract-changed']});
    const jobs = useWidgetRead(staticPreview || config.scope ? null : 'jobs', async () =>
        jobCalendar(await DB.getJobPositions()), {events:['sully-job-updated']});
    const mode = resolveTimeContractTheme(theme.scheduleAppTheme);
    const following = config.scope === '__active__';
    const role = characters.find(c=>c.id === (following ? activeCharacterId : config.scope));
    const scopeLabel = role?.name || (config.scope ? following ? '未选角色' : '角色已移除，显示全部' : '');
    return useMemo(() => {
        const {anniversaries,tasks} = calendar ?? {anniversaries:[],tasks:[]};
        return (
        <TimeContractCalendar
            key={config.scope + '|' + (role?.id || '')} scopeLabel={scopeLabel} contractsOnly={!!role || following}
            contentColor={contentColor}
            openApp={stableOpenApp}
            anniversaries={role ? anniversaries.filter(a=>a.charId === role.id) : following ? [] : anniversaries}
            tasks={role ? tasks.filter(t=>isContractPact(t) && pactCharId(t)===role.id) : following ? [] : tasks}
            jobs={jobs}
            mode={mode}
            dark={theme.darkMode}
            characters={characters}
            acnh={acnh}
            paper={paper}
        />
        );
    }, [config.scope, role, scopeLabel, following, contentColor, stableOpenApp, calendar, jobs, mode, characters, acnh, paper, theme.darkMode]);
};
