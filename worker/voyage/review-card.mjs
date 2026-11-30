export const cardUri = 'ui://voyage/owner-review-v1.html';
export const cardMime = 'text/html;profile=mcp-app';
export const reviewInstructions = '展示完整的首份待审稿及全部备选后，调用 show_draft_review 展示本版审阅卡。用户回复这张卡，或直接回答你刚问的“目的地第几版可以交给旅行者吗”，用该版 ownerReviewCard.requestId 代入 record_chat_review.requestId，原样传本人的新回复，嗯、OK、通过均可。不支持卡片的聊天也能使用 get_trip_request 返回的同一绑定。没有指向时使用原申请编号，按用户实际写出的目的地和版本辨认；多份可选时列目的地与版号问一次。不要因为手里有卡就把一句闲聊绑定到它。好哦、感想、引用、事件、他人答复不单独算授权。旧卡绝不替新版签字。';

export const cardSchema = {
  type:'object', additionalProperties:false,
  required:['requestId','version','digest','destination','outline'],
  properties:{requestId:{type:'string'},version:{type:'integer'},digest:{type:'string'},destination:{type:'string'},outline:{type:'string'}},
};

export const cardHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}body{margin:0;font:15px/1.55 system-ui,sans-serif;color:#453820}article{background:#fff9ec;border:1px solid #dacaa6;border-radius:8px 19px 13px 8px;padding:16px 18px;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:10px}header span{padding:2px 9px;border:1px dashed #bd9c61;border-radius:4px;font-size:12px}h2{margin:0;font:700 21px/1.4 Georgia,serif}p{margin:9px 0;white-space:pre-wrap}#outline{max-height:10em;overflow:auto}footer{display:flex;flex-wrap:wrap;gap:8px;border-top:1px dashed #dacaac;padding-top:12px;margin-top:12px}
button,textarea{font:inherit;color:inherit}button{min-height:42px;padding:6px 16px;border-radius:9px;border:1px solid #d9c599;background:#fffdf7;cursor:pointer}button.primary{background:#f7d780;font-weight:650}button:disabled{opacity:.55}textarea{display:block;width:100%;border:1px solid #c4ae85;background:#fffdf7;border-radius:7px;padding:9px;resize:vertical}label{display:block;margin:10px 0}button:focus-visible,textarea:focus-visible{outline:2px solid #84602d;outline-offset:2px}[hidden]{display:none!important}#status:empty{display:none}
</style></head><body><article><header><h2 id="place">旅行审阅</h2><span id="edition" hidden></span></header><p id="outline"></p>
<div id="feedback" hidden><label for="note">想改哪里</label><textarea id="note" rows="2" maxlength="1000"></textarea></div>
<footer><button id="approve" class="primary" disabled>通过</button><button id="change" disabled>提修改意见</button><button id="send" class="primary" hidden>寄出意见</button><button id="cancel" hidden>取消</button></footer><p id="status" role="status"></p></article>
<script>
const el=id=>document.getElementById(id);
let card,active=false,done=false,editing=false,sequence=0,hostOrigin='*';
const calls=new Map();
function rpc(method,params){
  const id=++sequence;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{calls.delete(id);reject(new Error('暂时没有收到回执，可再试一次。'));},20000);
    calls.set(id,{resolve,reject,timer}); parent.postMessage({jsonrpc:'2.0',id,method,params},hostOrigin);
  });
}
function paint(){
  el('approve').hidden=el('change').hidden=editing||done;
  el('feedback').hidden=el('send').hidden=el('cancel').hidden=!editing||done;
  for(const id of ['approve','change','send','cancel'])el(id).disabled=!card||active||done;
  el('send').disabled||=!el('note').value.trim();el('note').disabled=active;
}
function display(value){
  if(!value||typeof value.requestId!=='string'||!Number.isInteger(value.version)||!value.digest)return;
  if(card && (value.requestId!==card.requestId||value.digest!==card.digest))return;
  card=value;el('place').textContent=value.destination;el('edition').textContent='第 '+value.version+' 版';el('edition').hidden=false;el('outline').textContent=value.outline;paint();
}
window.addEventListener('message',event=>{
  if(event.source!==parent || (hostOrigin!=='*' && event.origin!==hostOrigin))return;
  const data=event.data;if(data?.jsonrpc!=='2.0')return;
  if(event.origin && event.origin!=='null')hostOrigin=event.origin;
  if(data.method==='ui/notifications/tool-result'){display(data.params?.structuredContent);return;}
  const pending=calls.get(data.id);if(!pending)return;clearTimeout(pending.timer);calls.delete(data.id);
  if(data.error)pending.reject(new Error(data.error.message));else pending.resolve(data.result);
});
rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'voyage-review',version:'1.0.0'},appCapabilities:{}}).then(()=>{
  parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},hostOrigin);
}).catch(()=>{if(!card)el('status').textContent='也可以在聊天里答复这份行程。';});
if(window.openai?.toolOutput)display(window.openai.toolOutput);
window.addEventListener('openai:set_globals',event=>display(event.detail?.globals?.toolOutput));
async function vote(decision){
  if(!card||active||done)return;
  const ownerReply=decision==='approve'?'通过':el('note').value;
  if(!ownerReply.trim())return;
  active=true;el('status').textContent='正在寄出…';paint();
  try {
    const args={requestId:card.requestId,version:card.version,digest:card.digest,decision,ownerReply};
    const result=window.openai?.callTool ? await window.openai.callTool('record_chat_review',args) : await rpc('tools/call',{name:'record_chat_review',arguments:args});
    const body=result.content?.find(x=>x.type==='text')?.text;
    if(result.isError)throw new Error(body||'暂时无法寄出。');
    const receipt=result.structuredContent||JSON.parse(body);
    if(receipt.version!==card.version||!receipt.reviewStatus)throw new Error('尚未收到这版的回执。');
    el('status').textContent=receipt.reviewStatus;done=true;
  } catch(error){el('status').textContent=error.message;} finally{active=false;paint();}
}
el('approve').onclick=()=>vote('approve');el('change').onclick=()=>{editing=true;paint();el('note').focus();};
el('send').onclick=()=>vote('return');el('cancel').onclick=()=>{editing=false;paint();el('change').focus();};el('note').oninput=paint;
</script></body></html>`;
