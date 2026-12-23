import {startInbox,bindTarget,currentUpdate,inboxStatus} from './inbox.js';
import {extension,sendPlain,telegramError} from './telegram-api.js';
import {inlineLinks,summary,pinCard} from './extras.js';
import {topics} from './topics.js';
import {verifyTelegram} from './telegram-auth.js';
import {imageBytes} from './media.js';
// One polling connection for all isolated instances. Instance credentials never reach browsers.
import { pathToFileURL } from 'node:url';
import { randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import TelegramBot from 'node-telegram-bot-api';
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const METHODS=new Set(['diagnostics','pinCard','updateCard','summary','ensureTopic','verifyMini','sendMessage','editMessageText','deleteMessage','answerCallbackQuery','sendDocument','downloadImage','getMe','pinChatMessage','unpinChatMessage']);
export function parseInstances(raw){
 let values;try{values=JSON.parse(raw||'[]');}catch{throw Error('GATEWAY_INSTANCES enthält ungültiges JSON.');}if(!Array.isArray(values)||!values.length||values.length>30)throw Error('1 bis 30 Instanzen konfigurieren.');
 const ids=new Set(),secrets=new Set(),groups=new Set();for(const x of values){if(!/^[a-z0-9-]{1,12}$/.test(x.id)||ids.has(x.id)||typeof x.name!=='string'||x.name.length>80||!x.name||typeof x.secret!=='string'||x.secret.length<32||secrets.has(x.secret))throw Error('Ungültige oder doppelte Instanzkennung/Zugangsdaten.');const u=new URL(x.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('Ungültige Instanzadresse.');x.url=u.origin;ids.add(x.id);secrets.add(x.secret);if(x.groupChatId){x.groupChatId=String(x.groupChatId);if(!/^-[1-9]\d{0,15}$/.test(x.groupChatId)||groups.has(x.groupChatId))throw Error('Ungültige oder doppelte Telegram-Gruppen-ID.');groups.add(x.groupChatId);}}
 return values;
}
export async function createGateway({bot,pool,instances,request=fetch}){
 await pool.query(`CREATE TABLE IF NOT EXISTS gateway_selection(actor_id bigint PRIMARY KEY,instance_id text NOT NULL);
 CREATE TABLE IF NOT EXISTS gateway_groups(chat_id bigint PRIMARY KEY,instance_id text NOT NULL);
 CREATE TABLE IF NOT EXISTS gateway_callbacks(token text PRIMARY KEY,actor_id bigint NOT NULL,instance_id text NOT NULL,data text NOT NULL,expires_at timestamptz NOT NULL);
 CREATE INDEX IF NOT EXISTS gateway_callback_expiry ON gateway_callbacks(expires_at);`);
 const threads=await topics(pool,bot,instances);
 let botName;
 const app=express();app.disable('x-powered-by');app.use(express.json({limit:'12mb'}));
 async function keyboard(options,instance,chat){
  if(!options?.reply_markup?.inline_keyboard)return options;
  const clone=structuredClone(options);for(const row of clone.reply_markup.inline_keyboard)for(const b of row)if(b.callback_data){
   if(process.env.FTB_MODERN==='1'){
    if(b.callback_data==='noop'){delete b.callback_data;b.disabled={};continue;}
    if(/abbruch|abbrechen|löschen|verwerfen/i.test(b.text))b.style='danger';
    else if(/bestätigen|freigeben|starten/i.test(b.text))b.style='success';
    else if(/weiter|spielen|öffnen/i.test(b.text))b.style='primary';
   }
   const pin=/^pinmatch:(\d+)$/.exec(b.callback_data);
   if(pin&&!String(chat).startsWith('-')){const value=instance.id+':'+pin[1];b.callback_data='p:'+value+':'+createHmac('sha256',instance.secret).update(String(chat)+':'+value).digest('hex').slice(0,24);continue;}
   const token=randomBytes(12).toString('hex');await pool.query("INSERT INTO gateway_callbacks(token,actor_id,instance_id,data,expires_at) VALUES($1,$2,$3,$4,now()+interval '24 hours')",[token,String(chat),instance.id,b.callback_data]);b.callback_data='g:'+token;}
  return clone;
 }
 app.get('/healthz',(req,res)=>res.send('ok'));
 app.get('/readyz',async(req,res)=>{try{await pool.query('SELECT 1');res.send('ok');}catch{res.sendStatus(503);}});
 app.post('/rpc/:id',async(req,res)=>{
  const instance=instances.find(x=>x.id===req.params.id);if(!instance||!same(req.headers.authorization,'Bearer '+instance.secret))return res.sendStatus(403);
  const {method,args}=req.body||{};if(!METHODS.has(method)||!Array.isArray(args)||args.length>5)return res.sendStatus(400);
  try{
   if(method==='diagnostics')return res.json({result:{...await inboxStatus(pool),topics:process.env.FTB_TOPICS==='1',connections:(await pool.query('SELECT count(*)::int n FROM ftb_topics WHERE instance=$1',[instance.id])).rows[0].n}});
   if(method==='ensureTopic'){await threads.ensure(args[0],instance.id,String(args[1]).slice(0,120),args[2]);return res.json({result:true});}
   if(['sendMessage','sendDocument'].includes(method)){
    let destination=instance.id;
    if(method==='sendMessage'&&Number(args[0])>0&&process.env.FTB_TOPICS==='1'&&args[2]?.reply_markup?.inline_keyboard?.some(row=>row.some(b=>/^(ml:|wl:|imports:)/.test(b.callback_data)))){
     destination='auth:'+instance.id;
     await threads.ensure(args[0],destination,('🔐 '+instance.name+' · Sicherheit').slice(0,120),false);
    }
    args[2]=await threads.route(args[0],destination,args[2]);
   }
   if(method==='pinCard'){
    const options=await threads.route(args[0],instance.id,await keyboard(args[2],instance,args[0]));
    return res.json({result:await pinCard(bot,args[0],args[1],options)});
   }
   if(method==='updateCard'){
    if(!(Number(args[0])>0)||!Number.isSafeInteger(args[1])||Buffer.byteLength(args[2])>1024)return res.sendStatus(400);
    await extension(bot,'editMessageWidgetData',{chat_id:args[0],message_id:args[1],chat_data:args[2]});
    return res.json({result:true});
   }
   if(method==='summary')return res.json({result:await summary(bot,args[0],args[1],await threads.route(args[0],instance.id,{}))});
   if(method==='verifyMini')return res.json({result:verifyTelegram(args[0],process.env.TELEGRAM_BOT_TOKEN)});
   if(method==='downloadImage')return res.json({result:(await imageBytes(bot,args[0])).toString('base64')});
   if(method==='sendMessage'&&process.env.FTB_MODERN==='1'){
    const link=String(args[1]).match(/https:\/\/t\.me\/\w+\?start=team_[\w-]+/)?.[0];
    if(link&&Number(args[0])>0)args[2]?.reply_markup?.inline_keyboard?.unshift([{text:'📋 Link kopieren',copy_text:{text:link}}]);
   }
   if(method==='sendMessage'&&Number(args[0])<0&&process.env.FTB_MODERN==='1'&&args[2]?.reply_markup?.inline_keyboard?.some(row=>row.some(b=>b.url)))args[2].reply_markup.inline_keyboard.push([{text:'Meine Zugriffsrechte',callback_data:'personal_help'}]);
   if(method==='sendMessage'){args[2]=await keyboard(args[2],instance,args[0]);}
   if(method==='editMessageText'){args[0]=String(args[0]).slice(0,4050);args[1]=await keyboard(args[1],instance,args[1]?.chat_id);}
   if(method==='sendDocument'){if(!args[1]?.ftbBuffer||typeof args[1].ftbBuffer!=='string')return res.sendStatus(400);args[1]=Buffer.from(args[1].ftbBuffer,'base64');if(args[1].length>8*1024*1024)return res.sendStatus(413);}
   let result;
   try{result=method==="sendMessage"?await sendPlain(bot,...args):await bot[method](...args)}catch(e){
    const reason=e.response?.body?.description||'';
    if(method==='editMessageText'&&/message is not modified/i.test(reason))return res.json({result:true});
    if(method==='editMessageText'&&/message to edit not found|message can.t be edited/i.test(reason))return res.json({result:{missing:true}});
    if(method!=='sendMessage'||!args[2]?.message_thread_id||Number(args[0])<=0||!/message thread not found/i.test(e.response?.body?.description||''))throw e;
    const old=(await pool.query('DELETE FROM ftb_topics WHERE chat=$1 AND thread=$2 RETURNING instance,title',[args[0],args[2].message_thread_id])).rows[0];
    if(!old)throw e;
    await threads.ensure(args[0],old.instance,old.title,false);
    result=await bot.sendMessage(args[0],args[1],await threads.route(args[0],old.instance,args[2]));
   }
   res.json({result});
  }catch(e){res.status(502).json({...telegramError(e),error:'Telegram-Aktion fehlgeschlagen.'});}
 });
 async function select(chat,action="start"){return bot.sendMessage(chat,'🔀 Welche Instanz möchtest du bedienen?',{reply_markup:{inline_keyboard:instances.map(x=>[{text:x.name,callback_data:'select:'+x.id+(action==='start'?'':':'+action)}])}});}
 async function forward(instance,type,payload){
  await bindTarget(instance.id);
  const response=await request(instance.url+'/internal/update',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+instance.secret},body:JSON.stringify({type,payload,job:currentUpdate()?.id}),signal:AbortSignal.timeout(120000)});if(!response.ok)throw Object.assign(Error('Instanz nicht erreichbar.'),{terminal:response.status===403});return typeof response.json==='function'?response.json():{};}
 async function handle(type,payload){
  const msg=type==='message'?payload:payload.message;const user=payload.from;if(!user?.id||type==='message'&&msg.sender_chat)return;
  const addressed=type==='message'&&/^\/(?:live|statistik)@(\w+)/.exec(payload.text||'')?.[1];
  if(addressed&&bot.getMe){
   botName||=(await bot.getMe()).username;
   if(addressed.toLowerCase()!==botName.toLowerCase())return;
  }
  if(['group','supergroup'].includes(msg?.chat?.type)){
   if(type==='message'&&!/^\/(?:ftb_verbinden|ftb_trennen|live|statistik|updates|steuerung|ftb|spiele|abbrechen|ftb_eingabe)(?:@\w+)?(?:\s|$)/.test(payload.text||''))return;
   const chat=String(msg.chat.id),pinned=instances.find(x=>String(x.groupChatId||'')===chat);
   const thread=msg.is_topic_message?msg.message_thread_id:0;const current=thread?await threads.target(chat,thread):pinned?.id||(await pool.query('SELECT instance_id FROM gateway_groups WHERE chat_id=$1',[chat])).rows[0]?.instance_id;
   if(type==='callback'){
    const token=/^g:([a-f0-9]{24})$/.exec(payload.data||'')?.[1];
    const saved=token&&current?(await pool.query('SELECT * FROM gateway_callbacks WHERE token=$1 AND actor_id=$2 AND instance_id=$3 AND expires_at>now()',[token,chat,current])).rows[0]:null;
    const instance=instances.find(x=>x.id===current);
    if(saved&&instance&&saved.data==='personal_help'&&process.env.FTB_MODERN==='1'){
     await bot.sendMessage(chat,'Öffne die App über die Spielkarte. Deine persönliche FTB-Rolle bestimmt die verfügbaren Aktionen.',{ephemeral_message_parameters:JSON.stringify({callback_query_id:payload.id})}).catch(()=>{});
     return bot.answerCallbackQuery(payload.id,{text:'Die App prüft deine FTB-Rolle.'}).catch(()=>{});
    }
    if(!saved||!instance||(instance.groupChatId&&String(instance.groupChatId)!==chat)){await bot.answerCallbackQuery(payload.id,{text:'Gruppe nicht verbunden oder Button abgelaufen.'}).catch(()=>{});return;}
    try{return await forward(instance,type,{...payload,data:saved.data});}catch(e){if(currentUpdate())throw e;await bot.answerCallbackQuery(payload.id,{text:'Instanz nicht erreichbar.'}).catch(()=>{});return;}
   }
   if(type!=='message'||!/^\/(?:ftb_verbinden|ftb_trennen|live|statistik|updates|steuerung|ftb|spiele|abbrechen|ftb_eingabe)(?:@\w+)?(?:\s|$)/.test(payload.text||''))return;
   const bind=/^\/ftb_verbinden(?:@\w+)?\s+([a-z0-9-]{1,12})\s+[a-f0-9]{36}$/.exec(payload.text||'');
   const instance=instances.find(x=>x.id===(bind?.[1]||current));if(!instance||thread&&pinned){
    if(/^\/(live|statistik)(?:@\w+)?(?:\s|$)/.test(payload.text))return bot.sendMessage(chat,'Diese Gruppe oder dieses Thema ist nicht verbunden.',thread?{message_thread_id:thread}:{});
    return;
   }
   if(bind&&((thread&&(await pool.query('SELECT 1 FROM gateway_groups WHERE chat_id=$1 AND instance_id=$2',[chat,instance.id])).rowCount)||(!thread&&await threads.find(chat,instance.id))))return bot.sendMessage(chat,'Bitte zuerst die bisherige Verbindung trennen.');
   if(thread&&bind&&(await threads.find(chat,instance.id))?.thread && current!==instance.id)return;
   if((current&&bind&&bind[1]!==current)||(instance.groupChatId&&String(instance.groupChatId)!==chat))return bot.sendMessage(msg.chat.id,'⚠️ Zuerst bisherige Instanz trennen. Per Compose festgelegte Gruppen in der Konfiguration ändern.');
   try{const result=await forward(instance,type,payload);if(thread){
    if(result.groupBound)await pool.query('INSERT INTO ftb_topics VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[chat,instance.id,thread,'group']);
    if(result.groupUnbound)await pool.query('DELETE FROM ftb_topics WHERE chat=$1 AND instance=$2 AND thread=$3',[chat,instance.id,thread]);
   }else if(result.groupBound&&!pinned)await pool.query('INSERT INTO gateway_groups(chat_id,instance_id) VALUES($1,$2) ON CONFLICT(chat_id) DO UPDATE SET instance_id=EXCLUDED.instance_id',[chat,instance.id]);if(!thread&&result.groupUnbound&&!pinned)await pool.query('DELETE FROM gateway_groups WHERE chat_id=$1 AND instance_id=$2',[chat,instance.id]);}catch(e){if(currentUpdate())throw e;await bot.sendMessage(msg.chat.id,'⚠️ Instanz derzeit nicht erreichbar.').catch(()=>{});}return;
  }
  if(msg?.chat?.type!=='private')return;
  const chat=msg.chat.id;try{
   if(String(chat)!==String(user.id))return;
   if(msg.forum_topic_created||msg.forum_topic_edited)return;
   const thread=process.env.FTB_TOPICS==='1'&&msg.message_thread_id;
   const topic=thread&&await threads.target(chat,thread);const mapped=topic&&topic.replace(/^auth:/, '');
   if(thread&&!mapped)return select(chat);
   if(topic&&topic.startsWith('auth:')&&type==='message'&&!/^\/(importe|mcp_widerrufen|instanzen|start)(?:@\w+)?(?:\s|$)/.test(payload.text||''))return select(chat);
   if(type==='message'&&/^\/instanzen(?:@\w+)?(?:\s|$)/.test(payload.text||''))return select(chat);
   if(type==='callback'&&/^select:[a-z0-9-]{1,12}(?::(?:live|statistik))?$/.test(payload.data||'')){
    const instance=instances.find(x=>x.id===payload.data.split(':')[1]);if(!instance||mapped&&instance.id!==mapped)return;await bot.answerCallbackQuery(payload.id).catch(()=>{});await pool.query('INSERT INTO gateway_selection(actor_id,instance_id) VALUES($1,$2) ON CONFLICT(actor_id) DO UPDATE SET instance_id=EXCLUDED.instance_id',[String(user.id),instance.id]);
    return forward(instance,'message',{...msg,from:user,message_id:undefined,text:'/'+(payload.data.split(':')[2]||'start')});
   }
   let instance;
   if(type==='callback'){
    const pinned=/^p:([a-z0-9-]{1,12}):(\d{1,10}):([a-f0-9]{24})$/.exec(payload.data||'');
    if(pinned){
     const target=instances.find(x=>x.id===pinned[1]);const value=pinned[1]+':'+pinned[2];
     const signature=target?createHmac('sha256',target.secret).update(String(user.id)+':'+value).digest('hex').slice(0,24):null;
     if(mapped&&mapped!==target?.id)return;
     if(!signature||!same(pinned[3],signature)||String(chat)!==String(user.id)){await bot.answerCallbackQuery(payload.id,{text:'Dieses Spiel ist nicht für dich angepinnt.'}).catch(()=>{});return;}
     return forward(target,type,{...payload,data:'pinmatch:'+pinned[2]});
    }
    const token=/^g:([a-f0-9]{24})$/.exec(payload.data||'')?.[1];const saved=token?(await pool.query('SELECT * FROM gateway_callbacks WHERE token=$1 AND actor_id=$2 AND expires_at>now()',[token,String(user.id)])).rows[0]:null;
    if(!saved){await bot.answerCallbackQuery(payload.id,{text:'Button abgelaufen. Bitte /instanzen öffnen.'}).catch(()=>{});return;}
    instance=instances.find(x=>x.id===saved.instance_id);payload={...payload,data:saved.data};
   }else{
    const login=/^\/start(?:@\w+)? (?:team|web|mcp)_([a-z0-9-]{1,12})_[\w-]{32}$/.exec(payload.text||'');
    const selected=login?login[1]:mapped||(await pool.query('SELECT instance_id FROM gateway_selection WHERE actor_id=$1',[String(user.id)])).rows[0]?.instance_id;
    instance=instances.find(x=>x.id===selected);
   }
   if(!instance)return select(chat,/^\/(live|statistik)(?:@\w+)?$/.exec(payload.text||"")?.[1]);if(mapped&&type==='callback'&&instance.id!==mapped)return;
   if(type==='message'&&/^\/start(?:@\w+)? team_/.test(payload.text||''))await pool.query('INSERT INTO gateway_selection(actor_id,instance_id) VALUES($1,$2) ON CONFLICT(actor_id) DO UPDATE SET instance_id=EXCLUDED.instance_id',[String(user.id),instance.id]);
   return await forward(instance,type,payload);
  }catch(e){if(currentUpdate())throw e;await bot.sendMessage(chat,'⚠️ Instanz derzeit nicht erreichbar. Bitte später erneut versuchen.').catch(()=>{});}
 }
 app.use((err,req,res,next)=>{if(!res.headersSent)res.status(400).json({error:'Ungültige Anfrage.'});});
 // Serialize a group's routing decisions. Two simultaneous binding codes cannot
 // connect one chat to different instances before the first binding is persisted.
 const groupQueues=new Map();
 function route(type,payload){
  const chat=(type==='message'?payload:payload.message)?.chat;
  if(!['group','supergroup'].includes(chat?.type))return handle(type,payload);
  const key=String(chat.id),prior=groupQueues.get(key)||Promise.resolve();
  const task=prior.catch(()=>{}).then(()=>handle(type,payload));groupQueues.set(key,task);
  const release=()=>{if(groupQueues.get(key)===task)groupQueues.delete(key);};void task.then(release,release);
  return task;
 }
 return {app,onMessage:m=>route('message',m),onCallback:q=>route('callback',q)};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const instances=parseInstances(process.env.GATEWAY_INSTANCES),pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:6});
 if(!process.env.TELEGRAM_BOT_TOKEN)throw Error('TELEGRAM_BOT_TOKEN fehlt.');
 const bot=new TelegramBot(process.env.TELEGRAM_BOT_TOKEN,{polling:false,request:{timeoutMs:22000,maxRetriesOn429:0}}),gateway=await createGateway({bot,pool,instances});
 await bot.setMyCommands([{command:'live',description:'Laufende Spiele'},{command:'statistik',description:'Freigegebene Ergebnisse'},{command:'start',description:'Aktuelle Instanz öffnen'},{command:'instanzen',description:'Instanz auswählen'},{command:'spiele',description:'Meine Spiele'},{command:'verwaltung',description:'Verwaltung'},{command:'abbrechen',description:'Dialog abbrechen'}]).catch(()=>console.warn("Bot-Menü nicht aktualisiert."));
 if(process.env.FTB_TOPICS==='1')try{
  await extension(bot,'setMySettings',{has_topics_enabled:true,allows_users_to_create_topics:false,has_topic_sidebar:true});
 }catch{process.env.FTB_TOPICS='0';console.warn('Themenmodus nicht verfügbar. Bitte BotFather und Bot API prüfen.')}
 inlineLinks(bot);
 const stop=await startInbox({pool,bot,identity:await bot.getMe(),secret:process.env.TELEGRAM_BOT_TOKEN,controller:gateway,inline:!!process.env.FTB_SHARE_URL});
 setInterval(()=>pool.query('DELETE FROM gateway_callbacks WHERE expires_at<now()').catch(()=>console.warn('Gateway-Bereinigung fehlgeschlagen.')),3600000).unref();
 const server=gateway.app.listen(Number(process.env.PORT||3000),'0.0.0.0');process.on('SIGTERM',async()=>{await stop();server.close();await pool.end();});
}
