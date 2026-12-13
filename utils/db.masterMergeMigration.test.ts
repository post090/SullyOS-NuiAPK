import {afterEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';

afterEach(()=>vi.unstubAllGlobals());

async function seedLegacy(factory:IDBFactory,version:number,upstream=false){
 await new Promise<void>((resolve,reject)=>{
  const req=factory.open('AetherOS_Data',version);
  req.onupgradeneeded=()=>{
   if(version===79){
                if(upstream) req.result.createObjectStore('custom_app_data',{keyPath:['appId','key']}).put({appId:'app',key:'k',value:'保留扩展数据'});
                else req.result.createObjectStore('char_wallets',{keyPath:'charId'}).put({charId:'c',balance:75});
            }
            const messages=req.result.createObjectStore('messages',{keyPath:'id',autoIncrement:true});
   messages.createIndex('charId','charId');
   messages.createIndex('timestamp','timestamp');
   if(version===72)messages.createIndex('charId_deliveryId',['charId','metadata.deliveryId']);
   else {
    messages.createIndex('charId_source',['charId','metadata.source']);
    messages.createIndex('charId_homeTurn',['charId','metadata.homeTurnId']);
   }
   messages.put({id:1,charId:'c',role:'user',type:'text',content:'保留原来的聊天',timestamp:10});
   messages.put({id:2,charId:'c',role:'user',type:'text',content:'保留原来的家园',timestamp:5,metadata:{source:'home',homeTurnId:'turn'}});
   req.result.createObjectStore('characters',{keyPath:'id'}).put({id:'c',name:'旧角色'});
   req.result.createObjectStore('assets',{keyPath:'id'}).put({id:'old-wallpaper',data:'原图片'});
  };
  req.onsuccess=()=>{req.result.close();resolve();};req.onerror=()=>reject(req.error);
 });
}

it.each([...([72,73,74,75,77,78,79].map(version=>({version,upstream:false}))),{version:79,upstream:true}])('upgrades v$version upstream=$upstream without losing records and installs both branches of message indexes',async ({version,upstream})=>{
 vi.resetModules();
 const factory=new IDBFactory();vi.stubGlobal('indexedDB',factory);
 await seedLegacy(factory,version,upstream);
 const {openDB,DB}=await import('./db');const db=await openDB();
 try {
  expect(db.version).toBe(80);
        if(version===79){
            const name=upstream?'custom_app_data':'char_wallets';
            const record=await new Promise((resolve,reject)=>{
                const request=db.transaction(name).objectStore(name).get(upstream?['app','k']:'c');
                request.onsuccess=()=>resolve(request.result);
                request.onerror=()=>reject(request.error);
            });
            expect(record).toMatchObject(upstream?{value:'保留扩展数据'}:{balance:75});
        }
  expect(Array.from(db.objectStoreNames)).toEqual(expect.arrayContaining(['workout_routines','tasks_v2','char_wallets','wallet_transactions','custom_apps','custom_app_data']));
  const names=Array.from(db.transaction('messages').objectStore('messages').indexNames);
  expect(names).toEqual(expect.arrayContaining(['charId_source','charId_homeTurn','charId_deliveryId']));
  expect((await DB.getMessagesByCharId('c',true)).map(m=>m.content)).toEqual(['保留原来的聊天','保留原来的家园']);
  const message={charId:'c',role:'assistant',type:'text',content:'只收一次',timestamp:20} as const;
  const first=await DB.saveMessageOnce('delivery',message);
  expect(await DB.saveMessageOnce('delivery',message)).toBe(first);
  expect(await DB.getMessagesByCharId('c',true)).toHaveLength(3);
  expect((await DB.getAllCharacters())[0].name).toBe('旧角色');
  expect(await DB.getAsset('old-wallpaper')).toBe('原图片');
 } finally {(await import('./databaseOpenDiagnostics')).flushDatabaseOpenDiagnostics();db.close();}
});

it('keeps existing rewarded tasks and new contracts in their respective views',async()=>{
 vi.resetModules();
 vi.stubGlobal('indexedDB',new IDBFactory());
 const {openDB,DB}=await import('./db'); const db=await openDB();
 try {
  const oldTask={id:'legacy',title:'每日读书',supervisorId:'c',tone:'gentle',isCompleted:false,createdAt:1} as const;
  const legacy={id:oldTask.id,title:oldTask.title,supervisorId:'c',type:'recurring',frequency:'daily',rewardCoins:5,
   penaltyCoins:2,reminderEnabled:true,reminderTime:'20:00',archived:false,createdAt:1,
   history:[{date:'2026-01-02',status:'done',settledAt:2}]} as const;
  await DB.saveTask(oldTask);
  await DB.saveTaskV2({...legacy,history:[...legacy.history]});
  await DB.saveTask({...oldTask,id:'contract',title:'一起看展',pactKind:'goal'});
  expect((await DB.getAllTasks(true)).map(task=>task.id)).toEqual(['contract']);
  expect(await DB.getAllTaskV2()).toEqual([legacy]);
  expect((await DB.getAllTasks()).map(task=>task.id)).toEqual(['contract','legacy']);
 } finally {(await import('./databaseOpenDiagnostics')).flushDatabaseOpenDiagnostics();db.close();}
});

it('rolls back an interrupted v72 home-index upgrade, preserves the archive and retries once',async()=>{
 vi.resetModules();
 localStorage.removeItem('sully_db_open_diagnostics_v1');
 const diagnosticKeys=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)!)
  .filter(key=>key.startsWith('sully_db_open_diagnostics_v2_')||key.startsWith('sully_db_open_checkpoint_v2_'));
 for(const key of diagnosticKeys)localStorage.removeItem(key);
 const factory=new IDBFactory();vi.stubGlobal('indexedDB',factory);
 await seedLegacy(factory,72);
 const originalOpen=factory.open.bind(factory);
 const open=vi.spyOn(factory,'open').mockImplementationOnce((...args:Parameters<IDBFactory['open']>)=>{
  const request=originalOpen(...args);
  request.addEventListener('upgradeneeded',()=>queueMicrotask(()=>request.transaction!.abort()));
  return request;
 });
 const {openDB,DB}=await import('./db');
 try {await expect(openDB()).rejects.toMatchObject({name:'AbortError'});}
 finally {open.mockRestore();}
 const old=await new Promise<IDBDatabase>((resolve,reject)=>{
  const request=factory.open('AetherOS_Data');
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
 try {
  expect(old.version).toBe(72);
  const messages=old.transaction('messages').objectStore('messages');
  expect(Array.from(messages.indexNames)).not.toContain('charId_source');
  expect(Array.from(messages.indexNames)).not.toContain('charId_homeTurn');
  const request=messages.getAll();
  const rows=await new Promise<any[]>((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  expect(rows.map(row=>[row.id,row.content])).toEqual([[1,'保留原来的聊天'],[2,'保留原来的家园']]);
 } finally {old.close();}
 const {databaseOpenDiagnostic}=await import('./databaseOpenDiagnostics');
 expect(databaseOpenDiagnostic()).toContain('upgrade-aborted');
 expect(databaseOpenDiagnostic()).not.toContain('upgrade-committed');
 const retried=await openDB();
 try {
  expect(retried.version).toBe(80);
  expect((await DB.getAllCharacters())[0].name).toBe('旧角色');
  expect(await DB.getAsset('old-wallpaper')).toBe('原图片');
  expect((await DB.getMessagesByCharId('c',true)).map(row=>row.id)).toEqual([1,2]);
  expect(databaseOpenDiagnostic()).toContain('upgrade-committed');
 } finally {retried.close();}
});

it('rejects invalid diary dates and stale period corrections without changing other facts', async () => {
 vi.resetModules();
 vi.stubGlobal('indexedDB', new IDBFactory());
 const { DB, openDB } = await import('./db');
 const date = '2025-03-03';
 const row = {id:'start', module:'period', kind:'start', date, timestamp:1, payload:{}, recordedBy:'user',reviewStatus:'confirmed'} as const;
 try {
  await expect(DB.saveLifeRecords([row,{...row,id:'future',date:'2999-01-01'}])).rejects.toThrow();
  await expect(DB.saveLifeRecord({...row,date:'2025-02-31'})).rejects.toThrow();
  expect(await DB.getAllLifeRecords()).toEqual([]);
  await DB.saveLifeRecords([row,{...row,id:'ignored',reviewStatus:'rejected'},{...row,id:'water',module:'water'}]);
  const changes = await Promise.allSettled(['a','b'].map(id=>DB.correctPeriodDay(date,['start'],{...row,id,kind:'end'})));
  expect(changes.filter(c=>c.status==='fulfilled')).toHaveLength(1);
  expect((await DB.getAllLifeRecords()).map(r=>r.id).sort()).toEqual(['a','ignored','water']);
 } finally { (await openDB()).close(); }
});

it('预留旅费阻止覆盖，重新生成只清空对应钱包的流水',async()=>{
 vi.resetModules();
 vi.stubGlobal('indexedDB',new IDBFactory());
 const {openDB,DB}=await import('./db');
 const db=await openDB();
 const profile={charId:'a',currency:'CNY',accounts:[]} as unknown as import('../types').CharWalletProfile;
 try {
  const seed=db.transaction(['char_wallets','wallet_transactions'],'readwrite');
  seed.objectStore('char_wallets').put({...profile,accounts:[{id:'voyage-reserve/1'}]});
  for(const id of ['a','b']) seed.objectStore('wallet_transactions').put({id,charId:id,timestamp:1});
  await expect(DB.replaceGeneratedWallet(profile,true)).rejects.toThrow(/预留/);
  expect(await DB.getWalletTransactions('a')).toHaveLength(1);
  await DB.saveWalletProfile(profile);
  await DB.replaceGeneratedWallet({...profile,currency:'USD'},true);
  expect((await DB.getWalletProfile('a'))?.currency).toBe('CNY');
  expect(await DB.getWalletTransactions('a')).toHaveLength(0);
  expect(await DB.getWalletTransactions('b')).toHaveLength(1);
 } finally {db.close();}
});
