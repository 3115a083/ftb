import { randomBytes, createHash } from 'node:crypto';
import { db } from './db.js';
import { transact } from './transactions.js';
import { LEADS, requireThat } from './rules.js';
import { turboStats } from './statistics.js';
import { standings } from './tournament.js';
export const isGroup=chat=>['group','supergroup'].includes(chat?.type);
export const pinnedGroup=()=>String(process.env.TELEGRAM_GROUP_ID||'');
export async function groupState(chatId){
 const chat=String(chatId);if(pinnedGroup()&&pinnedGroup()!==chat)return null;
 const row=(await db.query('SELECT * FROM telegram_groups WHERE chat_id=$1',[chat])).rows[0];
 if(row?.compose_only&&pinnedGroup()!==chat)return null;
 return row||(pinnedGroup()===chat?{chat_id:chat,control_enabled:true,updates:false,pinned:true}:null);
}
export async function telegramHeading(text){
 const title=(await db.query('SELECT title FROM settings WHERE id=1')).rows[0]?.title||'FTB';
 return `[${String(title).replace(/[\r\n]/g,' ').slice(0,120)}]\n${text}`;
}
const hash=v=>createHash('sha256').update(v).digest('hex');
export const telegramName=user=>user?.username?'@'+user.username:[user?.first_name,user?.last_name].filter(Boolean).join(' ').slice(0,100)||null;
export async function rememberTelegram(user){const name=telegramName(user);if(name&&user?.id)await db.query('UPDATE staff SET display_name=$1,telegram_known=true WHERE telegram_id=$2',[name,String(user.id)]);}
export async function inviteGroup(userId,key){const token=randomBytes(18).toString('hex');await transact(userId,'group_invite',key,async(c,a)=>{requireThat(LEADS.includes(a.role),'Nur Turnierleitung.');await c.query('DELETE FROM group_invites WHERE expires_at<now() OR created_by=$1',[String(userId)]);await c.query("INSERT INTO group_invites(token_hash,created_by,expires_at) VALUES($1,$2,now()+interval '10 minutes')",[hash(token),String(userId)]);return {audit:{}};});return token;}
export async function groupStatistics(filter={}){const mode=(await db.query('SELECT mode FROM event_control WHERE id=1')).rows[0].mode;
 if(mode==='turbo'){const s=await turboStats(null,db,filter);return `${s.ranking?'🏆':'📊'} ${s.session.name}\nNur freigegebene Spiele${s.ranking?' · Mindestspiele: '+s.session.min_games:''}\n`+(s.rows.slice(0,12).map(r=>`${s.ranking?(r.place??'–')+'. ':''}${r.name}: ${r.played} Spiele · ${r.wins} Siege · ${(r.win_rate*100).toFixed(1)} %${r.historical?' inkl. Altbilanz':''}${!s.ranking||r.qualified?'':' (noch ungewertet)'}`).join('\n')||'Noch keine freigegebenen Spiele.');}
 return (await standings()).map(g=>`🏆 Gruppe ${g.group}\n${g.teams.slice(0,12).map(t=>`${t.place}. ${t.name}: ${t.wins} Siege · ${t.played} Spiele`).join('\n')}`).join('\n\n')||'Noch keine freigegebenen Ergebnisse.';
}
export async function groupMessage(bot,m){
 if(!isGroup(m.chat)||!m.from?.id)return;
 const cmd=/^\/(ftb_verbinden|ftb_trennen|statistik|updates|steuerung)(?:@\w+)?(?:\s+(.*))?$/s.exec(m.text||'');if(!cmd)return;
 const [,,args='']=cmd,chat=String(m.chat.id),user=String(m.from.id);let result;
 if(cmd[1]==='ftb_verbinden'){
  requireThat(!pinnedGroup()||pinnedGroup()===chat,'Diese Instanz ist per Compose an eine andere Gruppe gebunden.');
  const token=args.trim().split(/\s+/).at(-1);requireThat(/^[a-f0-9]{36}$/.test(token||''),'Verbindungscode im privaten Bot unter Gruppen & Updates erstellen.');
  await transact(user,'group_bound','group:'+chat+':'+m.message_id,async(c,a)=>{requireThat(LEADS.includes(a.role),'Nur Turnierleitung darf die Gruppe verbinden.');const invite=(await c.query('DELETE FROM group_invites WHERE token_hash=$1 AND created_by=$2 AND expires_at>now() RETURNING token_hash',[hash(token),user])).rows[0];requireThat(invite,'Verbindungscode ungültig oder abgelaufen.');await c.query('INSERT INTO telegram_groups(chat_id,title,enabled_by) VALUES($1,$2,$3) ON CONFLICT(chat_id) DO UPDATE SET title=EXCLUDED.title,enabled_by=EXCLUDED.enabled_by,compose_only=false',[chat,String(m.chat.title||'Gruppe').slice(0,100),user]);return {audit:{chat}};});
  await bot.deleteMessage(m.chat.id,m.message_id).catch(()=>{});await bot.sendMessage(m.chat.id,await telegramHeading('✅ Gruppe verbunden. /statistik zeigt freigegebene Ergebnisse. /steuerung an aktiviert die Spielsteuerung für berechtigte Mitglieder. /updates an aktiviert automatische Updates. /live bündelt alle Spiele in einer Nachricht. /live aus beendet die Anzeige. /ftb_trennen beendet die Verbindung.'),m.is_topic_message?{message_thread_id:m.message_thread_id}:{});return {groupBound:true};
 }
 const group=await groupState(chat);if(!group)return;
 if(cmd[1]==='statistik')return bot.sendMessage(m.chat.id,await telegramHeading((await groupStatistics()).slice(0,3900)));
 const command=cmd[1],enabled=args.trim()==='an';
 await transact(user,'group_settings','group:'+chat+':'+m.message_id,async(c,a)=>{
  requireThat(LEADS.includes(a.role),'Nur Turnierleitung darf Gruppen-Einstellungen ändern.');
  if(command==='ftb_trennen'){requireThat(pinnedGroup()!==chat,'Compose-Gruppe zuerst in der Konfiguration entfernen.');await c.query('DELETE FROM telegram_groups WHERE chat_id=$1',[chat]);result={groupUnbound:true};}
  else{
   requireThat(['an','aus'].includes(args.trim()),'/'+command+' an oder aus senden.');
   const flag=command==='steuerung'?'control_enabled':'updates';
   await c.query(`INSERT INTO telegram_groups(chat_id,title,enabled_by,control_enabled,updates) VALUES($1,$2,$3,$4,$5) ON CONFLICT(chat_id) DO UPDATE SET ${flag}=EXCLUDED.${flag}`,[chat,String(m.chat.title||'Gruppe').slice(0,100),user,command==='steuerung'?enabled:!!group.control_enabled,command==='updates'?enabled:!!group.updates]);
  }
  return {audit:{chat,command,enabled}};
 });
 const reply=result?'🔕 Gruppe getrennt.':command==='steuerung'?(enabled?'✅ Spielsteuerung aktiv. /ftb öffnet die Spielübersicht. Alle Aktionen prüfen die persönliche Rolle.':'🔒 Spielsteuerung deaktiviert.'):(enabled?'🔔 Automatische Spielupdates aktiviert.':'🔕 Automatische Updates deaktiviert.');
 await bot.sendMessage(m.chat.id,await telegramHeading(reply));return result;
}
export async function publishGroups(bot,text,{statistics=false}={}){const groups=(await db.query('SELECT chat_id FROM telegram_groups WHERE updates AND NOT live_active AND (NOT compose_only OR chat_id::text=$1)',[pinnedGroup()])).rows.filter(g=>!pinnedGroup()||String(g.chat_id)===pinnedGroup());if(!groups.length)return;const summary=statistics?'\n\n'+await groupStatistics():'';const message=await telegramHeading((text+summary).slice(0,3900));await Promise.allSettled(groups.map(g=>bot.sendMessage(g.chat_id,message)));}
