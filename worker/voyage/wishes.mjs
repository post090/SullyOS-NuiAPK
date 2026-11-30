import {createRequest, digest, getRequest, InputError, reviewCharacter} from './plans.mjs';
import {voyageRouteIndexes, voyageRouteStop, voyageStationByIndex} from '../../utils/voyage/route.ts';
import {voyageStopAt} from '../../utils/voyage/execution.ts';

const utf8 = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const bytes = raw => Uint8Array.from(atob(raw.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
const signingKey = env => crypto.subtle.importKey('raw',Uint8Array.from(atob(env.EVENT_ENCRYPTION_KEY),c=>c.charCodeAt(0)),
    {name:'HMAC',hash:'SHA-256'},false,['sign','verify']);

// A v2 grant can follow only the specific amendments created by this journey.
// V1 grants remain submit-only. Neither grant authorizes owner review or reads account requests.
export async function issueWishPass(env, owner, id, planDigest) {
    const row = await getRequest(env.DB,owner,id);
    const plan = row.approvedDraft;
    if (row.state !== 'approved' || !plan?.travelDates || plan.digest !== planDigest) throw new InputError('这份行程还没有定稿',409);
    const expires = Date.parse(plan.travelDates.endDate+'T00:00:00Z') + 2*86400000;
    if (!Number.isFinite(expires) || expires <= Date.now()) throw new InputError('旅程已结束',409);
    const body = b64(utf8.encode(JSON.stringify([owner,id,planDigest,expires,2])));
    return body+'.'+b64(new Uint8Array(await crypto.subtle.sign('HMAC',await signingKey(env),utf8.encode('voyage-wish/v2/'+body))));
}

async function wishScope(env, pass, input, reading) {
    if (!/^[A-Za-z0-9_-]{20,920}\.[A-Za-z0-9_-]{43}$/.test(pass)) throw new InputError('旅程授权已失效',403);
    const [body,signature] = pass.split('.');
    let payload;
    try { payload = JSON.parse(new TextDecoder().decode(bytes(body))); }
    catch { throw new InputError('旅程授权已失效',403); }
    if (!Array.isArray(payload)) throw new InputError('旅程授权已失效',403);
    const [owner,id,planDigest,expires,version=1] = payload;
    if (![1,2].includes(version) || (reading && version !== 2)) throw new InputError('请在设备上更新这段旅程的策划授权',403);
    const valid = await crypto.subtle.verify('HMAC',await signingKey(env),bytes(signature),utf8.encode('voyage-wish/v'+version+'/'+body));
    if (!valid) throw new InputError('旅程授权已失效',403);
    // A wish must arrive during the journey. A later reply can reschedule it well past the original return.
    if (expires + (reading ? 90 * 86400000 : 0) <= Date.now() || input?.planDigest !== planDigest)
        throw new InputError('旅程授权已失效',403);
    const row = await getRequest(env.DB,owner,id), plan = row.approvedDraft;
    if (row.state !== 'approved' || plan?.digest !== planDigest) throw new InputError('行程版本已经改变',409);
    const {stopIndex} = input;
    const stop = Number.isInteger(stopIndex) && stopIndex >= 0 && voyageStationByIndex(plan.content.itinerary,stopIndex);
    const predeparture = stopIndex===-1 && version===2;
    if (!stop && !predeparture) throw new InputError('请核对本站的旅行心愿');
    const requestId = await digest(JSON.stringify([id,'wish',stopIndex,planDigest]));
    if (predeparture && !reading && voyageStopAt({...plan.content.itinerary,...plan.travelDates},0)<=Date.now() &&
        !await env.DB.prepare('SELECT id FROM voyage_amendments WHERE owner=? AND id=?').bind(owner,requestId).first())
        throw new InputError('旅程已出发，请从实际到访的站点提出新的愿望',409);
    return {owner,id,planDigest,stopIndex,stop,requestId,plan};
}

function readProgress(itinerary, progress) {
    if (progress === undefined) return [];
    if (!Array.isArray(progress) || progress.length > 48) throw new InputError('旅行进度格式不正确');
    return progress.map(event => {
        if (!event || !Number.isInteger(event.stopIndex) || event.stopIndex < 0 || !voyageStationByIndex(itinerary,event.stopIndex)
            || !['visit','stay','skip','rest'].includes(event.action)) throw new InputError('旅行进度与原计划不符');
        if (event.branchChoice !== undefined && event.branchChoice !== 'default' &&
            !itinerary.branches?.find(branch=>branch.atStop===event.stopIndex)?.options.some(option=>option.id===event.branchChoice))
            throw new InputError('旅行者选择的支线与原计划不符');
        return {stopIndex:event.stopIndex,action:event.action,branchChoice:event.branchChoice};
    });
}
async function saveProgress(db,owner,id,receipts) {
    if (!receipts.length) return;
    await db.prepare(`INSERT INTO voyage_amendment_progress(owner,id,stop_index,action,branch_choice)
        SELECT ?,?,value->>'$.stopIndex',value->>'$.action',value->>'$.branchChoice' FROM json_each(?) WHERE true
        ON CONFLICT(owner,id,stop_index) DO NOTHING`).bind(owner,id,JSON.stringify(receipts)).run();
}

export async function getRevisionContext(db, owner, row) {
    if (!row.amendmentOrigin) return;
    const {parentId,parentDigest,stopIndex} = row.amendmentOrigin;
    const parent = await getRequest(db,owner,parentId);
    const plan = parent.approvedDraft;
    if (plan?.digest !== parentDigest) throw new InputError('原行程版本已改变',409);
    const itinerary = plan.content.itinerary;
    const {results} = await db.prepare(`SELECT stop_index AS stopIndex,action,branch_choice AS branchChoice
        FROM voyage_amendment_progress WHERE owner=? AND id=? ORDER BY stop_index`).bind(owner,row.id).all();
    const selections = new Map(results.filter(record=>record.branchChoice).map(record=>[record.stopIndex,record.branchChoice]));
    const recorded = new Set(results.map(record=>record.stopIndex));
    // Older devices send only the originating station. Its stable alternate index still identifies the chosen route.
    let offset = itinerary.stops.length;
    for (const branch of itinerary.branches ?? []) for (const option of branch.options) {
        if (stopIndex >= offset && stopIndex < offset+option.stops.length) selections.set(branch.atStop,option.id);
        offset += option.stops.length;
    }
    const route = voyageRouteIndexes(itinerary,selections);
    const place = index => voyageStationByIndex(itinerary,index).place;
    return {destination:plan.content.destination,travelDates:plan.travelDates,...(stopIndex===-1 ? {phase:'before_departure'} : {wishFrom:place(stopIndex)}),
        reportedActions:results.map(record=>({...record,place:place(record.stopIndex)})),
        remainingOriginalSchedule:route.slice(route.indexOf(stopIndex)+1).filter(index=>!recorded.has(index)).map(index=>{
            const {day,startLocal,durationMinutes,place,route,sourceNumbers} = voyageRouteStop(itinerary,index,selections);
            return {stopIndex:index,day,startLocal,durationMinutes,place,route,sourceNumbers};
        }),
        sources:plan.content.sources,weather:plan.content.weather,
        instruction:'只有 reportedActions 是本站收到的实际进度。remainingOriginalSchedule 可能包含尚未回传的活动；按目的地此刻的时间核对尚可调整的部分，保留已发生的行动。需要原稿详情时用 parentId 读取。'};
}

export async function deliverWish(env, pass, input) {
    const {owner,id,planDigest,stopIndex,stop,requestId,plan} = await wishScope(env,pass,input,false);
    const progress = readProgress(plan.content.itinerary,input.progress);
    const {wish} = input;
    if (typeof wish !== 'string' || !wish.trim() || wish.length > 600) throw new InputError('请核对本站的旅行心愿');
    const heading = [stopIndex===-1?'出发前提出的补充策划':'旅途中提出的补充策划',plan.content.destination,
        '原定旅程 '+plan.travelDates.startDate+' 至 '+plan.travelDates.endDate,
        stopIndex===-1?'旅行者尚未出发。':'提出愿望的站点：'+stop.place,'旅行者想请你调查：'+wish.trim()].join('\n')+'\n';
    const brief = heading+'请核对接驳、日期、天气、费用和受影响的后续安排，交给旅行者确认。等回复时，原计划继续；已发生的经历保留。';
    let fundingNote = '';
    if (input.funding !== undefined) {
        const f = input.funding;
        if (!f || typeof f.currency !== 'string' || !/^[A-Z]{3}$/.test(f.currency) ||
            (f.budget !== undefined && (!Number.isFinite(f.budget) || f.budget < 0))) throw new InputError('补查预算格式不正确');
        fundingNote = '\n补查预算：这是原自费旅行的延续。' + (f.budget !== undefined ? '可用上限 ' + f.budget + ' ' + f.currency + '。' : '余额待旅行者核对。')
            + '只估接下来的支出，以 ' + f.currency + ' 填写 estimatedBudget；提供可核对的商品报价和必要汇率。';
    }
    // A replay from the phone can have a newer balance than the offline request.
    // Keep the first accepted estimate and all versions already reviewed under this ID.
    const grant = await env.DB.prepare('SELECT reviewer_grant FROM request_options WHERE owner=? AND id=?').bind(owner,id).first();
    try {
        await createRequest(env.DB,owner,requestId,brief+fundingNote,'',grant?.reviewer_grant ?? null,true,
            {parentId:id,parentDigest:planDigest,stopIndex});
    } catch (error) {
        if (!(error instanceof InputError) || error.status !== 409) throw error;
        let previous;
        try { previous = await getRequest(env.DB,owner,requestId); }
        catch (lookupError) { if (lookupError instanceof InputError && lookupError.status===404) throw error; throw lookupError; }
        const legacyBrief = heading+'请只为接下来的活动准备资料。已发生的经历保留；新的日期、花费和行动仍须双方同意。';
        const matches = expected => previous.brief === expected || previous.brief.startsWith(expected+'\n补查预算：');
        if (!previous.amendmentOrigin && previous.requireCharacterReview && !previous.referenceText && matches(legacyBrief)) {
            await env.DB.batch([
                env.DB.prepare('INSERT INTO voyage_amendments(owner,id,parent_id,parent_digest,stop_index) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
                    .bind(owner,requestId,id,planDigest,stopIndex),
                env.DB.prepare("UPDATE requests SET state='character_review' WHERE owner=? AND id=? AND state='draft'").bind(owner,requestId),
            ]);
        } else if (!previous.amendmentOrigin || (!matches(brief) && !matches(legacyBrief))) throw error;
    }
    await saveProgress(env.DB,owner,requestId,progress);
    return {owner,requestId};
}

const connectionIssues = {
    missed_connection:'旅行者已同意，但等待交接时错过了第一班接驳。请按现在的当地时间核对下一班、天气及受影响的后续安排，再交旅行者确认。',
    insufficient_budget:'旅行者已同意，但原旅程实际支出后可用预算不足。请按剩余预算重排尚未开始的部分，再交旅行者确认。',
};

async function recordTransfer(db, owner, row, receipt, applied) {
    const outcome = applied ? 'applied' : receipt?.kind;
    if (!Number.isSafeInteger(receipt?.version) || typeof receipt.digest !== 'string' ||
        (!applied && !Object.hasOwn(connectionIssues,outcome))) throw new InputError('行程交接回执无效');
    const {id,version} = row;
    if (receipt.version !== version || receipt.digest !== row.draft?.digest) {
        const prior = await db.prepare(`SELECT a.outcome FROM voyage_transfer_receipts a JOIN drafts d USING(owner,id,version)
            WHERE a.owner=? AND a.id=? AND a.version=? AND d.digest=?`).bind(owner,id,receipt.version,receipt.digest).first();
        if (prior?.outcome === outcome) return row;
        throw new InputError('这版行程已经更新',409);
    }
    const statements = [db.prepare(`INSERT INTO voyage_transfer_receipts(owner,id,version,outcome)
        SELECT r.owner,r.id,r.version,? FROM requests r JOIN drafts d USING(owner,id,version)
        WHERE r.owner=? AND r.id=? AND r.version=? AND r.state='approved' AND d.digest=?
        AND (?='applied' OR NOT EXISTS(SELECT 1 FROM voyage_amendments a WHERE a.owner=r.owner AND a.parent_id=r.id AND a.parent_digest=d.digest))
        ON CONFLICT DO NOTHING`).bind(outcome,owner,id,version,receipt.digest,outcome)];
    if (applied) {
        statements.push(db.prepare(`UPDATE requests SET state='superseded' WHERE owner=? AND id!=?
            AND state IN ('requested','returned','draft','character_review','character_later')
            AND id IN (SELECT id FROM voyage_amendments WHERE owner=? AND parent_id=? AND parent_digest=?)
            AND EXISTS(SELECT 1 FROM voyage_transfer_receipts done WHERE done.owner=? AND done.id=? AND done.version=? AND done.outcome='applied')`)
            .bind(owner,id,owner,row.amendmentOrigin.parentId,row.amendmentOrigin.parentDigest,owner,id,version));
    } else {
        const eventId = await digest(JSON.stringify([owner,id,version,'transfer']));
        let feedback = connectionIssues[outcome];
        const available = receipt.funding;
        if (available !== undefined) {
            if (!available || typeof available.currency !== 'string' || !/^[A-Z]{3}$/.test(available.currency) ||
                !Number.isFinite(available.budget) || available.budget < 0) throw new InputError('请核对当前可用预算');
            feedback += ' 交接时可用 '+available.budget+' '+available.currency+'。';
        }
        statements.push(db.prepare(`UPDATE requests SET state='returned',approved=NULL,feedback=?
            WHERE owner=? AND id=? AND version=? AND state='approved' AND changes()=1`)
                .bind(feedback,owner,id,version),
            db.prepare(`INSERT INTO events(id,owner,request_id,created) SELECT ?,owner,id,?
                FROM requests WHERE owner=? AND id=? AND version=? AND state='returned' AND changes()=1 ON CONFLICT DO NOTHING`)
                .bind(eventId,Date.now(),owner,id,version));
    }
    await db.batch(statements);
    const saved = await db.prepare('SELECT outcome FROM voyage_transfer_receipts WHERE owner=? AND id=? AND version=?')
        .bind(owner,id,version).first();
    if (saved?.outcome !== outcome) throw new InputError('交接结果已改变，请读取旅程当前进度。',409);
    return getRequest(db,owner,id);
}

export async function deviceTransfer(db, owner, id, input) {
    if (!input || (input.applied !== undefined)===(input.unavailable !== undefined)) throw new InputError('请提供一项行程交接回执');
    const row = await getRequest(db,owner,id);
    if (!row.amendmentOrigin) throw new InputError('请核对发起这次改稿的原旅程',409);
    return recordTransfer(db,owner,row,input.applied ?? input.unavailable,input.applied !== undefined);
}

export async function reviewWish(env, pass, input) {
    const {owner,id,planDigest,stopIndex,requestId,plan} = await wishScope(env,pass,input,true);
    let row = await getRequest(env.DB,owner,requestId);
    const origin = row.amendmentOrigin;
    if (origin?.parentId !== id || origin.parentDigest !== planDigest || origin.stopIndex !== stopIndex)
        throw new InputError('这份申请不属于本站的旅行心愿',403);
    await saveProgress(env.DB,owner,requestId,readProgress(plan.content.itinerary,input.progress));
    if ([input.decision,input.applied,input.unavailable].filter(value=>value!==undefined).length > 1)
        throw new InputError('请每次只提交一项审稿或行程交接回执');
    if (input.decision !== undefined) row = await reviewCharacter(env.DB,owner,requestId,input.decision,true);
    else if (input.applied !== undefined) row = await recordTransfer(env.DB,owner,row,input.applied,true);
    else if (input.unavailable !== undefined) row = await recordTransfer(env.DB,owner,row,input.unavailable,false);
    const draft = row.approvedDraft ?? row.draft;
    let nextPass;
    if (row.state === 'approved' && draft?.travelDates &&
        Date.parse(draft.travelDates.endDate+'T00:00:00Z') + 2*86400000 > Date.now())
        nextPass = await issueWishPass(env,owner,requestId,draft.digest);
    return {owner, response: {requestId,state:row.state,version:row.version,draft,characterReview:row.characterReview,
        ...(row.previousCharacterFeedback && {previousCharacterFeedback:row.previousCharacterFeedback}), ...(nextPass && {nextPass})}};
}
