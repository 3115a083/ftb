import {createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as delay} from 'node:timers/promises';

const context=new AsyncLocalStorage();
export const currentUpdate=()=>context.getStore();
export function codec(secret){
 const key=hkdfSync('sha256',secret,'FTB','telegram-inbox-v1',32);
 return {
  seal(value,id){
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(Buffer.from(id));
   const data=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
   return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64');
  },
  open(value,id){
   const raw=Buffer.from(value,'base64'),cipher=createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
   cipher.setAAD(Buffer.from(id));cipher.setAuthTag(raw.subarray(12,28));
   return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString());
  }
 };
}
export async function initInbox(pool){
 await pool.query(`
 CREATE TABLE IF NOT EXISTS tg_cursor(bot bigint PRIMARY KEY,next_id bigint NOT NULL,updated timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS tg_inbox(
 bot bigint NOT NULL,uid bigint NOT NULL,lane bigint NOT NULL,payload text,target text,
 created timestamptz NOT NULL DEFAULT now(),due timestamptz NOT NULL DEFAULT now(),
 attempts int NOT NULL DEFAULT 0,lease uuid,failure text,PRIMARY KEY(bot,uid));
 CREATE INDEX IF NOT EXISTS tg_pending ON tg_inbox(bot,lane,uid) WHERE payload IS NOT NULL;`);
}
function minimal(u){
 const m=u.message||u.callback_query?.message;
 const user=(u.callback_query||u.inline_query||m)?.from;
 if(!Number.isSafeInteger(user?.id)||user.id<=0||user.is_bot)return;
 const from={id:user.id,username:user.username,first_name:user.first_name,last_name:user.last_name};
 if(u.inline_query)return {lane:user.id,type:'inline',data:{id:u.inline_query.id,from}};
 if(!Number.isSafeInteger(m?.chat?.id)||!['private','group','supergroup'].includes(m.chat.type))return;
 if(u.message&&(m.sender_chat||m.chat.id<0&&!/^\/(ftb|live|statistik|updates|steuerung|spiele|abbrechen)/.test(m.text||'')))return;
 const chat={id:m.chat.id,type:m.chat.type,title:m.chat.title},lane=chat.id;
 const base={chat,message_id:m.message_id,message_thread_id:m.message_thread_id,is_topic_message:m.is_topic_message};
 if(u.callback_query)return {lane,type:'callback',data:{id:u.callback_query.id,from,message:base,data:u.callback_query.data}};
 const file=m.document||m.photo?.at(-1);
 const media=file?{file_id:file.file_id,file_size:file.file_size,mime_type:file.mime_type}:null;
 return {lane,type:'message',data:{...base,from,text:m.text,entities:m.entities,photo:m.photo?[media]:undefined,document:m.document?media:undefined,forum_topic_created:!!m.forum_topic_created,forum_topic_edited:!!m.forum_topic_edited}};
}
export async function acceptBatch(client,bot,updates,box){
 if(!updates.length)return;
 await client.query('BEGIN');
 try{
  let next=0;const rows=[];
  for(const u of updates){
   if(!Number.isSafeInteger(u.update_id)||u.update_id<0)throw Error('Ungültige Update-ID');
   next=Math.max(next,u.update_id+1);
   const item=minimal(u);if(!item)continue;
   rows.push({uid:u.update_id,lane:item.lane,payload:box.seal(item,bot+':'+u.update_id)});
  }
  if(rows.length)await client.query(`INSERT INTO tg_inbox(bot,uid,lane,payload)
   SELECT $1,uid,lane,payload FROM jsonb_to_recordset($2::jsonb) AS x(uid bigint,lane bigint,payload text)
   ON CONFLICT DO NOTHING`,[bot,JSON.stringify(rows)]);
  await client.query('INSERT INTO tg_cursor(bot,next_id) VALUES($1,$2) ON CONFLICT(bot) DO UPDATE SET next_id=excluded.next_id,updated=now()',[bot,next]);
  await client.query('COMMIT');return next;
 }catch(e){await client.query('ROLLBACK');throw e}
}
export async function bindTarget(target){
 const item=currentUpdate();if(!item)return;
 const result=await item.pool.query('UPDATE tg_inbox SET target=$1 WHERE bot=$2 AND uid=$3 AND lease=$4 AND (target IS NULL OR target=$1)',[target,...item.keys]);
 if(!result.rowCount)throw Object.assign(Error('Geändertes Ziel'),{terminal:true});
}
export async function processOne(pool,bot,box,dispatch){
 const lease=randomUUID();
 const job=(await pool.query(`WITH pick AS (
 SELECT i.uid FROM tg_inbox i WHERE i.bot=$1 AND i.payload IS NOT NULL AND i.due<=now()
 AND NOT EXISTS(SELECT 1 FROM tg_inbox x WHERE x.bot=i.bot AND x.lane=i.lane AND x.payload IS NOT NULL AND x.uid<i.uid)
 ORDER BY i.uid LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE tg_inbox SET due=now()+interval '3 minutes',lease=$2,attempts=attempts+1
 WHERE bot=$1 AND uid IN (SELECT uid FROM pick) RETURNING *`,[bot,lease])).rows[0];
 if(!job)return false;
 const keys=[bot,job.uid,lease],id=bot+':'+job.uid;
 let failure=null,retry=0;
 try{
  if(job.attempts>6||Date.now()-new Date(job.created).getTime()>86400000)throw {terminal:true};
  const item=box.open(job.payload,id);
  await context.run({keys,pool,id,target:job.target},()=>dispatch(item.type,item.data));
 }catch(e){
  const status=e.response?.status||e.response?.body?.error_code;
  failure=e.terminal?'CONTEXT':status===429?'LIMIT':status===403?'DENIED':'DELIVERY';
  if(!e.terminal&&job.attempts<6&&(!status||status===429||status>=500))
   retry=Math.max(2**job.attempts+Math.random(),Number(e.response?.body?.parameters?.retry_after)||0);
 }
 await pool.query(`UPDATE tg_inbox SET payload=CASE WHEN $4::float>0 THEN payload END,
 due=now()+$4::float*interval '1 second',failure=$5,lease=NULL WHERE bot=$1 AND uid=$2 AND lease=$3`,[...keys,retry,failure]);
 if(failure&&!retry)console.warn('Telegram-Auftrag beendet:',failure);
 return true;
}
export async function inboxStatus(pool){
 const r=await pool.query(`SELECT count(*) FILTER(WHERE payload IS NOT NULL)::int pending,
 count(*) FILTER(WHERE failure IS NOT NULL AND payload IS NULL)::int failed,
 coalesce(extract(epoch from now()-min(created) FILTER(WHERE payload IS NOT NULL))::int,0) oldest FROM tg_inbox`);
 return r.rows[0];
}
export async function startInbox({pool,bot,identity,secret,controller,inline=false}){
 const id=String(identity.id),box=codec(secret);
 await initInbox(pool);
 let stopped=false,leader=false,active=0,timer;
 const tasks=new Set();
 const dispatch=async(type,data)=>{
  if(type==='inline')return bot.emit('inline_query',data);
  return type==='callback'?controller.onCallback(data):controller.onMessage(data);
 };
 async function schedule(){
  try{
   const next=(await pool.query('SELECT min(due) due FROM tg_inbox WHERE bot=$1 AND payload IS NOT NULL',[id])).rows[0].due;
   if(next&&!active&&!stopped&&leader)timer=setTimeout(wake,Math.max(1000,+new Date(next)-Date.now()));
  }catch{if(!stopped&&leader)timer=setTimeout(wake,5000)}
 }
 function wake(){
  if(stopped||!leader)return;
  clearTimeout(timer);
  while(active<3){
   active++;
   const task=(async()=>{while(!stopped&&leader&&await processOne(pool,id,box,dispatch)){} })()
    .catch(()=>console.warn('Telegram-Eingang vorübergehend blockiert.'))
    .finally(()=>{active--;tasks.delete(task);if(!active&&!stopped&&leader)void schedule()});
   tasks.add(task);
  }
 }
 async function polling(){
  let pause=1000;
  while(!stopped){
   let client;
   try{
    client=await pool.connect();
    client.once('error',()=>{leader=false});
    leader=(await client.query('SELECT pg_try_advisory_lock($1::bigint) ok',[id])).rows[0].ok;
    if(!leader)throw Error('Standby');
    let offset=Number((await client.query("SELECT next_id FROM tg_cursor WHERE bot=$1 AND updated>now()-interval '6 days'",[id])).rows[0]?.next_id||0);
    let clean=0;
    wake();
    while(!stopped&&leader){
     if(Date.now()>clean){
      await client.query("DELETE FROM tg_inbox WHERE payload IS NULL AND created<now()-interval '7 days'");
      clean=Date.now()+3600000;
     }
     const updates=await bot.getUpdates({offset,timeout:15,limit:50,allowed_updates:['message','callback_query',...(inline?['inline_query']:[])]});
     if(!leader)break;
     if(updates.length){
      offset=await acceptBatch(client,id,updates,box);
      wake();
     }else if((await client.query('SELECT 1 FROM tg_inbox WHERE bot=$1 AND payload IS NOT NULL AND due<=now() LIMIT 1',[id])).rowCount)wake();
     pause=1000;
    }
   }catch(e){
    const status=e.response?.status||e.response?.body?.error_code;
    if(!stopped)console.warn('Telegram-Empfang pausiert',status||'DB/Verbindung/Standby');
    pause=Math.max(Math.min(pause*2,60000),1000*(Number(e.response?.body?.parameters?.retry_after)||0));
   }finally{leader=false;client?.release(true)}
   if(!stopped)await delay(pause+Math.random()*500);
  }
 }
 void polling().catch(()=>console.error('Telegram-Empfang gestoppt.'));
 return async()=>{stopped=true;clearTimeout(timer);await Promise.allSettled([...tasks])};
}
