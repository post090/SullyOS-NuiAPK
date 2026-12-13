import type {JobResume} from '../types';
import {extractPdfText, isPdfFile} from './pdfText';
import {extractDocxText} from './docxText';

export async function readJobDocument(file: File) {
    let format: JobResume['sourceFormat'] = 'txt';
    let rawText: string;
    if (isPdfFile(file)) {
        format = 'pdf';
        const result = await extractPdfText(await file.arrayBuffer(), {maxPages: 50, requirePageText: true});
        if (result.extractedPages < result.pageCount) throw new Error('文件超过 50 页，请分开发送');
        rawText = result.text;
    } else if (/\.docx$/i.test(file.name)) {
        format = 'docx';
        rawText = await extractDocxText(file);
    } else if (/\.(txt|md)$/i.test(file.name)) {
        rawText = await file.text();
    } else throw new Error('请选择 PDF、DOCX、TXT 或 Markdown 文件');
    if (!rawText.trim()) throw new Error('没有读到正文');
    return {name: file.name.replace(/\.[^.]+$/, ''), format, rawText: rawText.trim()};
}
