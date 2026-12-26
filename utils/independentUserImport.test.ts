import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { DB, openSpaceDB } from './db';
import { commitSpaceRows, readSpaceStore } from './userSpaceData';
import { listUserSpaces, saveUserSpaces, readSpaceLocal } from './userSpaces';
import { exportUserSpaces, importUserSpaces } from './userSpaceBackup';
import { matchesTripDigest, VOYAGE_INVITE_PREFIX, type TravelInvitation } from './voyage/letter';
import { plannerHash } from './voyage/reviewProtocol';
import { importLegacyAsIndependentUser } from './legacyIndependentUserImport';
import { LEGACY_MARKET_KEY, MARKET_RECORD_ID } from './vrWorld/marketStore';
import { writeV2Backup, openLegacyBackup, pendingBackupField } from './backupFormat';
import { openBackupZip } from './backupZipReader';
import { remapIndependentUser } from './independentUserImport';
import { openCollaborationSpace } from '../features/collaboration/store';
import * as activeMsgStore from './activeMsgStore';
import * as spaceData from './userSpaceData';
import * as archiveWriter from './backupArchiveWriter';

beforeEach(async () => {
    localStorage.clear();
    saveUserSpaces([{ id: 'default', name: '原用户' }]);
    const db = await openSpaceDB('default');
    await commitSpaceRows(db, Object.fromEntries(Array.from(db.objectStoreNames).map(name => [name, []])), true);
    await commitSpaceRows(db, { characters: [{ id: 'same', name: '原角色' }], messages: [{ id: 1, charId: 'same', content: '原聊天' }] });
    localStorage.setItem('os_api_config', 'original-api');
});
afterEach(() => vi.restoreAllMocks());

it.each(['单人存档', '旧镜像', '多用户旧键'] as const)('迁入%s时市场进新用户主库，角色、账本和已送达引用一起换号', async source => {
    const market = { accounts: { same: { balance: 30 } }, inventory: [{ ownerId: 'same' }],
        ledger: [{ text: 'same', participants: ['same'], deliveredTo: ['same'] }] };
    const raw = JSON.stringify(market);
    const sourceCharacters = [{ id: 'same', name: '角色' }];
    const original = await openSpaceDB('default');
    await commitSpaceRows(original, { vr_settings: [{ id: MARKET_RECORD_ID, raw: '原用户存档' }] });
    const zip = source === '多用户旧键' ? await archive() : null;
    if (zip) {
        const manifest = JSON.parse(await zip.file('user-spaces.json')!.async('string'));
        manifest.spaces[0].local[LEGACY_MARKET_KEY] = raw;
        zip.file('user-spaces.json', JSON.stringify(manifest));
    }
    const [space] = zip ? await importUserSpaces(zip, false, { asNewUsers: true }) : await importLegacyAsIndependentUser({
        characters: sourceCharacters,
        assets: [{ id: 'ls_mirror_v1', data: { data: { [LEGACY_MARKET_KEY]: source === '旧镜像' ? raw : '旧值' } } }],
        ...(source === '单人存档' ? { sarLocalState: { version: 1, fishingMarket: market } } : {}),
    } as any, null);
    const db = await openSpaceDB(space.id);
    const [{ id }] = await readSpaceStore(db, 'characters');
    expect(id).not.toBe('same');
    const [record] = await readSpaceStore(db, 'vr_settings');
    expect(record.id).toBe(MARKET_RECORD_ID);
    expect(JSON.parse(record.raw)).toEqual({ accounts: { [id]: { balance: 30 } }, inventory: [{ ownerId: id }],
        ledger: [{ text: 'same', participants: [id], deliveredTo: [id] }] });
    expect(readSpaceLocal(space.id)[LEGACY_MARKET_KEY]).toBeUndefined();
    expect(await readSpaceStore(original, 'vr_settings')).toEqual([{ id: MARKET_RECORD_ID, raw: '原用户存档' }]);
});

