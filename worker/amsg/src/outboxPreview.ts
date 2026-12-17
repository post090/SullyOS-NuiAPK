import {createD1Adapter, decryptFromStorage, deriveUserEncryptionKey} from '@rei-standard/amsg-server/cloudflare';
import {amsgStateNamespace} from '../../../utils/amsgFirePack';
import {AMSG_CHAT_PRESENCE_KEY, isFreshChatPresence, parseAmsgChatPresence} from '../../../utils/amsgChatPresence';
import {stoppedReplyKey} from '../../../utils/amsgStoppedReply';
import {bytesToBase64Url, base64UrlToBytes} from '../../../utils/vapidGen';
import {constantTimeEqual} from './instantChat';

const PAGE = 50;
const utf8 = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Json = (status:number, body:unknown)=>Response;
type Env = {AMSG_SERVER_TOKEN?:string; AMSG_MASTER_KEY:string; DB:unknown};
type View = {messageId:string; text:string; at:number};
const denied = {success:false,error:{code:'PREVIEW_DENIED'}};

// 只取已有私聊通知的外显文字。message 是包含操作标签和隐藏含义的原稿。
function banner(push:Record<string,any>, charId:string) {
  const meta = push?.metadata;
  if (push?.messageKind !== 'content' || push.source !== 'scheduled' || push.messageSubtype !== 'chat' ||
      meta?.source !== 'active_msg_2' || meta.charId !== charId || meta.amsgKind || meta.groupId ||
      meta.amsgAwayMessage || meta.amsgDateLeave || push.messageType !== meta.amsgMode) return;
  const instant = meta.amsgMode === 'instant' && meta.amsgInstantChat === true;
  const scheduled = !meta.amsgInstantChat && (meta.amsgMode === 'auto' || meta.amsgMode === 'prompted');
  if (!instant && !scheduled) return;
  const notice = push.notification;
  if (notice?.show === false || notice?.show === 'never' || typeof notice?.body !== 'string') return;
  return notice.body.trim();
}

export async function outboxPreview(request:Request, env:Env, json:Json) {
  if (request.method !== 'POST') return json(405,{success:false,error:{code:'METHOD_NOT_ALLOWED'}});
  const user = request.headers.get('X-User-Id') || '';
  const token = request.headers.get('X-Client-Token') || '';
  if (!env.AMSG_SERVER_TOKEN?.trim() || !uuid.test(user) || !/^view1\.[\w-]{43}$/.test(token))
    return json(403,denied);
  let input;
  try { input = await request.json() as Record<string,unknown>; }
  catch { return json(400,{success:false,error:{code:'INVALID_PREVIEW'}}); }
  const {charId,version,nonce,since} = input ?? {};
  if (typeof charId !== 'string' || !charId.trim() || /[\u0000-\u001f\u007f]/.test(charId) ||
      typeof version !== 'string' || !uuid.test(version) ||
      typeof nonce !== 'string' || !uuid.test(nonce) || typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0)
    return json(400,{success:false,error:{code:'INVALID_PREVIEW'}});
  try {
    const db = createD1Adapter(env.DB as Parameters<typeof createD1Adapter>[0]);
    const namespace = amsgStateNamespace(charId);
    const accessKey = 'outbox_preview:' + version;
    const [access] = await db.getClientState!(user,namespace,{key:accessKey});
    if (!access) return json(403,denied);
    const key = await deriveUserEncryptionKey(user,env.AMSG_MASTER_KEY.trim());
    const raw = await decryptFromStorage(access.value,key);
    const grant = raw && JSON.parse(raw);
    const proof = bytesToBase64Url(await crypto.subtle.digest('SHA-256',utf8.encode(token)));
    if (grant?.version !== version || typeof grant.proof !== 'string' || !await constantTimeEqual(grant.proof,proof))
      return json(403,denied);

    const rows = await db.listUnackedOutbox!(user,since,PAGE);
    const candidates: Array<View & {stop:string}> = [];
    let incomplete = false;
    for (const row of rows) {
      if (!row.task_uuid) continue;
      let push;
      try { push = JSON.parse(await decryptFromStorage(row.payload,key)); }
      catch { incomplete = true; continue; }
      const text = banner(push,charId);
      if (text && row.message_id === push.messageId)
        candidates.push({messageId:row.message_id,text,at:row.created_at,stop:stoppedReplyKey(row.task_uuid)});
    }

    // 读取期间撤权、停止接收或进入见面时，不把过期的页面交出去。
    const keys = [...new Set([accessKey,AMSG_CHAT_PRESENCE_KEY,...candidates.map(item=>item.stop)])];
    const state = new Map((await db.getClientState!(user,namespace,{keys})).map(r=>[r.key,r.value]));
    if (state.get(accessKey) !== access.value) return json(403,denied);
    const presence = state.get(AMSG_CHAT_PRESENCE_KEY);
    const scene = presence ? parseAmsgChatPresence(await decryptFromStorage(presence,key)) : null;
    const inPerson = scene?.scene === 'date' && isFreshChatPresence(scene,charId,Date.now());
    const items = inPerson ? [] : candidates.filter(item=>!state.has(item.stop)).map(({messageId,text,at})=>({messageId,text,at}));
    const next = !inPerson && rows.length === PAGE ? rows[rows.length-1].id : null;

    const viewKey = await crypto.subtle.importKey('raw',Uint8Array.from(base64UrlToBytes(grant.box)),'AES-GCM',false,['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = utf8.encode(JSON.stringify(['outbox-preview/1',charId,version,nonce,since]));
    const body = utf8.encode(JSON.stringify({items,next,incomplete}));
    const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},viewKey,body);
    return json(200,{success:true,data:'v1.'+bytesToBase64Url(iv)+'.'+bytesToBase64Url(sealed)});
  } catch {
    return json(500,{success:false,error:{code:'PREVIEW_UNAVAILABLE'}});
  }
}
