import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DailySchedule, ScheduleSlot } from '../../types';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import type { HomeScheduleRoom } from '../../utils/homeSchedule';
import Modal from '../os/Modal';

type Props = {
    slot: ScheduleSlot;
    schedule: DailySchedule;
    rooms: readonly HomeScheduleRoom[];
    edit: boolean;
    onEdit: (index: number, slot: ScheduleSlot) => void | Promise<void>;
    onDelete?: (index: number) => void | Promise<void>;
    onClose: () => void;
};

const field = 'sully-chat-dialog-input w-full min-w-0 rounded-xl bg-slate-50 text-slate-800 border border-slate-200 px-3 py-2.5 text-sm [color-scheme:light] outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 placeholder:text-slate-400';
const button = 'flex-1 min-h-[42px] rounded-xl px-3 py-2 text-sm font-bold transition-colors hover:opacity-90 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50';
const roomValue = (slot: ScheduleSlot) => slot.homePosition?.kind === 'away' ? '__away' : slot.homePosition?.roomId ?? '';

export default function ScheduleItemDialog({slot, schedule, rooms, edit, onEdit, onDelete, onClose}: Props) {
    const [editing, setEditing] = useState(edit);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [time, setTime] = useState(slot.startTime.padStart(5,'0'));
    const [activity, setActivity] = useState(slot.activity);
    const [description, setDescription] = useState(slot.description ?? '');
    const [emoji, setEmoji] = useState(slot.emoji ?? '');
    const [position, setPosition] = useState(roomValue(slot));
    const {requestConfirm, confirmDialog} = useConfirmDialog({portal:true});
    const changed = time !== slot.startTime.padStart(5,'0') || activity !== slot.activity || description !== (slot.description ?? '')
        || emoji !== (slot.emoji ?? '') || position !== roomValue(slot);
    const index = schedule.slots.findIndex(s => s.startTime === slot.startTime && !s.contractSourceId);
    const stale = index < 0 || JSON.stringify(schedule.slots[index]) !== JSON.stringify(slot);
    const room = rooms.find(r => r.id === position);
    const unknownRoom = !!position && position !== '__away' && !room;
    const close = async () => {
        if (saving) return;
        if (changed && !await requestConfirm({
            title:'放弃日程修改？', message:'本次更改还未保存。', confirmText:'放弃修改', cancelText:'继续编辑', variant:'warning',
        })) return;
        onClose();
    };
    useLocalBackHandler(() => { void close(); return true; }, 45);
    useEffect(() => {
        const onEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            event.preventDefault();
            void close();
        };
        window.addEventListener('keydown', onEscape);
        return () => window.removeEventListener('keydown', onEscape);
    });

    const submit = async (remove: boolean) => {
        if (saving || stale) return;
        if (remove) {
            if (!onDelete || !await requestConfirm({
                title:'删除这条日程？', message:slot.startTime + '　' + slot.activity, confirmText:'删除', variant:'danger',
            })) return;
        } else {
            if (!time || !activity.trim()) return setError('请填写时间和活动');
            if (schedule.slots.some((other, i) => i !== index && other.startTime.padStart(5,'0') === time)) return setError('这个时间已有安排');
            if (unknownRoom && position !== roomValue(slot)) return setError('房间已变更，请重新选择位置');
        }
        setSaving(true);
        setError('');
        try {
            if (remove) await onDelete!(index);
            else await onEdit(index, {
                startTime: time, activity: activity.trim(), description: description || undefined, emoji: emoji || undefined,
                ...(position !== roomValue(slot) && {
                    homePosition: position === '__away' ? {kind:'away'} : room ? {kind:'home',roomId:room.id} : undefined,
                    location: position === '__away' ? '外出' : room?.name,
                }),
            });
            onClose();
        } catch (e) {
            setError(e instanceof Error ? e.message : remove ? '日程删除失败' : '日程保存失败');
        } finally { setSaving(false); }
    };

    return createPortal(<>
        <Modal chatDialog="schedule-item" isOpen title={editing ? '修改日程' : '管理日程项'} className="sully-system-ui !z-[200]" onClose={close}
            footer={<>
                <button className={button+' sully-chat-dialog-secondary bg-slate-100 text-slate-600'} disabled={saving} onClick={close}>取消</button>
                {editing && <button className={button+' sully-chat-dialog-primary bg-primary text-white'} disabled={saving || stale} onClick={()=>void submit(false)}>{saving?'保存中…':'保存'}</button>}
            </>}>
            {editing ? <fieldset disabled={saving} className="min-w-0 space-y-3 pb-1">
                <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-2">
                    <input className={field+' font-mono'} type="time" aria-label="开始时间" value={time} onChange={e=>setTime(e.target.value)}/>
                    <input className={field+' text-center'} aria-label="表情" placeholder="表情" value={emoji} onChange={e=>setEmoji(e.target.value)}/>
                </div>
                <input autoFocus className={field+' font-bold'} aria-label="活动" placeholder="活动" value={activity} onChange={e=>setActivity(e.target.value)}/>
                <textarea className={field+' resize-none no-scrollbar'} rows={2} aria-label="描述" placeholder="描述（可选）" value={description} onChange={e=>setDescription(e.target.value)}/>
                {!!rooms.length && <select aria-label="日程所在房间" className={field+' [&_option]:bg-white [&_option]:text-slate-800'} value={position} onChange={e=>setPosition(e.target.value)}>
                    {unknownRoom && <option disabled value={position}>原房间已变更</option>}
                    <option value="">位置待补全</option><option value="__away">外出</option>
                    {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>}
            </fieldset> : <div className="space-y-3">
                <p className="text-center text-sm break-words font-medium">{slot.startTime}　{slot.activity}</p>
                <div className="flex gap-3">
                    <button className={button+' sully-chat-dialog-action bg-primary-light text-primary'} disabled={saving || stale} autoFocus onClick={()=>{setEditing(true);setError('');}}>修改</button>
                    {onDelete && <button className={button+' sully-chat-dialog-danger bg-red-50 text-red-600'} disabled={saving || stale} onClick={()=>void submit(true)}>{saving?'删除中…':'删除'}</button>}
                </div>
            </div>}
            {(stale || error) && <p role="alert" className="mt-2 text-sm text-red-600">{stale ? '这个时段已有变化，请重新选择' : error}</p>}
        </Modal>
        {confirmDialog}
    </>, document.body);
}
