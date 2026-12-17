import {shareOrDownloadBlob} from './shareExport';
import {openBackupArchiveWriter} from './backupArchiveWriter';
import type { JobNote, JobNoteKind } from '../types';

const KIND_LABEL: Record<JobNoteKind, string> = {
    eval: '面试评价', resume_advice: '简历建议', analysis: '岗位分析', note: '随手记',
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** 文件名/压缩包名用的时间戳：20260731-113059。 */
export const exportStamp = (d: Date = new Date()): string =>
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** 笔记标题 → 安全文件名：去掉 Windows/Android 非法字符与控制符，压掉多余空白并限长。 */
export const safeFileName = (name: string, fallback = '笔记'): string => {
    const cleaned = (name || '')
        .replace(/[\\/:*?"<>|]/g, ' ')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return (cleaned || fallback).slice(0, 60);
};

/** 一篇笔记 → 纯文本（带标题/类型/标签/时间抬头 + 正文）。 */
export const noteToTxt = (note: JobNote): string => {
    const created = new Date(note.createdAt).toLocaleString('zh-CN');
    const updated = note.updatedAt ? new Date(note.updatedAt).toLocaleString('zh-CN') : '';
    const head = [
        note.title || '（无标题）',
        `【类型】${KIND_LABEL[note.kind] || '笔记'}`,
        (note.tags && note.tags.length) ? `【标签】${note.tags.join('、')}` : '',
        `【创建】${created}`,
        (updated && updated !== created) ? `【更新】${updated}` : '',
        '────────────────────',
        '',
    ].filter(Boolean).join('\n');
    return `${head}${note.content || ''}\n`;
};

export type ExportResult = Awaited<ReturnType<typeof shareOrDownloadBlob>>;

export const exportSingleNote = async (note:JobNote):Promise<ExportResult> =>
    shareOrDownloadBlob({fileName:`${safeFileName(note.title)}.txt`,blob:new Blob([noteToTxt(note)],{type:'text/plain;charset=utf-8'}),
        shareTitle:note.title || '笔记',preferDownloadOnWeb:true,nativeChunked:true});

export const exportAllNotes = async (notes:JobNote[]):Promise<ExportResult> =>
    exportTextEntries(notes.map(note=>({name:note.title,text:noteToTxt(note)})),{zipBaseName:'上岸计划笔记',shareTitle:'上岸计划笔记'});

export const exportTextEntries = async (
    entries: { name: string; text: string }[],
    opts: { zipBaseName: string; shareTitle: string },
): Promise<ExportResult> => {
    if (!entries.length) throw new Error('没有可导出的内容');
    const zip=await openBackupArchiveWriter({limitMemoryFallback:true});
    const used=new Set<string>();
    try{
        for (const [idx,e] of entries.entries()) {
            const base=safeFileName(e.name,`条目${idx+1}`);
            let name=base+'.txt';
            let k=2;
            while (used.has(name)) name=base+'('+(k++)+').txt';
            used.add(name);
            await zip.add(name,e.text);
        }
        const file=await zip.close();
        try{
            return await shareOrDownloadBlob({fileName:opts.zipBaseName+'_'+exportStamp()+'.zip',blob:file.blob,
                shareTitle:opts.shareTitle,preferDownloadOnWeb:true,nativeChunked:true});
        }finally{await file.dispose();}
    }catch(error){
        await zip.abort();
        throw error;
    }
};
