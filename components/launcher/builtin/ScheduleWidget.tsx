import React, { useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppID } from '../../../types';
import { useOS } from '../../../context/OSContext';
import { ScheduleHomeWidget, ScheduleFullscreenViewer } from '../../schedule/ScheduleHomeWidget';
import { useDesktopSchedule } from '../../../hooks/useDesktopSchedule';
import { resolveWidgetCharacter } from '../../../utils/launcherWidgetData';
import { trackEvent } from '../../../utils/analytics';
import { useLauncherLook, type LauncherWidgetProps } from '../widgetTypes';
import { LauncherOverlayContext } from './overlayHost';

/**
 * 今日日程卡，点开是全屏日程面板，面板里可以临时切换看别的角色。
 * 显示谁：面板里临时切到的角色 > config.charId 指定的角色 > 当前角色。
 * 固定角色的卡关掉面板后复原，跟随当前聊天的卡可以临时切到别的角色，直到离开桌面。
 */
export const ScheduleWidget = ({ config, editing }: LauncherWidgetProps) => {
    const { characters, activeCharacterId, activeApp } = useOS();
    const { contentColor, acnh, paper } = useLauncherLook();
    const overlayHost = useContext(LauncherOverlayContext);
    const [viewerCharId, setViewerCharId] = useState<string | null>(null);
    const [viewerOpen, setViewerOpen] = useState(false);
    const pinnedId = config.charId && characters.some(c => c.id === config.charId) ? config.charId : null;
    useEffect(() => {
        if (activeApp !== AppID.Launcher) {
            setViewerOpen(false);
            setViewerCharId(null);
        }
    }, [activeApp]);

    const scheduleChar = resolveWidgetCharacter(characters, pinnedId && !viewerOpen ? pinnedId : viewerCharId ?? undefined, pinnedId || activeCharacterId);
    const { schedule, notice } = useDesktopSchedule(scheduleChar);

    return (
        <>
            {scheduleChar ? (
                <ScheduleHomeWidget
                    schedule={schedule}
                    notice={notice}
                    character={scheduleChar}
                    contentColor={contentColor}
                    onOpen={() => { if (editing) return; setViewerOpen(true); trackEvent('打开角色日程面板'); }}
                    acnh={acnh}
                    paper={paper}
                />
            ) : editing ? (
                // 没有角色时不渲染内容，格子照样占着；整理模式下给个虚线占位好让人能拖
                <div className="launcher-widget-placeholder" style={{ color: contentColor }}>日程</div>
            ) : null}
            {overlayHost && createPortal(
                <ScheduleFullscreenViewer
                    open={viewerOpen}
                    onClose={() => {
                        setViewerOpen(false);
                        if (pinnedId) setViewerCharId(null);
                    }}
                    characters={characters}
                    activeCharId={scheduleChar?.id || null}
                    onSwitchCharacter={(id) => setViewerCharId(id)}
                    schedule={schedule}
                    notice={notice}
                    activeCharacter={scheduleChar}
                />,
                overlayHost,
            )}
        </>
    );
};
