import type {JobResume} from '../types';
import {extractPdfText, isPdfFile} from './pdfText';
import {extractDocxText} from './docxText';

export async function readJobDocument(file: File, reviewMissingPages = false) {
    let format: JobResume['sourceFormat'] = 'txt';
    let rawText: string;
    let emptyPages: number[] | undefined;
    const failedPages:number[]=[];
    const pages:{page:number;text:string}[]=[];
    if (isPdfFile(file)) {
        format = 'pdf';
        const result = await extractPdfText(await file.arrayBuffer(), {
            requirePageText: !reviewMissingPages,
            onPageText:(page,text)=>{ pages.push({page,text}); },
            onPageFailure:reviewMissingPages?page=>failedPages.push(page):undefined,
        });
        emptyPages = result.emptyPages;
        rawText = pages.filter(p=>p.text.trim()).map(p=>'【第 '+p.page+' 页】\n'+p.text).join('\n\n');
    } else if (/\.docx$/i.test(file.name)) {
        format = 'docx';
        rawText = await extractDocxText(file);
    } else if (/\.(txt|md)$/i.test(file.name)) {
        rawText = await file.text();
    } else throw new Error('请选择 PDF、DOCX、TXT 或 Markdown 文件');
    if (!rawText.trim()&&!(reviewMissingPages&&emptyPages?.length)) throw new Error(emptyPages?.length ? '没有读到文字，请在单聊补发清晰截图' : '没有读到正文');
    return {name: file.name.replace(/\.[^.]+$/, ''), format, rawText:rawText.trim(),emptyPages,failedPages,pageCount:pages.length};
}
