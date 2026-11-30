import type { CharHomeProfile } from '../../types';
import { openDB } from '../db';
import { applyHomeLifeEvent } from '../homeOps';
import { INVITATIONS_CHANGED, VOYAGE_INVITE_PREFIX, type TravelInvitation } from './letter';

/** Moves the item and its journal claim in one transaction. A new home receives all pending
 * luggage; historical entries with no delivery marker can be claimed explicitly by the owner. */
export async function receiveVoyageSouvenirs(charId:string, options:{newHome:CharHomeProfile} | {letterId:string;experienceId:string}) {
    const db = await openDB();
    if ('newHome' in options && options.newHome.charId !== charId) throw new Error('这份栖居档案的旅行者不符。');
    const changed = await new Promise<boolean>((resolve,reject) => {
        const tx = db.transaction(['assets','char_homes'],'readwrite');
        const homes = tx.objectStore('char_homes'), assets = tx.objectStore('assets');
        const read = homes.get(charId);
        let touched = false, error:unknown;
        tx.oncomplete = () => resolve(touched);
        tx.onerror = tx.onabort = () => reject(error ?? tx.error);
        read.onsuccess = () => {
            const initial:CharHomeProfile | undefined = read.result ?? ('newHome' in options ? options.newHome : undefined);
            if (!initial) { error = new Error('纪念品已收在手帐里，建立栖居档案后就能带回家。'); tx.abort(); return; }
            let home = initial;
            const range = 'letterId' in options ? IDBKeyRange.only(VOYAGE_INVITE_PREFIX + options.letterId)
                : IDBKeyRange.bound(VOYAGE_INVITE_PREFIX,VOYAGE_INVITE_PREFIX+'\uffff');
            const rows = assets.openCursor(range);
            rows.onsuccess = () => {
                const row = rows.result;
                if (!row) { if (touched || !read.result) homes.put(home); return; }
                let letter:TravelInvitation;
                try { letter = JSON.parse(row.value.data); }
                catch (cause) {
                    if ('newHome' in options) { row.continue(); return; }
                    error = cause; tx.abort(); return;
                }
                try {
                    if (letter?.charId === charId) {
                        let updated = false;
                        for (const entry of letter.journey?.experiences ?? []) {
                            const p = entry.purchase;
                            if (!p?.souvenir || p.storage === 'home' || ('experienceId' in options ? entry.id !== options.experienceId : p.storage !== 'luggage')) continue;
                            // Old versions used random inventory IDs. Respect existing stock or an earlier
                            // receipt before adding an unmarked historical purchase on explicit request.
                            const legacyItem = !p.storage && home.rooms.some(room => room.name === '旅行纪念品' && room.items.some(item => item.name === p.name));
                            if (!legacyItem) home = applyHomeLifeEvent(home,{type:'buy',name:p.name,roomName:'旅行纪念品',kind:'durable'},
                                {source:'voyage',eventId:'voyage/'+entry.id,now:entry.timestamp}).profile;
                            p.storage = 'home';
                            touched = updated = true;
                        }
                        if (updated) row.update({...row.value,data:JSON.stringify(letter)});
                    }
                    row.continue();
                } catch (cause) { error = cause; tx.abort(); }
            };
        };
    });
    if (changed && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INVITATIONS_CHANGED,{detail:{charId}}));
}