async function archive(mode = 'full', malformed = false) {
    const zip = new JSZip();
    const stores: Record<string, string[]> = {};
    const rows: Record<string, any[]> = {
        characters: [{ id: 'same', lifeRecordTodoEnabled:false, name: 'same', systemPrompt: 'same', avatar: 'blobref:img_same',
            chatBackground: 'blobref:img_missing', videoAvatar: { format: 'vrm', assetId: 'model_same' },
            awayMessage: { enabled: true, delayMinutes: 120 },
            memories: [{ id: 'long-term', content: 'same' }], activeMsg2Config: { enabled: true, instantChatEnabled: true, tasks: [{ id: 'cloud-task' }], lastSyncedAt: 9 } }],
        user_profile: [{ id: 'me', name: '迁入用户', perCharAvatars: { same: 'blobref:img_same' } }],
        messages: [{ id: 1, charId: 'same', senderName: 'same', type: 'text', content: 'same' }, {id:2, charId:'same', type:'contract_card',role:'assistant', metadata:{contractCard:{entryId:'appointment-task',action:'pact_witness',entryKind:'appointment',body:'same',author:'char',title:'same'}}}, {id:3,charId:'same',type:'contract_card',role:'assistant',metadata:{contractCard:{entryId:'proposal',action:'anniversary_note',entryKind:'anniversary',author:'char',title:'same',body:'留言'}}}, { id: 4, charId: 'npc_7b0e2c4a-0000-4000-8000-000000000001', groupId: 'group', role: 'assistant', type: 'text', content: 'same' }],
        groups: [{ id: 'group', memberIds: ['same'], npcs: [{ id: 'npc_7b0e2c4a-0000-4000-8000-000000000001', name: 'same', persona: 'same', createdAt: 1, avatar: 'blobref:img_same' }] }],
        bank_data: [{ id: 'main_state', shop: { staff: [{ id: 'barista', ownerCharId: 'same' }],
            patisserieStudio: { companionStaffId: 'barista', charFavorites: { same: { lastDishName: 'same' } } },
        } }],
        memory_nodes: [{ id: 'memory', charId: 'same', content: 'same memory' }],
        memory_vectors: [{ memoryId: 'memory', charId: 'same', vector: [0.5, 0.25] }],
        memory_links: [{ id: 'link', sourceId: 'memory', targetId: 'memory', strength: 0.75 }],
        tasks: [{ id: 'appointment-task', createdBy:'char', witnessMessageId:2, startDate:'2026-12-31',timeSlot:'晚上',pactKind:'appointment', witnessNote:'same', title: 'same', supervisorId: 'same', deadline: '2027-01-01', appointment: { charId: 'same', activity: 'same', time: '10:00', timeZone: 'Asia/Shanghai' } }],
        anniversaries: [{ id: 'proposal', thoughtMessageId:3, aiThought:'留言', coverImage:'blobref:img_same', charId: 'same', title: 'same', date: '2027-01-01', proposedAppointment: { charId: 'same', activity: 'same', time: '12:00', timeZone: 'UTC' } }],
        daily_schedule: [{ id: 'same_2026-11-07', charId: 'same', content: 'same' }],
        assets: [{ id: 'mp_hwm_v1_same', data: '12' }, { id: 'ls_mirror_v1', data: { data: { os_api_config: 'source-api', os_last_active_char_id: 'same', mp_hwm_v1_same: '12' } } }],
        collab_sessions: [{ id: 'session', charId: 'same' }], collab_messages: [{ id: 'reply', sessionId: 'session', text: 'same' }],
    };
    for (const [store, values] of Object.entries(rows)) {
        const path = `spaces/default/${store}.0.json`; zip.file(path, JSON.stringify(values)); stores[store] = [path];
    }
    zip.file('shared/image.bin', 'new-image'); zip.file('shared/model.bin', 'new-model');
    zip.file('user-spaces.json', JSON.stringify({ format: 'sully-user-spaces', version: 1, mode,
        spaces: [{ id: 'default', name: '来源用户', stores, local: { os_theme:JSON.stringify({timeContractPinnedCovers:{same:'proposal',all:'proposal'},launcherWidgetInstances:{'widget:calendar':{config:{scope:'same'}},'widget:anniversary':{config:{style:'classic'}}}}), os_last_active_char_id: 'same', mp_hwm_v1_same: '12', amsg2_inbox: 'old-delivery' } }],
        settings: { os_api_config: 'source-api' }, backend: { workerUrl: 'https://source.example' },
        blobs: [{ id: 'img_same', path: 'shared/image.bin', type: 'image/png', size: malformed ? 999 : 9 },
            { id: 'model_same', path: 'shared/model.bin', type: 'model/gltf-binary', size: 9 }],
    }));
    return zip;
}

it('migrates a complete user with colliding character/media IDs, preserving histories and the original user', async () => {
    await DB.putBlobAsset('img_same', new Blob(['old-image']));
    await DB.putBlobAsset('img_missing', new Blob(['unrelated-image']));
    const cloud = vi.spyOn(activeMsgStore, 'importAmsg2GlobalConfig');
    const [space] = await importUserSpaces(await archive(), true, { asNewUsers: true });
    const db = await openSpaceDB(space.id);
    const [char] = await readSpaceStore(db, 'characters');
    expect(space.id).not.toBe('default'); expect(char.id).not.toBe('same');
    expect(char).toMatchObject({ name: 'same', systemPrompt: 'same', memories: [{ content: 'same' }], activeMsg2Config: { enabled: false, instantChatEnabled: false, tasks: [] } });
    expect(char.activeMsg2Config.lastSyncedAt).toBeUndefined();
    expect(char.awayMessage).toEqual({ enabled: false, delayMinutes: 120 });
    expect((await readSpaceStore(db, 'messages'))[0]).toMatchObject({ id: 1, charId: char.id, content: 'same', senderName: 'same' });
    expect((await readSpaceStore(db, 'groups'))[0].memberIds).toEqual([char.id]);
    // 群友不是角色：编号和名字原样迁入，群友发言的消息仍指向它
    // 群友头像和其他图片同一套改法：指向迁入后的新图片编号
    expect((await readSpaceStore(db, 'groups'))[0].npcs).toEqual([{ id: 'npc_7b0e2c4a-0000-4000-8000-000000000001', name: 'same', persona: 'same', createdAt: 1, avatar: char.avatar }]);
    expect((await readSpaceStore(db, 'messages')).find(m => m.id === 4)).toMatchObject({ charId: 'npc_7b0e2c4a-0000-4000-8000-000000000001', groupId: 'group' });
    expect((await readSpaceStore(db, 'bank_data'))[0].shop).toEqual({
        staff: [{ id: 'barista', ownerCharId: char.id }],
        patisserieStudio: { companionStaffId: 'barista', charFavorites: { [char.id]: { lastDishName: 'same' } } },
    });
    expect((await readSpaceStore(db,'messages')).find(m=>m.id === 3)).toMatchObject({charId:char.id,metadata:{contractCard:{entryId:'proposal',action:'anniversary_note'}}});
    const [memory] = await readSpaceStore(db, 'memory_nodes');
    expect(memory.id).not.toBe('memory'); expect(memory.content).toBe('same memory');
    expect((await readSpaceStore(db, 'memory_vectors'))[0]).toMatchObject({ memoryId: memory.id, charId: char.id });
    expect((await readSpaceStore(db, 'memory_links'))[0]).toMatchObject({ sourceId: memory.id, targetId: memory.id });
    expect(char.lifeRecordTodoEnabled).toBe(false);
    const note = (await readSpaceStore(db,'messages')).find(m=>m.type==='contract_card');
    expect(note).toMatchObject({id:2,charId:char.id,metadata:{contractCard:{entryId:'appointment-task',body:'same'}}});
    expect((await readSpaceStore(db, 'tasks'))[0]).toMatchObject({ createdBy:'char',witnessMessageId:note.id,startDate:'2026-12-31',timeSlot:'晚上',pactKind:'appointment',witnessNote:'same',supervisorId: char.id, appointment: { charId: char.id, activity: 'same' } });
    expect((await readSpaceStore(db, 'anniversaries'))[0]).toMatchObject({thoughtMessageId:3,aiThought:'留言',coverImage:char.avatar, charId: char.id, proposedAppointment: { charId: char.id, activity: 'same' } });
    expect((await readSpaceStore(db, 'daily_schedule'))[0].id).toBe(`${char.id}_2026-11-07`);
    expect((await readSpaceStore(db, 'user_profile'))[0].perCharAvatars).toEqual({ [char.id]: char.avatar });
    expect(await (await DB.getBlobAsset(char.avatar.slice(8)))!.text()).toBe('new-image');
    expect(await (await DB.getBlobAsset(char.videoAvatar.assetId))!.text()).toBe('new-model');
    expect(char.chatBackground).not.toBe('blobref:img_missing');
    expect(await DB.getBlobAsset(char.chatBackground.slice(8))).toBeNull();
    expect(await (await DB.getBlobAsset('img_same'))!.text()).toBe('old-image');
    expect(await DB.getCharacter('same')).toMatchObject({ name: '原角色' });
    expect((await readSpaceStore(await openSpaceDB('default'), 'messages'))[0].content).toBe('原聊天');
    expect(readSpaceLocal(space.id)).toMatchObject({ os_last_active_char_id: char.id, [`mp_hwm_v1_${char.id}`]: '12' });
    expect(JSON.parse(readSpaceLocal(space.id).os_theme)).toMatchObject({timeContractPinnedCovers:{[char.id]:'proposal',all:'proposal'},launcherWidgetInstances:{'widget:calendar':{config:{scope:char.id}},'widget:anniversary':{config:{style:'classic'}}}});
    expect(readSpaceLocal(space.id).amsg2_inbox).toBeUndefined();
    const mirror = (await readSpaceStore(db, 'assets')).find(row => row.id === 'ls_mirror_v1').data.data;
    expect(mirror.os_api_config).toBeUndefined(); expect(mirror.os_last_active_char_id).toBe(char.id);
    expect(localStorage.getItem('os_api_config')).toBe('original-api'); expect(cloud).not.toHaveBeenCalled();
    expect((await readSpaceStore(await openCollaborationSpace(space.id), 'sessions'))[0].charId).toBe(char.id);
    expect((await readSpaceStore(await openCollaborationSpace(space.id), 'messages'))[0].text).toBe('same');
    expect(listUserSpaces()).toHaveLength(2);
});

