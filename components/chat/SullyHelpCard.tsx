import React from 'react';
import { SULLY_HELP_DESK_AVATAR } from '../../utils/sullyIdentity';

export function SullyHelpCard({ onOpen }: { onOpen?: () => void }) {
    return (
        <button type="button" className="sully-chat-card-face flex items-center gap-3 rounded-2xl bg-white p-3 text-left text-slate-800 shadow-sm hover:brightness-95 focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-default disabled:opacity-60"
            onClick={onOpen} disabled={!onOpen}>
            <img src={SULLY_HELP_DESK_AVATAR} alt="" className="sully-chat-card-avatar h-10 w-10 rounded-xl" />
            <span className="sully-chat-card-body"><strong className="sully-chat-card-title block text-sm">找 Sully-11 答疑</strong>
                <span className="sully-chat-card-action text-xs text-slate-500">打开使用帮助 →</span></span>
        </button>
    );
}
