import React from 'react';
import AmsgTabBar from './AmsgTabBar';
import './amsgSettings.css';
import { FloatingSettingsContext } from '../../utils/settingsNavigation';

/** 卡片内的页签：同类设置合进一张卡片，用页签切换，避免设置页平铺过长 */
export default function SettingsTabs<T extends string>({ prefix, label, tabs, selected, onSelect, children }: {
    prefix: string; label: string; tabs: { id: T; label: string }[]; selected: T; onSelect: (id: T) => void; children: React.ReactNode;
}) {
    const floating = React.useContext(FloatingSettingsContext);
    if (floating) prefix = `floating-${prefix}`;
    return <>
        <div className="mb-4"><AmsgTabBar tabs={tabs} selected={selected} onSelect={id => onSelect(id as T)} label={label} prefix={prefix} /></div>
        <div role="tabpanel" id={`${prefix}-panel-${selected}`} aria-labelledby={`${prefix}-tab-${selected}`}>{children}</div>
    </>;
}
