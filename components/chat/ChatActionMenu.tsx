import SearchField from '../os/SearchField';
import { matchesSearch } from '../../utils/textSearch';
import React, { useRef, useState } from 'react';
import { actions, actionGroups, defaultActions, swapActions, type ActionLayout } from '../../utils/chatActionLayout';
import { editSettings } from '../../utils/settingsEdit';
import {trackEvent} from '../../utils/analytics';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';

const PAGE_SIZE = 8;

export interface MenuBinding {
    layout?: ActionLayout;
    save: (layout: ActionLayout) => boolean | void;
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
    const initial = useRef(layout);
    const fields = (source: ActionLayout) => ({shared: source.shared, own: source.personal[charId]});
    const {patch, conflicts} = editSettings(fields(initial.current), fields(draft), fields(layout));
    const [history, setHistory] = useState<{draft: ActionLayout; specific: boolean; page: number}[]>([]);
    const [selection, setSelection] = useState<string | null>(null);
    const slots = useRef<HTMLDivElement>(null);
    const [commonPage, setCommonPage] = useState(0);
    const [editPage, setEditPage] = useState(0);
    const [previousSearch, setPreviousSearch] = useState<string | null>(null);
    const swipe = useRef<{x: number; y: number} | null>(null);
    const moved = useRef(false);
    const editing = mode === 'edit';
    const list = editing ? (specific && draft.personal[charId]) || draft.shared : layout.personal[charId] ?? layout.shared;
    const visible = list.filter(id => byKey.has(id));
    const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
    const page = Math.max(0, Math.min(editing ? editPage : commonPage, pageCount - 1));
    const items = visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const pick = selection && byKey.has(selection) ? selection : null;
    const change = (next: string[] | null, nextPage = page) => {
        setHistory(old => [...old, {draft, specific, page}]);
        if (next === null) {
            const personal = {...draft.personal};
            delete personal[charId];
            setDraft({...draft, personal});
        } else {
            setDraft(specific ? {...draft, personal: {...draft.personal, [charId]: next}} : {...draft, shared: next});
        }
        setEditPage(nextPage);
        setSelection(null);
    };
    const toggle = (id: string) => {
        const index = visible.indexOf(id);
        if (index >= 0) change(list.filter(k => k !== id), Math.max(0, Math.floor(Math.min(index, visible.length - 2) / PAGE_SIZE)));
        else if (pick) change(list.map(v => v === pick ? id : v), Math.floor(visible.indexOf(pick) / PAGE_SIZE));
        else change([...list, id], Math.floor(visible.length / PAGE_SIZE));
    };
    const close = (search: string | null) => {
        setMode(search === null ? 'common' : 'all');
        setQuery(search ?? '');
        setSelection(null);
        setHistory([]);
    };
    useLocalBackHandler(() => { if (query) setQuery(''); else close(editing ? previousSearch : null); return true; }, 55, mode !== 'common');
    const button = 'px-3 py-2 rounded-xl text-xs font-bold transition-colors hover:opacity-80 active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-primary';
    const grid = 'sully-chat-action-page grid grid-cols-4 gap-x-1 gap-y-4 px-2 py-3';
    const selected = dark ? 'bg-white/15 text-white' : acnh ? 'bg-white/70 text-[#725d42]' : 'bg-slate-500/10 text-primary';
    const term = query.trim();
    const pages = pageCount > 1 && <div className="flex items-center" role="group" aria-label="常用分页">
        {Array.from({length: pageCount}, (_, index) => (
            <button key={index} type="button" aria-label={`第 ${index + 1} 页`} aria-current={page === index ? 'page' : undefined}
                onClick={() => editing ? setEditPage(index) : setCommonPage(index)}
                className="flex h-8 w-6 items-center justify-center rounded-xl hover:opacity-80 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary">
                <span data-active={page === index} className={'sully-chat-page-dot h-2 rounded-full bg-current transition-all ' + (page === index ? 'w-5' : 'w-2 opacity-30')} />
            </button>
        ))}
    </div>;
    return <div className={'flex min-h-0 flex-col ' + (mode === 'common' ? 'max-h-72 ' : '') + (dark ? 'text-slate-200' : acnh ? 'text-[#725d42]' : 'text-slate-600')}>
        <div className="flex shrink-0 flex-wrap items-center gap-1 px-3 pt-2">
            {editing ? <>
                <button className={button} onClick={() => close(previousSearch)}>取消</button>
                {[false,true].map(role => <button key={String(role)} aria-pressed={role === specific}
                    className={button + (specific === role ? ' ' + selected : '')}
                    onClick={() => { setSpecific(role); setSelection(null); setEditPage(0); }}>{role ? '此角色' : '通用'}</button>)}
                <button className={button + ' ml-auto bg-primary-fill text-on-primary'} disabled={!visible.length || !draft.shared.length || draft.personal[charId]?.length === 0}
                    onClick={() => {
                        const personal = {...layout.personal};
                        if ('own' in patch) {
                            if (patch.own) personal[charId] = patch.own;
                            else delete personal[charId];
                        }
                        if (Object.keys(patch).length && binding.save({shared: patch.shared ?? layout.shared, personal}) === false) return;
                        setCommonPage(!specific && personal[charId] ? commonPage : page);
                        close(null);
                    }}>{conflicts.length ? '覆盖' : '完成'}</button>
            </> : <>
                <button className={button + (mode === 'common' ? ' ' + selected : '')} onClick={() => close(null)}>常用</button>
                <button className={button + (mode === 'all' ? ' ' + selected : '')} onClick={() => setMode('all')}>全部</button>
                {mode === 'common' && pages}
                <button className={button + ' ml-auto'} onClick={() => {
                    setPreviousSearch(mode === 'all' ? query : null); setEditPage(page);
                    trackEvent('打开常用编辑'); setMode('edit'); setQuery(''); initial.current = layout; setDraft(layout); setHistory([]); setSpecific(!!layout.personal[charId]);
                }}>编辑</button>
            </>}
        </div>
        {editing && conflicts.length > 0 && <div role="alert" className="mx-3 mb-1 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {conflicts.map(key => key === 'shared' ? '通用' : '此角色').join('、')}布局已更改，取消可保留新布局
        </div>}
        {mode === 'common' ? <div role="group" aria-label={`常用功能第 ${page + 1} 页`}
            className={grid + ' overflow-y-auto no-scrollbar touch-pan-y' + (pageCount > 1 ? ' grid-rows-2' : '')}
            onPointerDownCapture={() => { moved.current = false; }}
            onTouchStart={e => {
                const touch = e.touches[0];
                swipe.current = pageCount > 1 && e.touches.length === 1 ? {x: touch.clientX, y: touch.clientY} : null;
            }}
            onTouchCancel={() => { swipe.current = null; }}
            onTouchEnd={e => {
                if (!swipe.current) return;
                const dx = e.changedTouches[0].clientX - swipe.current.x;
                const dy = e.changedTouches[0].clientY - swipe.current.y;
                swipe.current = null;
                if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
                    moved.current = true;
                    setCommonPage(Math.max(0, Math.min(pageCount - 1, page + (dx < 0 ? 1 : -1))));
                }
            }}
            onClickCapture={e => {
                if (moved.current && e.detail) { e.preventDefault(); e.stopPropagation(); }
            }}>
            {items.length ? items.map(id => byKey.get(id)) : <div className="col-span-4 p-6 text-center text-xs opacity-70">暂无常用功能</div>}
        </div> : <>
            {editing && <>
                <div className="flex items-center px-3 text-xs">
                    <span className="min-w-0 flex-1 truncate">{pick ? actions[pick].split(' ')[0] : specific && !draft.personal[charId] ? '跟随通用' : visible.length + ' 项'}</span>
                    {pages}
                    <button className={button} disabled={!history.length} onClick={() => {
                        const last = history[history.length - 1];
                        setDraft(last.draft); setSpecific(last.specific); setEditPage(last.page);
                        setHistory(history.slice(0,-1)); setSelection(null);
                    }}>撤销</button>
                    <button className={button} disabled={specific ? !draft.personal[charId] : list.length === defaultActions.length && list.every((id, i) => id === defaultActions[i])}
                        onClick={() => change(specific ? null : defaultActions, 0)}>{specific ? '跟随通用' : '恢复默认'}</button>
                </div>
                <div ref={slots} className="grid grid-cols-4 gap-1 px-3 pb-2">
                    {!items.length && <div className="col-span-4 py-2 text-center text-xs opacity-70">暂无常用功能</div>}
                    {items.map(id => <div key={id} className={'flex min-w-0 items-center rounded-xl ' + (pick === id ? 'ring-2 ring-primary ' + selected : 'bg-slate-400/10')}>
                        <button type="button" data-slot={list.indexOf(id)} className="touch-none select-none flex-1 min-w-0 truncate text-[11px] font-semibold py-2 pl-1 hover:opacity-80 focus-visible:ring-2 focus-visible:ring-primary"
                          aria-pressed={pick === id}
                          onPointerDown={e => { moved.current = false; e.currentTarget.setPointerCapture(e.pointerId); }}
                          onPointerUp={e => {
                            const dest = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-slot]');
                            if (dest && slots.current!.contains(dest) && dest !== e.currentTarget) {
                                moved.current = true; change(swapActions(list, list.indexOf(id), Number(dest.dataset.slot)));
                            }
                          }}
                          onClick={e => {
                            if (moved.current && e.detail) return;
                            if (pick && pick !== id) change(swapActions(list, list.indexOf(pick), list.indexOf(id)));
                            else setSelection(pick === id ? null : id);
                          }}>{actions[id].split(' ')[0]}</button>
                        <button type="button" className="rounded-xl px-1.5 py-1 text-sm hover:text-rose-500 disabled:opacity-30 focus-visible:ring-2 focus-visible:ring-primary" disabled={visible.length === 1} onClick={() => toggle(id)} aria-label={'移除' + actions[id].split(' ')[0]}>−</button>
                    </div>)}
                </div>
            </>}
            <SearchField className="mx-3 shrink-0" inputClassName="rounded-xl bg-slate-400/10 py-2 text-sm text-inherit placeholder:text-slate-400 focus:ring-2 focus:ring-primary outline-none" aria-label="搜索功能" placeholder="搜索功能" value={query} onChange={setQuery} dismissOutside />
            <div key={term} className="min-h-0 overflow-y-auto no-scrollbar pb-2">
                {actionGroups.map(([title, keys]) => {
                    const matches = keys.filter(k => byKey.has(k) && matchesSearch(title + actions[k], term));
                    if (!matches.length) return null;
                    return <section key={title}>
                        <div className="pt-3 px-4 text-[11px] font-bold opacity-75">{title}</div>
                        <div className={grid}>{matches.map(id => {
                            const tile = byKey.get(id)!;
                            if (!editing) return tile;
                            const pinned = list.includes(id);
                            return <button key={id} type="button" aria-pressed={pinned} disabled={pinned && visible.length === 1}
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
