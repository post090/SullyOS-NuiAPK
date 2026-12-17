import type {JobResume} from '../types';
import {extractPdfText, isPdfFile} from './pdfText';
import {extractDocxText} from './docxText';

type LocalStatus = 'read' | 'empty' | 'failed';
export type JobPage = {
    page: number;
    text: string;
    source: LocalStatus;
    status: LocalStatus | 'recognized' | 'manual' | 'skipped';
    issue?: string;
};

export type JobDocument = {
    documentId: string;
    name: string;
    format: JobResume['sourceFormat'];
    rawText: string;
    pages: JobPage[];
    pageCount: number;
    emptyPages?: number[];
    failedPages: number[];
};

function pdfContent(pages: JobPage[]) {
    const emptyPages = pages.filter(p => p.status === 'empty' || p.status === 'failed').map(p => p.page);
    return {
        pages,
        pageCount: pages.length,
        rawText: pages.filter(p => p.text).map(p => '【第 '+p.page+' 页】\n'+p.text).join('\n\n'),
        emptyPages: emptyPages.length ? emptyPages : undefined,
        failedPages: pages.filter(p => p.status === 'failed').map(p => p.page),
    };
}

export function updateJobPage(doc: JobDocument, page: number, change: Pick<JobPage, 'status' | 'text' | 'issue'>): JobDocument {
    const pages = doc.pages.map(p => p.page === page ? {...p, issue: undefined, ...change} : p);
    return {...doc, ...pdfContent(pages)};
}

export async function readJobDocument(file: File, reviewMissingPages = false): Promise<JobDocument> {
    const identity = {documentId: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, '')};
    let format: JobResume['sourceFormat'] = 'txt';
    let rawText: string;
    if (isPdfFile(file)) {
        const pages: JobPage[] = [];
        let failedPage: number | undefined;
        await extractPdfText(await file.arrayBuffer(), {
            requirePageText: !reviewMissingPages,
            onPageFailure: reviewMissingPages ? page => { failedPage = page; } : undefined,
            onPageText(page, text) {
                const source = failedPage === page ? 'failed' : text ? 'read' : 'empty';
                pages.push({page, text, source, status: source});
            },
        });
        if (!pages.length) throw new Error('没有读到正文');
        return {...identity, format: 'pdf', ...pdfContent(pages)};
    } else if (/\.docx$/i.test(file.name)) {
        format = 'docx';
        rawText = await extractDocxText(file);
    } else if (/\.(txt|md)$/i.test(file.name)) {
        rawText = await file.text();
    } else throw new Error('请选择 PDF、DOCX、TXT 或 Markdown 文件');
    if (!rawText.trim()) throw new Error('没有读到正文');
    return {...identity, format, rawText: rawText.trim(), pages: [], failedPages: [], pageCount: 0};
}
