import {db} from './db.js';
import { timingSafeEqual } from 'node:crypto';
export function remoteBot(){
 const root=process.env.BOT_GATEWAY_URL,id=process.env.INSTANCE_ID,secret=process.env.INSTANCE_SECRET;
 if(!root||!/^[a-z0-9-]{1,12}$/.test(id||'')||!secret||secret.length<32)throw Error('Gateway-Adresse, Instanzkennung und Instanzschlüssel erforderlich.');
 const methods=['diagnostics','pinCard','updateCard','summary','ensureTopic','verifyMini','sendMessage','editMessageText','deleteMessage','answerCallbackQuery','sendDocument','downloadImage','getMe','pinChatMessage','unpinChatMessage'];
 return Object.fromEntries(methods.map(method=>[method,async(...args)=>{const encoded=args.map(a=>Buffer.isBuffer(a)?{ftbBuffer:a.toString('base64')}:a);const r=await fetch(root+'/rpc/'+id,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},body:JSON.stringify({method,args:encoded}),signal:AbortSignal.timeout(30000)});if(!r.ok){const {telegramStatus,retryAfter}=await r.json().catch(()=>({}));throw Object.assign(Error('Telegram-Aktion fehlgeschlagen.'),{code:'GATEWAY',telegramStatus,retryAfter});}return (await r.json()).result;}]));
}
export function installBotTransport(app,controller){
 if(!process.env.BOT_GATEWAY_URL)return;
 app.post('/internal/update',async(req,res)=>{
  const actual=String(req.headers.authorization||''),expected='Bearer '+process.env.INSTANCE_SECRET;
  if(Buffer.byteLength(actual)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))return res.sendStatus(403);
  const {type,payload,job}=req.body||{};if(!controller||!['message','callback'].includes(type)||!payload?.from?.id)return res.sendStatus(400);
  if(job!==undefined){
   if(!/^\d{1,16}:\d{1,16}$/.test(job))return res.sendStatus(400);
   const saved=(await db.query('SELECT result FROM tg_receipts WHERE job=$1',[job])).rows[0];
   if(saved)return res.json(saved.result);
  }
  const result=type==='message'?await controller.onMessage(payload):await controller.onCallback(payload);
  const reply={ok:true,groupBound:result?.groupBound===true,groupUnbound:result?.groupUnbound===true};
  if(job)await db.query('INSERT INTO tg_receipts(job,result) VALUES($1,$2) ON CONFLICT DO NOTHING',[job,JSON.stringify(reply)]);
  res.json(reply);
 });
}
