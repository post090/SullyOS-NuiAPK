import { DB } from '../db';
import type { VoyagePhoto } from './photos';
import { VOYAGE_PHOTO_RETRY_KEY } from './journalPhotos';

export type KeptPhoto = {photo:VoyagePhoto; photoRef:string};
const HOUR = 60*60*1000;
const delays = [HOUR/4,HOUR,6*HOUR,24*HOUR];
const maxEntries = 256;
type Failure = {attempts:number; next:number};
type CacheResult = 'local' | 'deferred' | 'attempted';
const downloads = new Map<string, Promise<CacheResult>>();
let failures: Map<string,Failure> | undefined;

function readFailures(): Map<string,Failure> {
    if (failures) return failures;
    failures = new Map();
    try {
        const rows:unknown = JSON.parse(localStorage.getItem(VOYAGE_PHOTO_RETRY_KEY) || '[]');
        if (!Array.isArray(rows)) return failures;
        const now=Date.now();
        for (const pair of rows.slice(-maxEntries)) {
            if (!Array.isArray(pair) || pair.length!==2) continue;
            const [key,item]=pair;
            if (typeof key==='string' && /^blobref:b_[a-f0-9]{64}$/.test(key) && item
                && Number.isInteger(item.attempts) && item.attempts>=1 && item.attempts<=delays.length
                && Number.isFinite(item.next) && item.next<=now+24*HOUR && item.next>now-7*24*HOUR)
                failures.set(key,{attempts:item.attempts,next:item.next});
        }
    } catch { /* Restricted storage still supports in-session retries. */ }
    return failures;
}

function saveFailures(rows: Map<string,Failure>) {
    while (rows.size>maxEntries) rows.delete(rows.keys().next().value!);
    try {
        if (rows.size) localStorage.setItem(VOYAGE_PHOTO_RETRY_KEY,JSON.stringify([...rows]));
        else localStorage.removeItem(VOYAGE_PHOTO_RETRY_KEY);
    } catch { /* In-memory backoff still applies on this device. */ }
}

const photoLimit = 10 * 1024 * 1024;
async function storePhoto({photo, photoRef}: KeptPhoto): Promise<boolean> {
    const key = photoRef.slice('blobref:'.length);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
        const res = await fetch(photo.imageUrl, {credentials:'omit', referrerPolicy:'no-referrer', signal:abort.signal});
        const type = res.headers.get('content-type')?.split(';')[0] || '';
        if (!res.ok || !/^image\/(png|jpeg|webp|avif|gif)$/i.test(type) || Number(res.headers.get('content-length')) > photoLimit || !res.body) return false;
        const reader = res.body.getReader(), chunks: BlobPart[] = [];
        let total = 0;
        for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > photoLimit) { await reader.cancel(); return false; }
            chunks.push(new Uint8Array(value).buffer);
        }
        if (!total) return false;
        await DB.putBlobAsset(key, new Blob(chunks, {type}));
        return true;
    } finally { abort.abort(); clearTimeout(timer); }
}
async function cachePhoto(kept:KeptPhoto): Promise<CacheResult> {
    const rows=readFailures(), key=kept.photoRef;
    const prior=rows.get(key);
    if ((prior && prior.next>Date.now() && prior.next<=Date.now()+24*HOUR)
        || (typeof navigator!=='undefined' && navigator.onLine===false)) return 'deferred';
    if (await DB.getBlobAsset(key.slice('blobref:'.length))) {
        if (rows.delete(key)) saveFailures(rows);
        return 'local';
    }
    if (await storePhoto(kept).catch(()=>false)) {
        if (rows.delete(key)) saveFailures(rows);
    } else {
        const attempts=Math.min((prior?.attempts ?? 0)+1,delays.length);
        rows.delete(key);
        rows.set(key,{attempts,next:Date.now()+delays[attempts-1]});
        saveFailures(rows);
    }
    return 'attempted';
}

export function cacheJourneyPhoto(kept:KeptPhoto):Promise<CacheResult> {
    if (!/^blobref:b_[a-f0-9]{64}$/.test(kept.photoRef)) return Promise.resolve('deferred');
    let job=downloads.get(kept.photoRef);
    if (!job) {
        job=cachePhoto(kept).catch(():'deferred'=>'deferred').finally(()=>downloads.delete(kept.photoRef));
        downloads.set(kept.photoRef,job);
    }
    return job;
}