it('repeating migration creates another independent history, while normal restore retains its IDs', async () => {
    const zip = await archive();
    const first = await importUserSpaces(zip, false, { asNewUsers: true });
    const second = await importUserSpaces(zip, false, { asNewUsers: true });
    const a = (await readSpaceStore(await openSpaceDB(first[0].id), 'characters'))[0];
    const b = (await readSpaceStore(await openSpaceDB(second[0].id), 'characters'))[0];
    expect(first[0].id).not.toBe(second[0].id); expect(a.id).not.toBe(b.id);
    await importUserSpaces(zip);
    expect(await DB.getCharacter('same')).toMatchObject({ name: 'same' });
});

it('restores a signed alternate route and its recorded choice as independent travel history', async () => {
    const stop = {day:1,startLocal:'09:00',durationMinutes:30,reviewLabel:'画廊',place:'画廊',route:'步行入馆',
        cost:'免费',weatherPlan:'室内',placeNotes:'常设展',scene:'天窗照亮展厅。',choices:['歇脚','参观'],sourceNumbers:[1]};
    const branch = {atStop:0,rejoinAt:1,defaultLabel:'回住处',defaultCondition:'看完后离开',
        options:[{id:'same',label:'去街角',condition:'书店营业',impact:'晚一小时回去',rejoinRoute:'步行回住处',
            stops:[{...stop,startLocal:'10:00',place:'书店',route:'出馆后沿街步行'}]}]};
    const content = {destination:'港区',outline:'看展',alternatives:'散步',weather:'阴天',sources:['https://example.org/gallery'],
        itinerary:{timeZone:'Asia/Shanghai',stops:[stop],branches:[branch]}};
    const digest = await plannerHash(JSON.stringify(content));
    const letter:TravelInvitation = {charId:'same',id:'trip',occasion:'gift',note:'',sentAt:1,journeyConsent:true,sendTravelWishes:true,journeyReviewsAmendment:true,
        approvedPlan:{version:2,digest,content},amendmentTransfer:{version:2,digest,kind:'applied'},
        amendmentOrigin:{id:'older',digest:'a'.repeat(64),stopIndex:0,parentRequestId:'b'.repeat(64)},
        journey:{jobId:'c'.repeat(64),registeredAt:2,status:'traveling',scheduleWishes:{0:{text:'想改到明天。',at:5}},experiences:[{id:'decision',stopIndex:0,scheduledAt:3,timestamp:3,
            place:'画廊',localDate:'2028-01-02',action:'visit',reply:'去书店。',branchChoice:'same'}]}};
    const key = VOYAGE_INVITE_PREFIX + letter.id;
    await DB.saveAsset(key,JSON.stringify(letter));
    const zip=await openBackupZip(await exportUserSpaces('text_only','current'));
    const [space]=await importUserSpaces(zip,false,{asNewUsers:true});
    const rows=await readSpaceStore(await openSpaceDB(space.id),'assets');
    const migrated:TravelInvitation=JSON.parse(rows.find(row=>row.id===key).data);
    expect(migrated.charId).not.toBe(letter.charId);
    expect(await matchesTripDigest(migrated.approvedPlan!)).toBe(true);
    expect(migrated.approvedPlan?.content.itinerary?.branches).toEqual([branch]);
    expect(migrated.journey).toMatchObject({status:'cancelled',detached:true,experiences:letter.journey!.experiences,scheduleWishes:letter.journey!.scheduleWishes});
    expect(migrated.amendmentOrigin).toEqual({id:'older',digest:'a'.repeat(64),stopIndex:0});
    expect(migrated.journeyConsent).toBeUndefined();
    expect(migrated.sendTravelWishes).toBeUndefined();
    expect(migrated.journeyReviewsAmendment).toBeUndefined();
    expect(migrated.amendmentTransfer).toBeUndefined();
    expect(await DB.getAsset(key)).toBe(JSON.stringify(letter));
});

