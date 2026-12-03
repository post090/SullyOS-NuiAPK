import React from 'react';
import { CaretDown } from '@phosphor-icons/react';

export default function DiagnosticRow({ title, icon, count, children, ...props }: React.ComponentProps<'details'> & {
  title: string; icon: React.ReactNode; count?: number;
}) {
  return <details {...props} className="group w-full min-w-0 text-left text-xs font-normal normal-case tracking-normal text-slate-600">
    <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-2.5 focus-visible:outline-primary [&::-webkit-details-marker]:hidden">
      <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600">{icon}</span>
      <span className="min-w-0 flex-1 text-sm font-medium text-slate-700">{title}</span>
      {count !== undefined && <span className={`rounded-full px-2 py-0.5 text-[11px] tabular-nums ${count ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-500'}`}>{count} 条</span>}
      <CaretDown aria-hidden="true" size={15} weight="bold" className="shrink-0 text-slate-400 transition-transform group-open:rotate-180"/>
    </summary>
    <div className="mx-4 border-t border-slate-100 pb-4 pt-1 [&_button]:min-h-10 [&_button]:rounded-xl [&_button]:border-slate-200 [&_button]:bg-slate-50 [&_button]:font-medium [&_textarea]:rounded-xl [&_textarea]:bg-slate-50">{children}</div>
  </details>;
}
