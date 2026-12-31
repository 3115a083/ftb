import {db} from './db.js';
import {randomBytes,createHash} from 'node:crypto';
import {createBotController} from './bot.js';
import {events} from './transactions.js';
import {actor} from './operations.js';
import {verifyTelegram} from './telegram-auth.js';
const key=()=>randomBytes(24).toString('hex');
const html='<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>FTB</title><link rel="stylesheet" href="/assets/mini.css?v=2"><main>Verbindung wird hergestellt …</main><script src="https://telegram.org/js/telegram-web-app.js"></script><script src="/assets/mini.js?v=3"></script></html>';
export function installMini(app,current,now=Date.now){
 const sessions=new Map();
 let generation=0;
 events.on('match',()=>{
  generation++;
  for(const s of sessions.values())s.wake?.();
 });
 app.get('/app',(req,res)=>{res.set({'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self';script-src 'self' https://telegram.org;style-src 'self' 'unsafe-inline';object-src 'none';base-uri 'none';frame-ancestors 'self' https://web.telegram.org"}).removeHeader('X-Frame-Options');res.send(html);});
 app.post('/app/api',async(req,res)=>{
  res.set('Cache-Control','no-store');
  const runtime=current();
  if(!runtime)return res.sendStatus(503);
  if(!req.is('application/json')||req.headers.origin!==new URL(process.env.SITE_URL).origin)return res.sendStatus(403);
  const {init,action,input,revision}=req.body||{};
  let token=req.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1],s=sessions.get(token);
  for(const [k,v] of sessions)if(v.until<=now())sessions.delete(k);
  if(init){
   if(typeof init!=='string'||init.length>8192)return res.sendStatus(400);
   const fingerprint=createHash('sha256').update(new URLSearchParams(init).get('hash')?.toLowerCase()||init).digest('hex');

   const user=runtime.bot.verifyMini?await runtime.bot.verifyMini(init):verifyTelegram(init,process.env.TELEGRAM_BOT_TOKEN);
   const member=user&&await actor(user.id);
   if(!member)return res.sendStatus(403);
   if(sessions.size>=500)return res.sendStatus(429);
   const claim=await db.query("INSERT INTO mini_used VALUES($1,now()+interval '335 seconds') ON CONFLICT DO NOTHING",[fingerprint]);
   if(!claim.rowCount)return res.sendStatus(403);
   token=key();
   s={id:user.id,epoch:member.auth_epoch,until:now()+3600000,deadline:now()+12*3600000,actions:new Map(),view:'home'};
   const match=/^game_(\d{1,9})$/.exec(user.start||'');
   if(match)s.view='match:'+match[1];
   const capture=async(chat,text,options)=>{
    if(String(chat)!==String(user.id))return runtime.bot.sendMessage(chat,text,options);
    s.actions.clear();
    const rows=(options?.reply_markup?.inline_keyboard||[]).map(row=>row.map(b=>{
     const data=b.callback_data,id=key();
     if(!data||data==='noop'||/^(imports:(save|discard)|ml:|wl:|acceptTeam:)/.test(data))return {text:b.text+(data?.startsWith('imports:')?' · im Bot':''),disabled:true};
     s.actions.set(id,data);
     return {id,text:b.text,kind:data.split(':')[0]};
    }));
    const first=Array.from(s.actions.values()).find(v=>/^subject:\d+:/.test(v));
    if(first&&!/^(metric|subject|match):/.test(s.view))s.view='match:'+first.split(':')[1];
    s.screen={text,rows,revision:key()};
   };
   const bridge={...runtime.bot,mini:true,sendDocument:async(...args)=>{await runtime.bot.sendDocument(...args);await capture(user.id,'[FTB]\nDatei im privaten Bot-Chat gesendet.',{reply_markup:{inline_keyboard:[[{text:'Übersicht',callback_data:'home'}]]}})},sendMessage:capture,editMessageText:(text,o)=>capture(o.chat_id,text,o),answerCallbackQuery:async(_,opts)=>{if(opts?.text)s.notice=opts.text},deleteMessage:async()=>{}};
   s.controller=createBotController(bridge,{username:runtime.username});
   sessions.set(token,s);
  }
  if(!s||s.until<=now()||(await actor(s.id))?.auth_epoch!==s.epoch){sessions.delete(token);return res.sendStatus(403);}
  const renew=()=>{s.until=Math.min(s.deadline,now()+3600000)};
  if(action==='watch'){
   if(!/^(match|subject):/.test(s.view)||s.wake)return res.sendStatus(409);
   renew();
   if(s.generation!==generation)return res.json({changed:true});
   const finish=changed=>{clearTimeout(timer);delete s.wake;if(!res.destroyed&&!res.writableEnded)res.json({changed})};
   const timer=setTimeout(()=>finish(false),23000);
   s.wake=()=>finish(true);res.once('close',()=>{if(s.wake===wake)finish(false)});
   const wake=s.wake;return;
  }
  s.generation=generation;
  const refresh=!init&&action==='refresh'&&input===undefined&&!req.body.image;
  if(s.busy||(!refresh&&!init&&revision!==s.screen?.revision))return res.sendStatus(409);
  s.busy=true;
  try{
   const from={id:s.id},message={chat:{id:s.id,type:'private'},from,message_id:'mini'+key()};
   if(req.body.image){
    const draft=s.controller.drafts.get(String(s.id)),field=draft?.fields[draft.step];
    const image=/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(req.body.image);
    if(field?.type!=='photo'||!image||Buffer.byteLength(image[2],'base64')>2000000)return res.sendStatus(400);
    await s.controller.onMessage({...message,miniImage:image[2],document:{mime_type:'image/'+image[1],file_size:Buffer.byteLength(image[2],'base64')}});
   }else if(input!==undefined){
    if(typeof input!=='string'||input.length>4000||input.trim().startsWith('/')||!s.controller.drafts.size)return res.sendStatus(400);
    await s.controller.onMessage({...message,text:input});
   }else{
    const data=init?s.view:refresh?(/^(match|subject|review):/.test(s.view)?s.view:'home'):s.actions.get(action);
    if(!data)return res.sendStatus(400);
    s.view=data.startsWith('adjust:')?'review:'+data.split(':').slice(1,3).join(':'):data.startsWith('metric:')?'subject:'+data.split(':').slice(1,3).join(':'):data;
    await s.controller.onCallback({id:key(),message,from,data});
   }
   if(!s.screen)return res.sendStatus(409);
   renew();
   s.screen.revision=key();
   const draft=s.controller.drafts.get(String(s.id)),field=draft?.fields[draft.step];
   const notice=s.notice;s.notice=null;res.json({...s.screen,notice,token,form:!!draft,input:field&&!field.choices?(field.secret?'password':field.type==='photo'?'photo':'text'):null,live:/^(match|subject):/.test(s.view)&&!s.controller.drafts.size,home:s.view==='home'});
  }finally{s.busy=false;}
 });
}