it('rejects incomplete and media-only migration before changing existing data or publishing a user', async () => {
    for (const zip of [await archive('full', true), await archive('media_only')]) {
        await expect(importUserSpaces(zip, false, { asNewUsers: true })).rejects.toThrow();
        expect(listUserSpaces()).toEqual([{ id: 'default', name: '原用户' }]);
        expect(await DB.getCharacter('same')).toMatchObject({ name: '原角色' });
    }
});

it('migrates legacy image ZIPs, memory vectors, activity state and embedded appearance references', async () => {
    const zip = new JSZip();
    zip.file('assets/avatar.png', new Uint8Array([1, 2, 3]));
    zip.file('blobs/index.json', JSON.stringify([{ id: 'img_legacy', type: 'image/png', size: 3 }]));
    zip.file('blobs/img_legacy', new Uint8Array([4, 5, 6]));
    zip.file('collaboration/assets/file.txt', 'hello');
    const data: any = { version: 3, timestamp: 1, characters: [{ id: 'same', name: '角色', avatar: 'assets/avatar.png', chatBackground: 'blobref:img_legacy' }],
        messages: [{ id: 4, charId: 'same', content: 'same' }], userProfile: { name: '旧账号' },
        memoryNodes: [{ id: 'memory', charId: 'same', content: '过去的经历' }], memoryVectors: [{ memoryId: 'memory', charId: 'same', vector: [0.5, 0.25] }],
        memoryPalaceHighWaterMarks: { same: 4 }, lastActiveCharId: 'same',
        memoryPalaceProgress: { mp_digestRounds_same: '31', mp_lastDigest_same: '12345',
            os_mp_recall_receipts_same: JSON.stringify([{ ts: 123, ids: ['memory'] }]) },
        chatTranslateStyleByChar: { same: 'subtitle' },
        chatSubtitleByChar: { same: { fontSize: 23, color: '#ffeecc', outlineColor: '#222222', font: 'serif' } },
        appearancePresets: [{ id: 'theme', name: '主题', theme: { wallpaper: 'assets/avatar.png' } }],
        sarLocalState: { version: 1, club: { retained: true } }, vrMusicRoom: { queue: ['song'] },
        collaborationSessions: [{ id: 'session', charId: 'same' }],
        collaborationAssetIndex: [{ id: 'file', path: 'collaboration/assets/file.txt', size: 5, mimeType: 'text/plain', createdAt: 1 }],
        apiConfig: { apiKey: 'source-key' }, amsg2GlobalConfig: { workerUrl: 'https://source.example' },
    };
    const [space] = await importLegacyAsIndependentUser(data, zip);
    const db = await openSpaceDB(space.id), [char] = await readSpaceStore(db, 'characters');
    expect(char.id).not.toBe('same'); expect(char.avatar).toBe('data:image/png;base64,AQID');
    expect(await (await DB.getBlobAsset(char.chatBackground.slice(8)))!.arrayBuffer()).toEqual(new Uint8Array([4, 5, 6]).buffer);
    const [vector] = await readSpaceStore(db, 'memory_vectors');
    expect(vector.vector).toBeInstanceOf(Uint8Array); expect([...new Float32Array(vector.vector.buffer)]).toEqual([0.5, 0.25]);
    expect(vector.memoryId).toBe((await readSpaceStore(db, 'memory_nodes'))[0].id);
    expect(readSpaceLocal(space.id)[`mp_lastMsgId_${char.id}`]).toBe('4');
    expect(readSpaceLocal(space.id)[`mp_digestRounds_${char.id}`]).toBe('31');
    expect(readSpaceLocal(space.id)[`mp_lastDigest_${char.id}`]).toBe('12345');
    expect(JSON.parse(readSpaceLocal(space.id)[`os_mp_recall_receipts_${char.id}`])).toEqual([{ ts: 123, ids: [vector.memoryId] }]);
    expect(readSpaceLocal(space.id)[`chat_translate_style_${char.id}`]).toBe('subtitle');
    expect(JSON.parse(readSpaceLocal(space.id)[`chat_translate_subtitle_${char.id}`])).toEqual(data.chatSubtitleByChar.same);
    expect(readSpaceLocal(space.id).chat_translate_subtitle_same).toBeUndefined();
    expect(readSpaceLocal(space.id).chat_translate_style_same).toBeUndefined();
    expect((await readSpaceStore(db, 'assets')).find(row => row.id === `mp_hwm_v1_${char.id}`).data).toMatchObject({ version: 1, charId: char.id, msgId: 4 });
    expect(Object.values(readSpaceLocal(space.id))).toContain(JSON.stringify({ retained: true }));
    expect((await readSpaceStore(db, 'vr_music'))[0]).toMatchObject({ id: 'state', queue: ['song'] });
    const preset = (await readSpaceStore(db, 'assets')).find(row => row.id === 'appearance_preset_theme');
    expect(JSON.parse(preset.data).theme.wallpaper).toBe(char.avatar);
    expect(await (await readSpaceStore(await openCollaborationSpace(space.id), 'assets'))[0].blob.text()).toBe('hello');
    expect(localStorage.getItem('os_api_config')).toBe('original-api');
    expect(await DB.getCharacter('same')).toMatchObject({ name: '原角色' });
});

