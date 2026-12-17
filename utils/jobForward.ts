import type {Message,VisionApiConfig} from '../types';
import {DB} from './db';
import {isForwardImage} from './jobInbox';
import {describeImageWithVisionApi} from './visionApi';

export async function prepareJobForwards(materials:Message[],vision:VisionApiConfig|undefined,stripImages:boolean,charName:string){
    const result:Message[]=[];
    const seen=new Map<string,string>();
    for(const item of materials){
        if(item.type!=='chat_forward'){result.push(item);continue;}
        const forward=JSON.parse(item.content);
        const images:{index:number;url:string}[]=[];
        for(const [i,row] of forward.messages.entries()){
            if(row.type!=='image')continue;
            if(!isForwardImage(row.content))throw new Error('资料 #'+item.id+' 转发第 '+(i+1)+' 条缺少原图');
            images.push({index:i+1,url:row.content});
        }
        const metadata={...item.metadata};
        delete metadata.jobForward;
        if(images.length && vision?.enabled){
            const bytes=new TextEncoder().encode(item.content);
            const signature=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.');
            const previous=metadata.jobImageDescriptions;
            const cached:Record<number,string>=previous?.signature===signature?{...previous.items}:{};
            const descriptions:string[]=[];
            for(const {index,url} of images){
                const description=cached[index] || seen.get(url) || await describeImageWithVisionApi(url,vision,{
                    appId:'chat',appName:'消息',charId:item.charId,charName,purpose:'识图',
                });
                if(!cached[index]){
                    cached[index]=description;
                    await DB.updateMessageMetadata(item.id,prev=>({...prev,jobImageDescriptions:{signature,items:{...cached}}}));
                }
                seen.set(url,description);
                descriptions.push('转发第 '+index+' 条图片：'+description);
            }
            metadata.jobForward={descriptions};
        }else if(images.length){
            if(stripImages)throw new Error('资料 #'+item.id+' 含图片，请先补充文字或开启识图');
            metadata.jobForward={images};
        }
        result.push({...item,metadata});
    }
    return result;
}
