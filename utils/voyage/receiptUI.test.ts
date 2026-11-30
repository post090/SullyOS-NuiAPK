// @vitest-environment jsdom
import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import ChatMessage from '../../components/chat/MessageItem';
import type {ChatTheme,Message} from '../../types';
import {handleLocalBack} from '../localBackHandlers';
import {readVoyageReviewSnapshot} from './reviewHistory';
import type {TripDraft} from './letter';

vi.mock('./reviewHistory',()=>({readVoyageReviewSnapshot:vi.fn()}));
vi.mock('../../context/OSContext',()=>({useOSOptional:()=>null}));
await import('../../components/voyage/VoyagePlanPreview');
const target={letterId:'snap',digest:'e'.repeat(64),version:2,kind:'return'};
const draft:TripDraft={version:2,digest:target.digest,content:{destination:'海港',outline:'沿街散步',weather:'晴',alternatives:'室内',sources:['https://example.org/port'],
    itinerary:{timeZone:'Asia/Tokyo',stops:[{day:1,startLocal:'08:10',durationMinutes:60,place:'画廊',route:'步行',cost:'免费',weatherPlan:'雨天进馆',
        placeNotes:'原作',scene:'到站才看见的红色帆船',choices:['看看','休息'],sourceNumbers:[1],visuals:{photos:[{
            caption:'屋顶',credit:'图库作者',license:'CC BY',licenseUrl:'https://example.org/license',imageUrl:'https://example.org/roof.jpg',sourceUrl:'https://example.org/art',
        }]}}]}}};

it('opens the dated version on a chat receipt, isolates the actual role copy, and closes in place with Android Back',async()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
    vi.mocked(readVoyageReviewSnapshot).mockResolvedValue({charId:'reader',roleText:'第 1 天画廊，约 60 分钟，轻松。',draft});
    const bubble={textColor:'#222222',backgroundColor:'#ffffff',borderRadius:16,opacity:1};
    const theme:ChatTheme={id:'paper',name:'测试',type:'preset',user:bubble,ai:bubble};
    const message:Message={id:9,charId:'reader',role:'assistant',content:'想把画廊放在上午。',type:'text',timestamp:1,metadata:{voyageReviewCard:target}};
    const host=document.createElement('div'); document.body.append(host); const root=createRoot(host);
    try {
        await act(async()=>root.render(React.createElement(ChatMessage,{msg:message,isFirstInGroup:true,isLastInGroup:true,activeTheme:theme,
            charAvatar:'',charName:'收件人',userAvatar:'',onLongPress:vi.fn(),onReply:vi.fn(),selectionMode:false,isSelected:false,onToggleSelect:vi.fn()})));
        const card=host.querySelector<HTMLButtonElement>('[data-voyage-kind="return"]')!;
        expect(card.textContent).toContain('行程修改笺'); expect(card.textContent).not.toContain('红色帆船');
        card.focus();
        expect(card.tagName).toBe('BUTTON'); expect(card.disabled).toBe(false);
        await act(async()=>card.click());
        await act(async()=>{await vi.dynamicImportSettled();});
        const dialog=await vi.waitFor(()=>{
            const d=document.body.querySelector<HTMLElement>('[role="dialog"]');
            expect(d?.textContent,document.body.textContent || '空页面').toContain('第 1 天画廊，约 60 分钟，轻松。');return d!;
        });
        expect(readVoyageReviewSnapshot).toHaveBeenCalledWith('snap','reader',2,target.digest,undefined);
        expect(dialog.textContent).not.toContain('红色帆船'); expect(dialog.querySelector('[role="tab"][aria-selected=true]')?.textContent).toBe('角色收到的行程');
        await act(async()=>dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].click());
        expect(dialog.textContent).toContain('到站才看见的红色帆船');
        await act(async()=>{
            const stop=dialog.querySelector('details')!;
            stop.open=true; stop.dispatchEvent(new Event('toggle'));
        });
        expect(dialog.querySelector('figcaption')?.textContent).toContain('图库作者');
        await act(async()=>{expect(handleLocalBack()).toBe(true);});
        expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(card);
        expect(host.contains(card)).toBe(true);
        vi.mocked(readVoyageReviewSnapshot).mockResolvedValue(undefined);
        await act(async()=>card.click());
        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('本机还没有这版寄稿的留底。');
        expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('到站才看见的红色帆船');
    } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks();}
});