it.each(['legacy', 'text_only', 'full'] as const)('独立迁入 %s 保留日程、栖居原话、钱包和各轮求职关系，暂停新用户委托', async mode => {
    const db = await openSpaceDB('default');
    const charId = 'same';
    const date = '2026-12-17';
    await commitSpaceRows(db, {
        characters: [{id:charId, name:'同名角色', jobHuntEnabled:true}],
        messages: [{id:4, charId, role:'assistant', type:'text', content:'用完了纸巾'}, {id:5, charId, role:'user', type:'text', content:'面试'}],
        char_homes: [{charId, autoSupplySince:123, reviewProgress:{through:4,pending:[4]}, recordedIds:['used'], recentEvents:[{id:'used', messageId:4, occurredOn:date}]}],
        daily_schedule: [{id:charId+'_'+date, charId, date, slots:[{startTime:'09:00', activity:'面试'}]}],
        char_wallets: [{charId,accounts:[{id:'bank', type:'cash', balance:8}]}],
        wallet_transactions: [{id:'spent',charId,amount:2}],
        job_sessions: [{id:'practice',charId, positionId:'same', pendingReview:{charId}, messages:[{role:'char', content:'same'}]}],
        job_positions: [{id:'same',charId,planId:'main', title:'same', submittedResumeId:'cv'}],
        job_notes: [{id:'note',charId,sessionId:'practice',positionIds:['same']}],
        job_resumes: [{id:'cv',planId:'main',rawText:'same'}],
        job_profile: [
            {id:'plans',active:'main',entries:[{id:'main', roles:{same:{enabled:true,collect:true,revision:3}}},{id:'old',roles:{}}]},
            {id:'main',resumeId:'cv'},
            {id:'source/main/5',message:5,role:charId,position:'same',planId:'main'},
            {id:'proposal/1',role:charId,position:'same',messages:[5]},
            {id:'match/main/same/text/2-ab',message:5},
            {id:'check-in/main/same',date},
        ],
    });
    const makeCopy = async () => {
        if (mode === 'legacy') {
            const zip = new JSZip();
            await writeV2Backup(zip, await DB.exportFullData() as any);
            const reader = await openBackupZip(new Blob([await zip.generateAsync({type:'arraybuffer'})]));
            try { return await importLegacyAsIndependentUser(await openLegacyBackup(reader) as any, reader); }
            finally { await reader.close(); }
        }
        const reader = await openBackupZip(await exportUserSpaces(mode,'current'));
        try { return await importUserSpaces(reader,false,{asNewUsers:true}); }
        finally { await reader.close(); }
    };
    const [space] = await makeCopy();
    const fresh = await openSpaceDB(space.id);
    const rows = (table:string) => readSpaceStore(fresh, table);
    const [char] = await rows('characters');
    expect(char.id).not.toBe(charId);
    expect(char.jobHuntEnabled).toBe(false);
    expect((await DB.getCharacter(charId))?.jobHuntEnabled).toBe(true);
    expect((await rows('daily_schedule'))[0]).toMatchObject({id:char.id+'_'+date,charId:char.id,slots:[{activity:'面试'}]});
    const [home] = await rows('char_homes');
    expect(home).not.toHaveProperty('autoSupplySince');
    expect(home).not.toHaveProperty('reviewProgress');
    expect(home).toMatchObject({charId:char.id, recordedIds:['used'], recentEvents:[{messageId:4, occurredOn:date}]});
    expect((await rows('messages')).find(m=>m.id===home.recentEvents[0].messageId)).toMatchObject({charId:char.id,content:'用完了纸巾'});
    expect((await rows('char_wallets'))[0]).toMatchObject({charId:char.id,accounts:[{balance:8}]});
    expect((await rows('wallet_transactions'))[0]).toMatchObject({charId:char.id,amount:2});
    expect((await rows('job_sessions'))[0]).toMatchObject({charId:char.id,positionId:'same',pendingReview:{charId:char.id},messages:[{role:'char',content:'same'}]});
    expect((await rows('job_positions'))[0]).toMatchObject({id:'same',charId:char.id,title:'same',submittedResumeId:'cv'});
    expect((await rows('job_notes'))[0]).toMatchObject({charId:char.id,positionIds:['same']});
    expect((await rows('job_resumes'))[0]).toMatchObject({id:'cv',rawText:'same'});
    const data = new Map((await rows('job_profile')).map(r=>[r.id,r]));
    expect(data.get('plans').entries).toMatchObject([{id:'main',roles:{[char.id]:{enabled:false,revision:3}}},{id:'old'}]);
    expect(data.get('source/main/5')).toMatchObject({role:char.id,message:5,position:'same'});
    expect(data.get('proposal/1')).toMatchObject({role:char.id,position:'same'});
    expect(data.get('match/main/'+char.id+'/text/2-ab')?.message).toBe(5);
    expect(data.get('check-in/main/'+char.id)?.date).toBe(date);
});

