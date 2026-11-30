import React from 'react';

export function JourneyVision({ name, checked, disabled, onChange }: { name?:string; checked:boolean; disabled:boolean; onChange:(value:boolean)=>void }) {
    return <label className="voyage-journey-consent">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}/>
        <span><strong>让{name || '角色'}看看沿途的照片</strong><small>使用角色模型的读图能力，按需附上有出处的实景照。</small></span>
    </label>;
}

export default function JourneyConsent({ name, checked, disabled, onChange, vision, onVision }: { name?: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void; vision:boolean; onVision:(value:boolean)=>void }) {
    return <div><label className="voyage-journey-consent">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}/>
        <span><strong>{name ? '让' + name + '按约出发' : '按约出发'}</strong>
            <small>把本次行程、角色资料和对话 API 配置交给自己的主动消息服务。角色确认日期后，云端会按站使用你的 API 额度，锁屏也能旅行。</small></span>
    </label>
    <JourneyVision name={name} checked={vision} disabled={disabled} onChange={onVision}/></div>;
}
