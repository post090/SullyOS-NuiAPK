import type {JobDocumentReceipt} from '../types';
import type {JobDocument} from './jobDocument';

export function documentReceipt(document:JobDocument,part=1,parts=1):JobDocumentReceipt {
    const {documentId,pages}=document;
    const receipt:JobDocumentReceipt={documentId,part,parts};
    if (pages.length && part===1) {
        receipt.pages=pages.map(({status})=>{
            if(status==='empty'||status==='failed')throw new Error('请先核对没读到的页面');
            return status;
        });
    }
    return receipt;
}

export function readDocumentReceipt(value:JobDocumentReceipt|undefined):JobDocumentReceipt|undefined {
    if (value===undefined) return;
    if (!value || typeof value.documentId!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.documentId)
        || !Number.isSafeInteger(value.part) || !Number.isSafeInteger(value.parts) || value.part<1 || value.part>value.parts
        || (value.pages!==undefined && (value.part!==1 || !Array.isArray(value.pages) ||
            value.pages.some(p=>!['read','recognized','manual','skipped'].includes(p))))) throw new Error('求职文件收件信息有误');
    const {documentId,part,parts,pages}=value;
    return {documentId,part,parts,...(pages && {pages})};
}

export function receiptLabel({pages,part,parts}:JobDocumentReceipt) {
    const skipped=pages?.flatMap((status,i)=>status==='skipped'?[i+1]:[]);
    return [parts>1?'第 '+part+'/'+parts+' 段':'',pages?'原件 '+pages.length+' 页':'',
        skipped?.length?'已跳过第 '+skipped.join('、')+' 页':''].filter(Boolean).join('　');
}
