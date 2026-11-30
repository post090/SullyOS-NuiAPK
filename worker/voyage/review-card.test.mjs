import {JSDOM} from 'jsdom';
import {expect,it,vi} from 'vitest';
import {cardHtml} from './review-card.mjs';

it.each(['approve','return'])('binds the %s button to the displayed edition and keeps the owner’s exact words',async decision=>{
    const original={requestId:'card_fixture-review',version:6,digest:'c'.repeat(64),destination:'河港',outline:'给旅行者的信。'};
    const words='  想在展厅再待一会儿。  ';
    const callTool=vi.fn().mockResolvedValue({content:[{type:'text',text:JSON.stringify({version:6,
        reviewStatus:decision==='approve'?'已通过，待旅行者审阅':'修改意见已寄给策划'})}]});
    const dom=new JSDOM(cardHtml,{runScripts:'dangerously',beforeParse(window){window.openai={toolOutput:original,callTool};}});
    try {
        const {window}=dom, d=window.document;
        window.dispatchEvent(new window.CustomEvent('openai:set_globals',{detail:{globals:{toolOutput:{...original,requestId:'card_another',version:7,digest:'d'.repeat(64)}}}}));
        expect(d.querySelector('#edition').textContent).toBe('第 6 版');
        if (decision==='return') {
            d.querySelector('#change').click();
            expect(d.querySelector('#send').disabled).toBe(true);
            const note=d.querySelector('#note'); note.value=words; note.dispatchEvent(new window.Event('input'));
        }
        const button=d.querySelector(decision==='approve'?'#approve':'#send');
        button.click(); button.click();
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(callTool).toHaveBeenCalledWith('record_chat_review',{requestId:original.requestId,version:6,digest:original.digest,
            decision,ownerReply:decision==='approve'?'通过':words});
        await vi.waitFor(()=>expect(d.querySelector('#status').textContent).toBe(decision==='approve'?'已通过，待旅行者审阅':'修改意见已寄给策划'));
        expect(button.disabled).toBe(true);
    } finally {dom.window.close();}
});
