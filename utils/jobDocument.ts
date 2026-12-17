import type {JobResume} from '../types';
import {extractPdfText, isPdfFile} from './pdfText';
import {extractDocxText} from './docxText';

export async function readJobDocument(file: File, reviewMissingPages = false) {
    let format: JobResume['sourceFormat'] = 'txt';
    let rawText: string;
    let emptyPages: number[] | undefined;
    if (isPdfFile(file)) {
        format = 'pdf';
        const result = await extractPdfText(await file.arrayBuffer(), {maxPages: 50, requirePageText: !reviewMissingPages});
        if (result.extractedPages < result.pageCount) throw new Error('文件超过 50 页，请分开发送');
        emptyPages = result.emptyPages;
        rawText = result.text;
    } else if (/\.docx$/i.test(file.name)) {
        format = 'docx';
        rawText = await extractDocxText(file);
    } else if (/\.(txt|md)$/i.test(file.name)) {
        rawText = await file.text();
    } else throw new Error('请选择 PDF、DOCX、TXT 或 Markdown 文件');
    if (!rawText.trim()) throw new Error(emptyPages?.length ? '没有读到文字，请在单聊补发清晰截图' : '没有读到正文');
    return {name: file.name.replace(/\.[^.]+$/, ''), format, rawText: rawText.trim(), emptyPages};
}
