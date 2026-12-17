import type {Message,VisionApiConfig} from '../types';
import {DB} from './db';
import {blobStore} from './blobStore';
import {isForwardImage} from './jobInbox';
import {describeImageWithVisionApi,isVisionApiReady,readVisionDescription} from './visionApi';

export class JobImageError extends Error {}

// 仅复用本轮核实过的请求副本，消息里的 jobForward 不能证明原图可读。
const prepared = new WeakSet<Message>();

function descriptionText(value:unknown) {
    if(typeof value!=='string')return '';
    const text=value.trim();
    return /^\[?(?:图片|原图|图片已丢失|图片已过期|图片(?:数据)?已不可用|User sent an image(?:, but the image data is no longer available)?)\]?$/i.test(text)?'':text;
}

export function jobImageReader(vision:VisionApiConfig|undefined,stripImages:boolean,charName:string,beforeRequest?:()=>Promise<void>){
    const seen=new Map<string,string|JobImageError>();
    const recognize=vision?.enabled===true;

    async function read(item:Message,url:string,cache:unknown,index?:number){
        const prefix=index?'转发第 '+index+' 条':'';
        const cached=recognize && descriptionText(cache);
        if(cached){
            if(isForwardImage(url))seen.set(url,cached);
            return cached;
        }
        if(!isForwardImage(url))throw new JobImageError(prefix+'缺少原图，请补发');
        const previous=seen.get(url);
        if(previous instanceof JobImageError)throw previous;
        if(previous)return previous;
        if(blobStore.isRef(url)){
            const blob=await blobStore.get(url);
            if(!blob?.size || !blob.type.startsWith('image/'))throw new JobImageError(prefix+'原图已不可用，请补发');
        }
        if(!recognize){
            if(stripImages)throw new JobImageError('当前不发送图片，请补充文字或开启识图');
            return;
        }
        if(!isVisionApiReady(vision))throw new JobImageError('识图配置不完整，未发送图片');
        await beforeRequest?.();
        let description:string;
        try {
            description=descriptionText(await describeImageWithVisionApi(url,vision,{
                appId:'chat',appName:'消息',charId:item.charId,charName,purpose:'识图',
            }));
        } catch {
            const problem=new JobImageError('识图失败，费用未确认，请核对后重试');
            seen.set(url,problem);
            throw problem;
        }
        if(!description){
            const problem=new JobImageError('识图未返回有效内容，可能已计费，请核对后重试');
            seen.set(url,problem);
            throw problem;
        }
        seen.set(url,description);
        return description;
    }

    return async (item:Message):Promise<Message>=>{
        if(item.type==='image'){
            const previous=readVisionDescription(item);
            const description=await read(item,item.content,previous);
            if(!description)return item;
            if(description!==previous){
                const cache={visionDescription:description,visionRecognizedAt:Date.now(),visionModel:vision!.model.trim()};
                await DB.updateMessageMetadata(item.id,prev=>({...prev,...cache}));
            }
            return {...item,type:'text',content:'[图片：'+description+']'};
        }
        if(item.type!=='chat_forward'||prepared.has(item))return item;
        const forward=JSON.parse(item.content);
        const images:{index:number;url:string}[]=[];
        for(const [i,row] of forward.messages.entries()){
            if(row.type==='image')images.push({index:i+1,url:row.content});
        }
        const metadata={...item.metadata};
        delete metadata.jobForward;
        if(images.length && recognize){
            const bytes=new TextEncoder().encode(item.content);
            const signature=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.');
            const previous=metadata.jobImageDescriptions;
            const cached:Record<number,string>=previous?.signature===signature?{...previous.items}:{};
            const descriptions:string[]=[];
            for(const {index,url} of images){
                const description=(await read(item,url,cached[index],index))!;
                if(cached[index]!==description){
                    cached[index]=description;
                    await DB.updateMessageMetadata(item.id,prev=>({...prev,jobImageDescriptions:{signature,items:{...cached}}}));
                }
                descriptions.push('转发第 '+index+' 条图片：'+description);
            }
            metadata.jobForward={descriptions};
        }else if(images.length){
            for(const {index,url} of images)await read(item,url,undefined,index);
            metadata.jobForward={images};
        }
        const copy={...item,metadata};
        prepared.add(copy);
        return copy;
    };
}

export async function prepareJobForwards(materials:Message[],vision:VisionApiConfig|undefined,stripImages:boolean,charName:string){
    const prepare=jobImageReader(vision,stripImages,charName);
    const result:Message[]=[];
    for(const item of materials)result.push(item.type==='chat_forward'?await prepare(item):item);
    return result;
}
