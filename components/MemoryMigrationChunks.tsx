import React, { useMemo, useState } from 'react';

type Chunk = { key: string; count: number };
type Props = {
    chunks: Chunk[];
    selected: Set<string>;
    onChange: (selected: Set<string>) => void;
    disabled: boolean;
};

const recentMonths = 3;
const actionClass = 'min-h-8 rounded-lg px-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 focus-visible:outline-amber-600 active:bg-amber-200 disabled:opacity-50';

export default function MemoryMigrationChunks({ chunks, selected, onChange, disabled }: Props) {
    const [expanded, setExpanded] = useState(false);
    const months = useMemo(() => {
        const groups = new Map<string, Chunk[]>();
        for (const chunk of chunks) {
            const month = chunk.key.split(' ')[0];
            if (!groups.has(month)) groups.set(month, []);
            groups.get(month)!.push(chunk);
        }
        return [...groups].reverse();
    }, [chunks]);
    const collapsible = months.length > recentMonths;
    const visible = expanded ? months : months.slice(0, recentMonths);
    const hidden = selected.size - visible.reduce((n, [, parts]) => n + parts.filter(p => selected.has(p.key)).length, 0);

    return (
        <div className="mb-3 text-xs text-amber-900">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 font-semibold">
                <span>{selected.size ? `已选 ${selected.size} 个分块` : '全部月份'}{hidden > 0 && `（含已折叠的 ${hidden} 块）`}</span>
                {selected.size > 0 && <button type="button" disabled={disabled} className={actionClass} onClick={() => onChange(new Set())}>清除选择</button>}
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto overscroll-contain py-1">
                {visible.map(([month, parts]) => (
                    <div key={month} className="flex flex-wrap items-center gap-1" role="group" aria-label={month}>
                        <span className="mr-1 font-semibold tabular-nums text-stone-600">{month === 'unknown' ? '日期未知' : month}</span>
                        <div className="flex flex-wrap gap-1">
                            {parts.map(({ key, count }) => (
                                <button key={key} type="button" aria-pressed={selected.has(key)} disabled={disabled}
                                    className="min-h-8 rounded-lg border border-stone-300 bg-white px-2 text-[11px] font-semibold text-stone-600 hover:border-amber-500 focus-visible:outline-amber-600 active:bg-amber-100 disabled:opacity-50 aria-pressed:border-amber-500 aria-pressed:bg-amber-100 aria-pressed:text-amber-900"
                                    onClick={() => {
                                        const next = new Set(selected);
                                        if (next.has(key)) next.delete(key);
                                        else next.add(key);
                                        onChange(next);
                                    }}>
                                    {key === month ? '整月' : key.slice(month.length + 1)} ({count}条)
                                </button>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
            {collapsible && (
                <button type="button" aria-expanded={expanded} className={actionClass + ' mt-1 w-full bg-amber-100/60'} onClick={() => setExpanded(!expanded)}>
                    {expanded ? '收起早期月份' : `展开更早的 ${months.length - recentMonths} 个月`}
                </button>
            )}
        </div>
    );
}
