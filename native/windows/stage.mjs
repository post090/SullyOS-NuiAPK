import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

const here=fileURLToPath(new URL('.',import.meta.url));
const dest=join(here,'../../dist');
const dir=join(here,'src-tauri','icons');
for(const html of ['shell','index','desktop-pet']){
    const entry=readFileSync(join(dest,html+'.html'),'utf8');
    const files=Array.from(entry.matchAll(/(?:href|src)="\/(assets\/build\/[^"]+)"/g),m=>m[1]);
    if(!files.some(name=>name.endsWith('.js'))||files.some(name=>!existsSync(join(dest,name))))throw Error('Incomplete entry '+html);
}
mkdirSync(dir,{recursive:true});
const logo=await sharp(join(here,'../../public/icons/icon-512.png')).resize(256,256).ensureAlpha().png().toBuffer();
const header=Buffer.alloc(22);
header.writeUInt16LE(1,2);
header.writeUInt16LE(1,4);
header.writeUInt16LE(1,10);
header.writeUInt16LE(32,12);
header.writeUInt32LE(logo.length,14);
header.writeUInt32LE(header.length,18);
writeFileSync(join(dir,'icon.png'),logo);
writeFileSync(join(dir,'icon.ico'),Buffer.concat([header,logo]));
