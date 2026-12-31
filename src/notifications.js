import {db} from './db.js';
import {telegramError} from './telegram-api.js';
import {EventEmitter} from 'node:events';

export const changes=new EventEmitter();
export const categories={starts:'Spielstart',results:'Ergebnisse',approval:'Freigaben und Hinweise',records:'Rekorde'};
const defaults={starts:false,results:true,approval:true,records:false};
export const selected=(prefs,key)=>prefs?.[key]??defaults[key];
export async function queuePrivate(c,category,body,ids=null,match=null){
 await c.query(`INSERT INTO tg_outbox(chat,category,body,role,epoch,match_id,version)
 SELECT telegram_id,$1,$2,role,auth_epoch,$4,$5 FROM staff
 WHERE notify_games AND role<>'revoked'
 AND coalesce((notification_prefs->>$1)::boolean,$6)
 AND (CASE WHEN $3::bigint[] IS NULL THEN role IN ('admin','lead') ELSE telegram_id=ANY($3) END)`,
 [category,body.slice(0,3500),ids?.filter(Boolean).map(String)??null,match?.id,match?.version,defaults[category]]);
}
export async function queueGame(c,m,action){
 const final=m.status==='finished',category=final?'results':['start','resume'].includes(action)?'starts':'approval';
 const label={start:'▶ Spiel gestartet',resume:'▶ Spiel fortgesetzt',report:'Ergebnisfreigabe benötigt',approve:'✅ Ergebnis freigegeben',return:'Korrektur erforderlich',problem:'⚠️ Problem gemeldet',assign:'Neue Spielzuweisung',helper:'Neue Spielzuweisung',move:'Spiel verlegt',fix:'Ergebnis korrigiert'}[action];
 if(!label)return;
 const side=s=>m.roster.filter(r=>r.side===s).map(r=>r.name).join(', ').slice(0,450);
 const title=side('A')+' gegen '+side('B');
 const body=(final&&action==='report'?'✅ Ergebnis':label)+' · #'+m.id+'\n'+title+(m.field_name?'\nFeld: '+m.field_name:'')+(m.winning_side&&action!=='return'?'\nGewonnen: '+side(m.winning_side):'');
 if(category==='approval'){
  const ids=['assign','helper'].includes(action)?[m.helper_id]:action==='move'?[m.helper_id,m.coordinator_id]:action==='return'?[m.helper_id,m.reporter_id]:null;
  return queuePrivate(c,category,body+(['problem','return'].includes(action)?'\n'+m.reason:''),ids,m);
 }
 const members=(await c.query(`SELECT telegram_id FROM staff WHERE person_id IN
 (SELECT person_id FROM match_roster WHERE match_id=$1) OR telegram_id=ANY($2::bigint[])`,
 [m.id,[m.helper_id,m.reporter_id,m.coordinator_id].filter(Boolean)])).rows.map(x=>x.telegram_id);
 await queuePrivate(c,category,body,members,m);
 await c.query(`INSERT INTO tg_outbox(chat,category,body,binding,match_id,version)
 SELECT chat_id,$1,$2,binding_id,$3,$4 FROM telegram_groups WHERE updates AND NOT live_active`,[category,body,m.id,m.version]);
 // A new daily participation record requires a strictly higher number than on any other day this year.
 if(final&&m.session_id&&action!=='fix'){
  const record=await c.query(`WITH counts AS (SELECT played_on,count(*) AS n FROM match_ops
   WHERE session_id IS NOT NULL AND status='finished' AND played_on>=date_trunc('year',$1::date)::date
   AND played_on<(date_trunc('year',$1::date)+interval '1 year')::date GROUP BY played_on)
   SELECT n FROM counts WHERE played_on=$1::date AND n>=3 AND n>coalesce((SELECT max(n) FROM counts WHERE played_on<>$1::date),0)`,[m.played_on]);
  if(record.rowCount)await queuePrivate(c,'records','🏆 Aktivster Spieltag des Jahres · '+record.rows[0].n+' Spiele',members,m);
 }
}
export async function deliverOne(bot,c=db){
 const job=(await c.query(`WITH next AS (
 SELECT o.id FROM tg_outbox o WHERE state='pending' AND due<=now() AND NOT EXISTS
 (SELECT 1 FROM tg_outbox b WHERE b.chat=o.chat AND b.id<o.id AND b.state IN ('pending','sending'))
 ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE tg_outbox SET state='sending',attempts=attempts+1,due=now()+interval '2 minutes'
 WHERE id IN (SELECT id FROM next) RETURNING *`)).rows[0];
 if(!job)return false;
 let state='cancelled',reason=null,message=null,wait=0,started=false;
 try{
  const {telegramHeading,groupState,groupStatistics}=await import('./groups.js');
  const group=Number(job.chat)<0;
  const target=group?await groupState(job.chat):(await c.query("SELECT * FROM staff WHERE telegram_id=$1 AND role<>'revoked'",[job.chat])).rows[0];
  const permitted=group?target?.updates&&!target.live_active&&target.binding_id===job.binding:target?.role===job.role&&target?.auth_epoch===job.epoch&&target?.notify_games&&selected(target.notification_prefs,job.category);
  const valid=!job.match_id||(await c.query(`SELECT 1 FROM match_ops WHERE id=$1 AND
   (session_id IS NOT NULL)=(SELECT mode='turbo' FROM event_control WHERE id=1) AND
   CASE WHEN $2='starts' THEN status='live' WHEN $2 IN ('results','records') THEN status='finished' AND version=$3
   ELSE version=$3 END`,[job.match_id,job.category,job.version])).rowCount;
  if(permitted&&valid&&Date.now()-new Date(job.created).getTime()<86400000){
   const text=await telegramHeading(job.body+(group&&job.category==='results'?'\n\n'+await groupStatistics():''));
   started=true;
   const result=await bot.sendMessage(String(job.chat),text,{disable_notification:false});
   message=result?.message_id;state=message?'sent':'unknown';
  }
 }catch(e){
  const {telegramStatus:status,retryAfter}=telegramError(e);
  reason=status?'TG_'+status:started?'NO_REPLY':'DB';
  if(!started||status===429||status>=500){
   state=job.attempts<5?'pending':'failed';
   wait=Math.max(retryAfter,2**job.attempts)+Math.random();
  }else state=status>=400?'failed':'unknown';
 }
 await c.query(`UPDATE tg_outbox SET state=$2,error_code=$3,message_id=$4,
 due=now()+$5::float*interval '1 second',body=CASE WHEN $2='pending' THEN body ELSE '' END WHERE id=$1 AND state='sending'`,
 [job.id,state,reason,message,wait]);
 return true;
}
export function startDelivery(bot){
 let timer,active=false,dirty=false,closed=false;
 async function drain(){
  if(closed)return;
  if(active){dirty=true;return}
  clearTimeout(timer);active=true;
  let delay=60000;
  try{
   await db.query("UPDATE tg_outbox SET state='unknown',body='',error_code='INTERRUPTED' WHERE state='sending' AND due<now()");
   while(!closed&&await deliverOne(bot)){}
   const next=(await db.query("SELECT min(due) AS due FROM tg_outbox WHERE state='pending'")).rows[0].due;
   if(next)delay=Math.min(60000,Math.max(1000,+new Date(next)-Date.now()));
  }catch{console.warn('Versand vorübergehend blockiert.')}
  finally{active=false;if(!closed)timer=setTimeout(drain,dirty?0:delay).unref();dirty=false}
 }
 changes.on('send',drain);void drain();
 const cleanup=async()=>{try{
  await db.query("DELETE FROM mini_used WHERE expires_at<now()");
  await db.query("DELETE FROM bot_drafts WHERE expires_at<now()");
  await db.query("DELETE FROM tg_receipts WHERE completed<now()-interval '7 days'");
  await db.query("DELETE FROM tg_outbox WHERE state NOT IN ('sending','pending') AND created<now()-interval '7 days'");
 }catch{console.warn('Bereinigung wird wiederholt.')}};
 const maintenance=setInterval(cleanup,3600000).unref();void cleanup();
 return ()=>{closed=true;clearTimeout(timer);clearInterval(maintenance);changes.off('send',drain)};
}
