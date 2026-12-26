import React, { useEffect, useState } from 'react';
import type { CharacterProfile, ListenSongConfig } from '../../types';
import Switch from '../os/Switch';
import { SettingsChanged } from '../../utils/settingsEdit';
import { isListenSongEnabled, listListenSources, type ListenSource } from '../../utils/songListening';

interface Props {
    char: CharacterProfile;
    userName: string;
    onChange: (config: ListenSongConfig) => void | Promise<void>;
}

const ListenSongSettings: React.FC<Props> = ({ char, userName, onChange }) => {
    const enabled = isListenSongEnabled(char);
    const config = char.listenSongConfig || {};
    const [sources, setSources] = useState<ListenSource[] | null>(null);

    const [loadingFailed, setLoadingFailed] = useState(false);
    const [reload, setReload] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const toggleId = React.useId();

    useEffect(() => {
        if (!enabled) return;
        let alive = true;
        setSources(null);
        setLoadingFailed(false);
        listListenSources(char, userName).then(
            list => { if (alive) setSources(list); },
            () => { if (alive) setLoadingFailed(true); },
        );
        return () => { alive = false; };
    }, [enabled, char.id, char.musicProfile?.updatedAt, userName, reload]);

    const save = async (next: ListenSongConfig) => {
        setSaving(true);
        setError('');
        try {
            await onChange(next);
        } catch (reason) {
            setError(reason instanceof SettingsChanged ? reason.message : '听歌设置未保存，请重试');
        } finally {
            setSaving(false);
        }
    };
    const selected = new Set(config.sources ?? sources?.map(s => s.key));
    const local = (sources ?? []).filter(s => selected.has(s.key));
    const write = (keys: Set<string>) => save({ ...config, sources: [...keys] });
    const toggleSource = (key: string) => {
        const next = new Set(selected);
        if (next.has(key)) next.delete(key); else next.add(key);
        write(next);
    };
    const setGroup = (origin: ListenSource['origin'], on: boolean) => {
        const next = new Set(selected);
        for (const s of sources || []) if (s.origin === origin) { if (on) next.add(s.key); else next.delete(s.key); }
        write(next);
    };
    const songTotal = new Set(local.flatMap(s => s.songs.map(song => song.id))).size;
    const button = 'shrink-0 min-h-8 rounded-lg px-2 text-xs font-semibold text-primary-text hover:bg-slate-100 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-40';

    const renderGroup = (origin: ListenSource['origin'], heading: string) => {
        const group = (sources || []).filter(s => s.origin === origin);
        if (group.length === 0) return null;
        return (
            <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="min-w-0 break-words text-xs font-bold text-slate-600">{heading}</span>
                    <span className="flex shrink-0 gap-1">
                        <button type="button" className={button} disabled={group.every(s => selected.has(s.key))} onClick={() => setGroup(origin, true)}>全选</button>
                        <button type="button" className={button} disabled={!group.some(s => selected.has(s.key))} onClick={() => setGroup(origin, false)}>全不选</button>
                    </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                    {group.map(s => {
                        const on = selected.has(s.key);
                        return (
                            <button
                                key={s.key}
                                type="button"
                                aria-pressed={on}
                                onClick={() => toggleSource(s.key)}
                                className={`min-h-8 max-w-full break-words rounded-2xl px-2.5 py-1 text-xs font-semibold transition-colors hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-50 ${on ? 'bg-primary-fill text-on-primary' : 'bg-slate-100 text-slate-600'}`}
                            >
                                {s.title}<span className="ml-1.5 opacity-80">{s.songs.length} 首</span>
                            </button>
                        );
                    })}
                </div>
            </div>
        );
    };

    return (
        <fieldset className="min-w-0 space-y-2 border-t border-slate-100 pt-3" disabled={saving} aria-busy={saving}>
            <div className="flex items-center justify-between gap-2">
                <label htmlFor={toggleId} className="flex-1 cursor-pointer text-xs font-bold text-slate-600">角色主动听歌</label>
                <Switch id={toggleId} checked={enabled} onChange={value => save({ ...config, enabled: value })} />
            </div>
            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
            {enabled && <div className="space-y-2">
                {loadingFailed ? (
                    <div className="flex items-center justify-between text-xs text-red-600" role="alert">
                        歌单读取失败
                        <button type="button" className={button} onClick={() => setReload(value => value + 1)}>重试</button>
                    </div>
                ) : sources === null ? (
                    <p role="status" className="text-xs text-slate-500">正在读取歌单…</p>
                ) : <>
                    {sources.length === 0 && <p className="text-xs text-slate-500">本机暂无歌单</p>}
                    {renderGroup('char', `${char.name} 的歌单`)}
                    {renderGroup('user', `${userName || '你'} 的歌`)}
                    <div className="flex flex-wrap items-center gap-x-3 text-xs leading-5 text-slate-500" role="status">
                        {sources.length > 0 && <span>{config.sources ? `已选 ${local.length} 个歌单` : '全部歌单'}</span>}
                        {sources.length > 0 && <span>{songTotal} 首</span>}
                        {selected.size > local.length && <span>另有 {selected.size - local.length} 个歌单在本机不可用，已保留</span>}
                    </div>
                </>}
                <details className="rounded-xl bg-slate-50 px-3 text-xs leading-relaxed text-slate-500">
                    <summary className="cursor-pointer rounded-lg py-2 font-semibold hover:text-primary-text focus-visible:ring-2 focus-visible:ring-primary-text">听歌范围与音频识别</summary>
                    <p className="pb-2">角色能从所选歌单里选歌，用音频识别 API 听歌并写日记。每轮从双方歌单各取最多 15 首。网易云歌单需先在本机打开一次。</p>
                </details>
            </div>}
        </fieldset>
    );
};

export default ListenSongSettings;