it('reuses validated legacy shards without loading whole histories or repacking ordinary JSON', async () => {
    const source = new JSZip();
    await writeV2Backup(source as any, { version: 3, timestamp: 1,
        characters: [{ id: 'same', name: '分片角色 🐱' }], userProfile: { name: '旧账号' },
        messages: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, charId: 'same', content: `第 ${i} 条 👋` })),
        galleryImages: Array.from({ length: 5 }, (_, i) => ({ id: `pic${i}`, charId: 'same', url: 'blobref:img_missing' })),
        memoryNodes: [{ id: 'memory', charId: 'same', content: '过去的经历' }],
        memoryLinks: Array.from({ length: 5 }, (_, i) => ({ id: `link${i}`, sourceId: 'memory', targetId: 'memory', strength: 0.75 })),
        collaborationSessions: [{ id: 'session', charId: 'same' }],
    }, { limits: { maxLen: 1 << 30, maxItems: 2, hardMaxLen: 1 << 30 } });
    const zip = await openBackupZip(new Blob([await source.generateAsync({ type: 'arraybuffer' })]));
    const data = await openLegacyBackup(zip);
    for (const field of ['messages', 'galleryImages', 'memoryNodes', 'memoryLinks']) {
        const pending = pendingBackupField(data[field])!;
        expect(pending.pages).toBeDefined();
        vi.spyOn(pending, 'read').mockRejectedValue(new Error(`unexpected whole-table load: ${field}`));
    }
    const staging = vi.spyOn(archiveWriter, 'openBackupArchiveWriter');
    const progress: { current?: string; done?: number; ratio: number }[] = [];
    const [space] = await importLegacyAsIndependentUser(data as any, zip, { onProgress: p => progress.push(p) });
    await zip.close();
    expect(staging).not.toHaveBeenCalled();
    for (const current of ['聊天记录', '相册图片', '记忆关系']) {
        expect(progress.filter(p => p.current === current).map(p => p.done)).toEqual([0, 2, 4, 5]);
    }
    expect(progress.every((p, i) => p.ratio >= (progress[i - 1]?.ratio ?? 0) && p.ratio <= 1)).toBe(true);
    const db = await openSpaceDB(space.id), [char] = await readSpaceStore(db, 'characters');
    expect(char).toMatchObject({ name: '分片角色 🐱' }); expect(char.id).not.toBe('same');
    const messages = await readSpaceStore(db, 'messages');
    expect(messages.map(row => row.content)).toEqual([0, 1, 2, 3, 4].map(i => `第 ${i} 条 👋`));
    expect(messages.every(row => row.charId === char.id)).toBe(true);
    const [node] = await readSpaceStore(db, 'memory_nodes');
    expect(node.charId).toBe(char.id);
    const links = await readSpaceStore(db, 'memory_links');
    expect(links).toHaveLength(5);
    expect(links.every(row => row.sourceId === node.id && row.targetId === node.id)).toBe(true);
    const photos = await readSpaceStore(db, 'gallery');
    expect(photos).toHaveLength(5);
    expect(photos.every(row => row.charId === char.id && row.url !== 'blobref:img_missing')).toBe(true);
    expect((await readSpaceStore(await openCollaborationSpace(space.id), 'sessions'))[0].charId).toBe(char.id);
    expect(await DB.getCharacter('same')).toMatchObject({ name: '原角色' });
});

it('pages materialized v1 histories and photos without aliasing unrelated shard files in the ZIP', async () => {
    const zip = new JSZip();
    zip.file('stores/messages.000.json', JSON.stringify([{ id: 1, charId: 'same', content: '不属于这份 v1 存档' }]));
    zip.file('stores/galleryImages.000.json', '[]');
    const photo = 'data:image/webp;base64,' + 'A'.repeat(1024 * 1024);
    const raw = {
        characters: [{ id: 'same', name: 'v1' }],
        messages: Array.from({ length: 1025 }, (_, i) => ({ id: i + 1, charId: 'same', content: `原文 ${i}` })),
        galleryImages: [{ id: 'a', url: photo }, { id: 'b', url: photo }],
    };
    const pages = new Set<string>();
    const [space] = await importLegacyAsIndependentUser(raw as any, zip, {
        onProgress: ({ stage, current, total }) => {
            if (stage === '正在检查' && total === 2 && current) pages.add(current.split(' · ').pop()!);
        },
    });
    expect(pages).toEqual(new Set(['messages', 'gallery']));
    const db = await openSpaceDB(space.id);
    const messages = await readSpaceStore(db, 'messages');
    expect(messages).toHaveLength(1025);
    expect(messages[1024].content).toBe('原文 1024');
    expect(messages[1024].charId).not.toBe('same');
    expect(raw.messages[1024].charId).toBe('same');
    expect((await readSpaceStore(db, 'gallery')).map(row => row.url.length)).toEqual([photo.length, photo.length]);
});

it('retains only picture references in staged pages, even for repeated, nested and corrupt images', async () => {
    const source = new JSZip();
    source.file('assets/photo.jpg', new Uint8Array([1, 2, 3]));
    source.file('assets/bad.png', 'BROKEN-PAGED-ASSET');
    source.file('blobs/index.json', JSON.stringify([{ id: 'img_legacy', type: 'image/png', size: 3 }]));
    source.file('blobs/img_legacy', new Uint8Array([4, 5, 6]));
    await writeV2Backup(source as any, { version: 3, timestamp: 1,
        characters: [{ id: 'same', name: '分片角色', avatar: 'blobref:img_legacy' }],
        messages: [{ id: 1, charId: 'same', content: 'assets/photo.jpg', metadata: JSON.stringify({ photo: 'assets/photo.jpg' }) },
            { id: 2, charId: 'same', content: 'assets/bad.png' }, { id: 3, charId: 'same', content: 'assets/聊天正文' }],
        galleryImages: [{ id: 'a', url: 'assets/photo.jpg' }, { id: 'b', url: 'assets/bad.png' }],
    }, { limits: { maxLen: 1 << 30, maxItems: 2, hardMaxLen: 1 << 30 } });
    const bytes = await source.generateAsync({ type: 'uint8array' });
    bytes[Buffer.from(bytes).indexOf('BROKEN-PAGED-ASSET')] ^= 1;
    const zip = await openBackupZip(new Blob([bytes as BlobPart]));
    const data = await openLegacyBackup(zip);
    const reads: string[] = [];
    const original = zip.file.bind(zip);
    vi.spyOn(zip, 'file').mockImplementation(name => {
        const entry = original(name);
        if (entry && name === 'blobs/img_legacy') return { ...entry, async: async (type: any) => {
            reads.push('read'); return entry.async(type);
        } } as typeof entry;
        return entry;
    });
    const staged: string[] = [];
    const openWriter = archiveWriter.openBackupArchiveWriter;
    vi.spyOn(archiveWriter, 'openBackupArchiveWriter').mockImplementation(async () => {
        const writer = await openWriter();
        const add = writer.add.bind(writer);
        writer.add = async (path, payload, options) => {
            staged.push(String(payload)); return add(path, payload, options);
        };
        return writer;
    });
    const damaged: string[] = [];
    const [space] = await importLegacyAsIndependentUser(data as any, zip, {
        onDamagedAsset: id => damaged.push(id), onBeforeWrite: () => reads.push('write'),
    });
    await zip.close();
    expect(reads).toEqual(['read', 'write', 'read']);
    expect(damaged).toEqual(['assets/bad.png']);
    expect(staged.join('')).toContain('__spaceDataURL');
    expect(staged.join('')).not.toContain('AQID');
    const db = await openSpaceDB(space.id);
    const messages = await readSpaceStore(db, 'messages'), photos = await readSpaceStore(db, 'gallery');
    const url = 'data:image/jpeg;base64,AQID';
    expect(messages.map(row => row.content)).toEqual([url, 'assets/bad.png', 'assets/聊天正文']);
    expect(JSON.parse(messages[0].metadata)).toEqual({ photo: url });
    expect(photos.map(row => row.url)).toEqual([url, 'assets/bad.png']);
    expect((await readSpaceStore(await openSpaceDB('default'), 'messages'))[0].content).toBe('原聊天');
});

