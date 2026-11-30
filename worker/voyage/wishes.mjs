import {createRequest, digest, getRequest, InputError} from './plans.mjs';

const utf8 = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const bytes = raw => Uint8Array.from(atob(raw.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
const signingKey = env => crypto.subtle.importKey('raw',Uint8Array.from(atob(env.EVENT_ENCRYPTION_KEY),c=>c.charCodeAt(0)),
    {name:'HMAC',hash:'SHA-256'},false,['sign','verify']);

/** One dated grant can submit one wish per approved stop. It cannot list, read, edit or approve a draft. */
export async function issueWishPass(env, owner, id, planDigest) {
    const row = await getRequest(env.DB,owner,id);
    const plan = row.approvedDraft;
    if (row.state !== 'approved' || !plan?.travelDates || plan.digest !== planDigest) throw new InputError('这份行程还没有定稿',409);
    const expires = Date.parse(plan.travelDates.endDate+'T00:00:00Z') + 2*86400000;
    if (!Number.isFinite(expires) || expires <= Date.now()) throw new InputError('旅程已结束',409);
    const body = b64(utf8.encode(JSON.stringify([owner,id,planDigest,expires])));
    return body+'.'+b64(new Uint8Array(await crypto.subtle.sign('HMAC',await signingKey(env),utf8.encode('voyage-wish/v1/'+body))));
}

export async function deliverWish(env, pass, input) {
    if (!/^[A-Za-z0-9_-]{20,920}\.[A-Za-z0-9_-]{43}$/.test(pass)) throw new InputError('旅程授权已失效',403);
    const [body,signature] = pass.split('.');
    const valid = await crypto.subtle.verify('HMAC',await signingKey(env),bytes(signature),utf8.encode('voyage-wish/v1/'+body));
    if (!valid) throw new InputError('旅程授权已失效',403);
    const [owner,id,planDigest,expires] = JSON.parse(new TextDecoder().decode(bytes(body)));
    if (expires <= Date.now() || input?.planDigest !== planDigest) throw new InputError('旅程授权已失效',403);
    const row = await getRequest(env.DB,owner,id), plan = row.approvedDraft;
    if (row.state !== 'approved' || plan?.digest !== planDigest) throw new InputError('行程版本已经改变',409);
    const {stopIndex,wish} = input;
    if (!Number.isInteger(stopIndex) || stopIndex<0 || !plan.content.itinerary?.stops[stopIndex] || typeof wish!=='string'
        || !wish.trim() || wish.length>600) throw new InputError('请核对本站的旅行心愿');
    const requestId = await digest(JSON.stringify([id,'wish',stopIndex,planDigest]));
    const stop = plan.content.itinerary.stops[stopIndex];
    const brief = ['旅途中提出的补充策划',plan.content.destination,'原定旅程 '+plan.travelDates.startDate+' 至 '+plan.travelDates.endDate,
        '提出愿望的站点：'+stop.place,'旅行者想请你调查：'+wish.trim(),
        '请只为接下来的活动准备资料。已发生的经历保留；新的日期、花费和行动仍须双方同意。'].join('\n');
    const grant = await env.DB.prepare('SELECT reviewer_grant FROM request_options WHERE owner=? AND id=?').bind(owner,id).first();
    await createRequest(env.DB,owner,requestId,brief,'',grant?.reviewer_grant ?? null,true);
    return {owner,requestId};
}
