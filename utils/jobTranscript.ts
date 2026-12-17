import type {JobSession} from '../types';
import {textSections,jobPageSize,groupBySize} from './jobSections';

export function practicePages(session:JobSession){
    const rows=session.messages.flatMap((m,i)=>{
        const prefix='[记录 '+(i+1)+'] ';
        return textSections(m.content).map(({text},j)=>({
            role:m.role==='user'?'user':'assistant',
            content:prefix+(j?'（续）':'')+text,
        }));
    });
    return groupBySize(rows,m=>m.content.length,jobPageSize);
}

export function practiceEvidence(session:JobSession){
    const round=session.interview;
    if(!round)return '';
    const asked=round.finished?round.questions.length:round.currentIndex+1;
    const lines=round.questions.slice(0,asked).map((q,i)=>'第 '+(i+1)+' 题：'+q);
    if(asked<round.questions.length)lines.push('尚未提问：第 '+(asked+1)+' 至 '+round.questions.length+' 题');
    return lines.join('\n');
}
