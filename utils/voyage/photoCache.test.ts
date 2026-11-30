import { afterEach, expect, it, vi } from 'vitest';

const mocks=vi.hoisted(()=>({getBlobAsset:vi.fn(),putBlobAsset:vi.fn()}));
vi.mock('../db',()=>({DB:mocks}));

const kept={photoRef:'blobref:b_'+'1'.repeat(64),photo:{imageUrl:'https://media.example.org/photo.jpg',
    sourceUrl:'https://example.org/photo',credit:'摄影者',caption:'街角的傍晚',license:'CC BY',licenseUrl:'https://example.org/license'}};

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.resetModules();vi.resetAllMocks();localStorage.clear();});

it('同一张缺图只请求一次，重启保留退避，成功后只读本地照片',async()=>{
    vi.useFakeTimers({toFake:['Date']});
    let present=false;
    mocks.getBlobAsset.mockImplementation(async()=>present?new Blob(['local']):null);
    mocks.putBlobAsset.mockImplementation(async()=>{present=true;});
    const fetchPhoto=vi.fn(async()=>new Response(null,{status:503}));
    vi.stubGlobal('fetch',fetchPhoto);
    let {cacheJourneyPhoto}=await import('./photoCache');
    await Promise.all([cacheJourneyPhoto(kept),cacheJourneyPhoto(kept)]);
    expect(fetchPhoto).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('voyage_photo_cache_retry_v1')).not.toContain(kept.photo.imageUrl);
    vi.resetModules();
    ({cacheJourneyPhoto}=await import('./photoCache'));
    vi.setSystemTime(Date.now()+14*60_000);
    expect(await cacheJourneyPhoto(kept)).toBe('deferred');
    expect(fetchPhoto).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now()+60_000);
    await cacheJourneyPhoto(kept);
    vi.setSystemTime(Date.now()+59*60_000);
    expect(await cacheJourneyPhoto(kept)).toBe('deferred');
    expect(fetchPhoto).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now()+60_000);
    fetchPhoto.mockImplementationOnce(async()=>new Response('actual image',{headers:{'content-type':'image/jpeg'}}));
    expect(await cacheJourneyPhoto(kept)).toBe('attempted');
    expect(await cacheJourneyPhoto(kept)).toBe('local');
    expect(mocks.putBlobAsset).toHaveBeenCalledOnce();
    expect(fetchPhoto).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('voyage_photo_cache_retry_v1')).toBeNull();
});

it('离线时不消耗下载次数；回网后可以立即补图',async()=>{
    const fetchPhoto=vi.fn(async()=>new Response(null,{status:404}));
    vi.stubGlobal('fetch',fetchPhoto);
    vi.stubGlobal('navigator',{onLine:false});
    const {cacheJourneyPhoto}=await import('./photoCache');
    expect(await cacheJourneyPhoto(kept)).toBe('deferred');
    expect(fetchPhoto).not.toHaveBeenCalled();
    vi.stubGlobal('navigator',{onLine:true});
    await cacheJourneyPhoto(kept);
    expect(fetchPhoto).toHaveBeenCalledOnce();
});