it('migrates custom apps from a legacy ZIP: the icon comes back as a picture, code and data arrive verbatim', async () => {
    const zip = new JSZip();
    zip.file('assets/icon.png', new Uint8Array([1, 2, 3]));
    const app = { id: 'demo.notes', source: 'file', installedAt: 1, updatedAt: 2, disabled: false, icon: 'assets/icon.png', code: '{"__spaceDate":"not-a-date"}',
        manifest: { id: 'demo.notes', name: '便签', version: '1.0.0', author: '小明', description: '', api: 1, permissions: [], requiredPermissions: [], modelPurposes: [] } };
    // 数据里引用了包里的图片路径和备份标记，也不能被当成素材还原。
    const value = JSON.stringify({ path: 'assets/icon.png', when: { __spaceDate: 'not-a-date' } });
    const record = { appId: 'demo.notes', key: 'assets/icon.png', value, size: 1, updatedAt: 3 };
    const [space] = await importLegacyAsIndependentUser({ characters: [], customApps: [app], customAppData: [record] } as any, zip);
    const db = await openSpaceDB(space.id);
    expect(await readSpaceStore(db, 'custom_apps')).toEqual([{ ...app, icon: 'data:image/png;base64,AQID' }]);
    expect(await readSpaceStore(db, 'custom_app_data')).toEqual([record]);
});

it('migrates a legacy ZIP whose pictures are corrupt: they are reported and skipped, the history still arrives', async () => {
    const source = new JSZip();
    source.file('assets/avatar.png', 'BROKEN-ASSET-IMAGE-0123456789');
    source.file('blobs/index.json', JSON.stringify([{ id: 'img_legacy', type: 'image/png', size: 28 }, { id: 'img_ok', type: 'image/png', size: 3 }]));
    source.file('blobs/img_legacy', 'BROKEN-BLOB-IMAGE-0123456789');
    source.file('blobs/img_ok', new Uint8Array([4, 5, 6]));
    source.file('data.json', JSON.stringify({ version: 3, timestamp: 1,
        characters: [{ id: 'same', name: '角色', avatar: 'assets/avatar.png', chatBackground: 'blobref:img_legacy', dateBackground: 'blobref:img_ok' }],
        messages: [{ id: 4, charId: 'same', content: '正文还在' }], userProfile: { name: '旧账号' } }));
    const bytes = await source.generateAsync({ type: 'uint8array' });
    for (const needle of ['BROKEN-ASSET-IMAGE', 'BROKEN-BLOB-IMAGE']) bytes[Buffer.from(bytes).indexOf(needle)] ^= 0x01;
    const zip = await openBackupZip(new Blob([bytes as BlobPart]));
    const data = await openLegacyBackup(zip);

    const thrown = new DOMException('file is gone', 'NotReadableError');
    const flaky = { file: (name: string) => (name === 'blobs/img_ok' ? { async: () => Promise.reject(thrown) } : zip.file(name)) };
    await expect(importLegacyAsIndependentUser(structuredClone(data) as any, flaky)).rejects.toBe(thrown);
    expect(listUserSpaces()).toHaveLength(1);

    const damaged: string[] = [];
    const [space] = await importLegacyAsIndependentUser(data as any, zip, { onDamagedAsset: id => { damaged.push(id); } });
    await zip.close();
    expect(damaged.sort()).toEqual(['assets/avatar.png', 'img_legacy']);
    const db = await openSpaceDB(space.id), [char] = await readSpaceStore(db, 'characters');
    expect(char.avatar).toBe('assets/avatar.png');
    expect(await DB.getBlobAsset(char.chatBackground.slice(8))).toBeNull();
    expect(await (await DB.getBlobAsset(char.dateBackground.slice(8)))!.arrayBuffer()).toEqual(new Uint8Array([4, 5, 6]).buffer);
    expect((await readSpaceStore(db, 'messages'))[0].content).toBe('正文还在');
});

it('aborts a legacy migration when the backup file itself stops being readable, instead of reporting every picture as damaged', async () => {
    const source = new JSZip();
    source.file('assets/avatar.png', new Uint8Array([1, 2, 3]));
    source.file('data.json', JSON.stringify({ version: 3, timestamp: 1,
        characters: [{ id: 'same', name: '角色', avatar: 'assets/avatar.png' }], messages: [{ id: 4, charId: 'same', content: '正文' }] }));
    // 文件被系统收回后不报错、只给出全零数据：读到图片的那一刻起每次读都是零。
    class VanishingBlob extends Blob {
        gone = false;
        slice(start?: number, end?: number, contentType?: string): Blob {
            const part = super.slice(start, end, contentType);
            return this.gone ? new Blob([new Uint8Array(part.size)]) : part;
        }
    }
    const blob = new VanishingBlob([await source.generateAsync({ type: 'arraybuffer' })]);
    const reader = await openBackupZip(blob);
    const data = await openLegacyBackup(reader);
    const zip = { verify: () => reader.verify(), file: (name: string) => {
        const entry = reader.file(name);
        return entry && name === 'assets/avatar.png' ? { ...entry, async: (type: any) => { blob.gone = true; return entry.async(type); } } : entry;
    } };
    const onDamagedAsset = vi.fn();
    const error = await importLegacyAsIndependentUser(data as any, zip, { onDamagedAsset }).catch(e => e);
    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe('NotReadableError');
    expect(error.message).toContain('备份文件已经读不出来了');
    expect(onDamagedAsset).not.toHaveBeenCalled();
    expect(listUserSpaces()).toHaveLength(1);
});

