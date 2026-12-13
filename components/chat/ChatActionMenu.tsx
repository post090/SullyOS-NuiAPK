import React, { useRef, useState } from 'react';
import { actions, actionGroups, defaultActions, swapActions, type ActionLayout } from '../../utils/chatActionLayout';
import {trackEvent} from '../../utils/analytics';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';

export interface MenuBinding {
    layout?: ActionLayout;
    save: (layout: ActionLayout) => void;
}

export default function ChatActionMenu({tiles, charId, binding, dark, acnh}: {
    tiles: React.ReactElement[];
    charId: string;
    binding: MenuBinding;
    dark: boolean;
    acnh: boolean;
}) {
    const byKey = new Map(tiles.map(tile => [String(tile.key), tile]));
    const layout = binding.layout ?? { shared: defaultActions, personal: {} } as ActionLayout;
    const [mode, setMode] = useState<'common'|'all'|'edit'>('common');
    const [query, setQuery] = useState('');
    const [specific, setSpecific] = useState(false);
    const [draft, setDraft] = useState(layout);
    const [history, setHistory] = useState<ActionLayout[]>([]);
    const [pick, setPick] = useState(-1);
    const [full, setFull] = useState(false);
    const moved = useRef(false);
    const editing = mode === 'edit';
    const list = (specific && draft.personal[charId]) || draft.shared;
    const common = layout.personal[charId] ?? layout.shared;
    const change = (next: string[] | null) => {
        setHistory(old => [...old.slice(-19), draft]);
        const personal = {...draft.personal};
        if (specific) {
            if (next) personal[charId] = next;
            else delete personal[charId];
        }
        setDraft(specific ? {...draft, personal} : {...draft, shared: next!});
        setPick(-1);
        setFull(false);
    };
    const toggle = (id: string) => {
        if (list.includes(id)) change(list.filter(k => k !== id));
        else if (pick >= 0) change(list.map((v,i) => i === pick ? id : v));
        else if (list.length < 8) change([...list, id]);
        else setFull(true);
    };
    const close = () => { setMode('common'); setQuery(''); setPick(-1); setFull(false); };
    useLocalBackHandler(() => { if (query) setQuery(''); else close(); return true; }, 55, mode !== 'common');
    const button = 'px-3 py-2 rounded-xl text-xs font-bold transition-colors hover:opacity-80 active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-primary';
    const grid = 'sully-chat-action-page grid grid-cols-4 gap-x-1 gap-y-4 px-2 py-3';
    const selected = dark ? 'bg-white/15 text-white' : acnh ? 'bg-white/70 text-[#725d42]' : 'bg-slate-500/10 text-primary';
    const term = query.trim().toLowerCase().replace(/\s/g,'');
    return <div className={'flex min-h-0 flex-col ' + (mode === 'common' ? 'max-h-72 ' : '') + (dark ? 'text-slate-200' : acnh ? 'text-[#725d42]' : 'text-slate-600')}>
        <div className="flex shrink-0 items-center gap-1 px-3 pt-2">
            {editing ? <>
                <button className={button} onClick={close}>取消</button>
                {[false,true].map(role => <button key={String(role)} aria-pressed={role === specific}
                    className={button + (specific === role ? ' ' + selected : '')}
                    onClick={() => { setSpecific(role); setPick(-1); setFull(false); }}>{role ? '此角色' : '通用'}</button>)}
                <button className={button + ' ml-auto bg-primary text-white'} disabled={!draft.shared.length || !list.length}
                    onClick={() => { binding.save(draft); close(); }}>完成</button>
            </> : <>
                <button className={button + (mode === 'common' ? ' ' + selected : '')} onClick={close}>常用</button>
                <button className={button + (mode === 'all' ? ' ' + selected : '')} onClick={() => setMode('all')}>全部</button>
                <button className={button + ' ml-auto'} onClick={() => {
                    trackEvent('打开常用编辑'); setMode('edit'); setQuery(''); setDraft(layout); setHistory([]); setSpecific(!!layout.personal[charId]);
                }}>编辑</button>
            </>}
        </div>
        {mode === 'common' ? <div className={grid + ' overflow-y-auto no-scrollbar'}>{common.map(id => byKey.get(id))}</div> : <>
            {editing && <>
                <div className="flex items-center px-3 text-xs">
                    <span className="flex-1">{full ? '请选择替换位置' : pick >= 0 ? '选择另一项交换' : specific && !draft.personal[charId] ? '跟随通用' : list.length + ' / 8'}</span>
                    <button className={button} disabled={!history.length} onClick={() => {
                        setDraft(history[history.length - 1]); setHistory(history.slice(0,-1)); setPick(-1); setFull(false);
                    }}>撤销</button>
                    <button className={button} onClick={() => change(specific ? null : defaultActions)}>{specific ? '跟随通用' : '恢复默认'}</button>
                </div>
                <div className="grid grid-cols-4 gap-1 px-3 pb-2">
                    {list.map((id, i) => <div key={id} className={'flex min-w-0 items-center rounded-xl ' + (pick === i ? 'ring-2 ring-primary ' + selected : 'bg-slate-400/10')}>
                        <button type="button" data-slot={i} className="touch-none select-none flex-1 min-w-0 truncate text-[11px] font-semibold py-2 pl-1 focus-visible:ring-2 focus-visible:ring-primary"
                          aria-pressed={pick === i}
                          onPointerDown={e => { moved.current = false; e.currentTarget.setPointerCapture(e.pointerId); }}
                          onPointerUp={e => {
                            const dest = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-slot]');
                            if (dest && Number(dest.dataset.slot) !== i) {
                                moved.current = true; change(swapActions(list, i, Number(dest.dataset.slot)));
                            }
                          }}
                          onClick={e => {
                            if (moved.current && e.detail) return;
                            if (pick >= 0 && pick !== i) change(swapActions(list, pick, i));
                            else { setPick(pick === i ? -1 : i); setFull(false); }
                          }}>{actions[id].split(' ')[0]}</button>
                        <button type="button" className="px-1.5 py-1 text-sm hover:text-rose-500 disabled:opacity-30" disabled={list.length === 1} onClick={() => toggle(id)} aria-label={'移除' + actions[id].split(' ')[0]}>−</button>
                    </div>)}
                </div>
            </>}
            <input className="mx-3 rounded-xl bg-slate-400/10 px-3 py-2 text-xs text-inherit placeholder:text-slate-400 focus:ring-2 focus:ring-primary outline-none" aria-label="搜索功能" placeholder="搜索功能" value={query} onChange={e => setQuery(e.target.value)} />
            <div key={term} className="min-h-0 overflow-y-auto no-scrollbar pb-2">
                {actionGroups.map(([title, keys]) => {
                    const visible = keys.filter(k => byKey.has(k) && (title + actions[k]).toLowerCase().replace(/\s/g,'').includes(term));
                    if (!visible.length) return null;
                    return <section key={title}>
                        <div className="pt-3 px-4 text-[11px] font-bold opacity-75">{title}</div>
                        <div className={grid}>{visible.map(id => {
                            const tile = byKey.get(id)!;
                            if (!editing) return tile;
                            const pinned = list.includes(id);
                            return <button key={id} type="button" aria-pressed={pinned} disabled={pinned && list.length === 1}
                                onClick={() => toggle(id)} className="relative flex flex-col items-center gap-2 rounded-xl hover:opacity-80 active:scale-95 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary">
                                {tile.props.children}
                                <span className={'absolute -top-1 right-1 rounded-full w-5 h-5 text-xs font-bold leading-5 ' + (pinned ? 'bg-primary text-white' : 'bg-slate-200 text-slate-600')}>{pinned ? '✓' : '+'}</span>
                            </button>;
                        })}</div>
                    </section>;
                })}
                <div className="hidden only:block p-6 text-center text-xs opacity-70">未找到功能</div>
            </div>
        </>}
    </div>;
}
