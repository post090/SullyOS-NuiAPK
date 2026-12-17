import type {DesktopFiles} from '../../../utils/chatFiles';
import {audioMimeFromName} from '../../../utils/audioApi';

type Media = {file:File; kind:'image'|'audio'};
export type DropItem = {id:number; error?:string} & (Media | {file:File; kind:'job'});
type SendMedia = DesktopFiles['send'];

export function collectFiles(files:File[]) {
    const items:DropItem[]=[];
    files.forEach((file,id)=>{
        if(!file.size)return;
        if(/\.(pdf|docx|txt|md)$/i.test(file.name))items.push({file,id,kind:'job'});
        else if(/^image\/(png|jpeg|gif|webp|avif|bmp|heic|heif)$/i.test(file.type))items.push({file,id,kind:'image'});
        else if(/\.(png|jpe?g|gif|webp|avif|bmp|heic|heif)$/i.test(file.name)){
            const ext=file.name.split('.').pop()!.toLowerCase();
            const image=new File([file],file.name,{type:'image/'+(ext==='jpg'?'jpeg':ext),lastModified:file.lastModified});
            items.push({file:image,id,kind:'image'});
        }
        else if(file.type.startsWith('audio/')||audioMimeFromName(file.name))items.push({file,id,kind:'audio'});
    });
    return items;
}

export function moveItem(items:DropItem[],from:number,to:number) {
    const next=items.slice();
    next.splice(to,0,...next.splice(from,1));
    return next;
}

export async function sendQueue(items:DropItem[],send:SendMedia,current:()=>boolean,progress:(count:number)=>void) {
    const media=items.filter((item):item is DropItem & Media=>item.kind!=='job');
    const results=new Map<number,string|undefined>();
    let interrupted='未完成发送';
    try {
        await send(media.map(({file,kind})=>({file,kind})),current,(index,error)=>{
            if(!current())return;
            results.set(media[index].id,error);
            progress(results.size);
        });
    } catch(error) {
        interrupted=error instanceof Error ? error.message : '发送中断';
    }
    const remaining:DropItem[]=[];
    for(const item of items){
        if(item.kind==='job')remaining.push(item);
        else if(!results.has(item.id))remaining.push({...item,error:interrupted});
        else if(results.get(item.id))remaining.push({...item,error:results.get(item.id)});
    }
    return remaining;
}