it('migrates standalone legacy JSON and rejects a media patch without creating a user', async () => {
    await expect(importLegacyAsIndependentUser({ characters: [], collaborationBackupMode: 'media_only' } as any, null)).rejects.toThrow('整合或文字备份');
    expect(listUserSpaces()).toHaveLength(1);
    const [space] = await importLegacyAsIndependentUser({ characters: [{ id: 'same', name: 'JSON 角色' }], messages: [{ id: 1, charId: 'same', content: '正文' }] } as any, null);
    expect((await readSpaceStore(await openSpaceDB(space.id), 'messages'))[0].content).toBe('正文');
});

it('does not rewrite prose, CSS text or record names that happen to equal an identity', () => {
    const jsonProse = '{ "charId": "same" }';
    const input = { characters: [{ id: 'same', name: 'same', description: 'same', systemPrompt: jsonProse, customCss: '.same { color: red }' }], messages: [{ id: 1, charId: 'same', type: 'text', content: jsonProse }] };
    const result = remapIndependentUser(input, {}, {}, new Map());
    expect(result.tables.characters[0]).toMatchObject({ name: 'same', description: 'same', systemPrompt: jsonProse, customCss: '.same { color: red }' });
    expect(result.tables.characters[0].activeMsg2Config).toMatchObject({ enabled: false, instantChatEnabled: false });
    expect(result.tables.messages[0].content).toBe(jsonProse); expect(input.characters[0].id).toBe('same');
});

it('keeps composite world-home threads and structured cards connected after participant IDs change', () => {
    const result = remapIndependentUser({ characters: [{ id: 'alpha' }, { id: 'beta' }], worlds: [{ id: 'world', threads: [{ id: 'dm_alpha_beta', memberIds: ['alpha', 'beta'] }],
        messages: [{ threadId: 'dm_alpha_beta', fromId: 'alpha', content: '原话' }] }],
        messages: [{ id: 1, type: 'image', content: 'blobref:img_card' }, { id: 2, type: 'social_card', content: JSON.stringify({ authorId: 'alpha', content: 'alpha' }) }],
    }, {}, {}, new Map());
    const [a, b] = result.tables.characters;
    const threadId = `dm_${[a.id, b.id].sort().join('_')}`;
    expect(result.tables.worlds[0].threads[0].id).toBe(threadId);
    expect(result.tables.worlds[0].messages[0]).toMatchObject({ threadId, fromId: a.id, content: '原话' });
    expect(result.tables.messages[0].content).not.toBe('blobref:img_card');
    expect(JSON.parse(result.tables.messages[1].content)).toEqual({ authorId: a.id, content: 'alpha' });
});

it('removes only the newly allocated user if writing fails after collaboration data was staged', async () => {
    const databases = new Set((await indexedDB.databases()).map(db => db.name));
    const original = spaceData.commitSpaceRows;
    vi.spyOn(spaceData, 'commitSpaceRows').mockImplementation(async (db, tables, replace) => {
        if (db.name.startsWith('AetherOS_Data__u_')) throw new DOMException('满了', 'QuotaExceededError');
        return original(db, tables, replace);
    });
    await expect(importUserSpaces(await archive(), false, { asNewUsers: true })).rejects.toThrow('满了');
    expect(listUserSpaces()).toEqual([{ id: 'default', name: '原用户' }]);
    expect((await indexedDB.databases()).filter(db => !databases.has(db.name))).toEqual([]);
    expect(await DB.getCharacter('same')).toMatchObject({ name: '原角色' });
});

it('migration starts the pre-write hook only after every check, and reports a clean rollback after a write failure', async () => {
    const onBeforeWrite = vi.fn();
    const onRolledBack = vi.fn();
    await expect(importLegacyAsIndependentUser({ characters: [], collaborationBackupMode: 'media_only' } as any, null, { onBeforeWrite, onRolledBack })).rejects.toThrow('整合或文字备份');
    // The size mismatch is caught in preflight: the hook never runs, and the users allocated for it are removed again.
    await expect(importUserSpaces(await archive('full', true), false, { asNewUsers: true, onBeforeWrite, onRolledBack })).rejects.toThrow('不完整');
    expect(onBeforeWrite).not.toHaveBeenCalled();
    onRolledBack.mockClear();

    const databases = new Set((await indexedDB.databases()).map(db => db.name));
    const original = spaceData.commitSpaceRows;
    vi.spyOn(spaceData, 'commitSpaceRows').mockImplementation(async (db, tables, replace) => {
        if (db.name.startsWith('AetherOS_Data__u_')) throw new DOMException('满了', 'QuotaExceededError');
        return original(db, tables, replace);
    });
    await expect(importUserSpaces(await archive(), false, { asNewUsers: true, onBeforeWrite, onRolledBack })).rejects.toThrow('满了');
    await expect(importLegacyAsIndependentUser({ characters: [{ id: 'same', name: 'JSON 角色' }] } as any, null, { onBeforeWrite, onRolledBack })).rejects.toThrow('满了');
    expect(onBeforeWrite).toHaveBeenCalledTimes(2);
    expect(onRolledBack).toHaveBeenCalledTimes(2);
    expect(listUserSpaces()).toEqual([{ id: 'default', name: '原用户' }]);
    expect((await indexedDB.databases()).filter(db => !databases.has(db.name))).toEqual([]);
});

it('does not report a rollback when removing the failed new user did not finish', async () => {
    vi.spyOn(spaceData, 'commitSpaceRows').mockRejectedValue(new DOMException('满了', 'QuotaExceededError'));
    vi.spyOn(DB, 'deleteDB').mockRejectedValue(new Error('blocked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onRolledBack = vi.fn();
    await expect(importLegacyAsIndependentUser({ characters: [{ id: 'same', name: 'JSON 角色' }] } as any, null, { onRolledBack })).rejects.toThrow('满了');
    expect(onRolledBack).not.toHaveBeenCalled();
});
