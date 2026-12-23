import {db} from './db.js';
import {categories,selected} from './notifications.js';
import {inboxStatus} from './inbox.js';
import {requireThat} from './rules.js';
import {actor} from './operations.js';

export async function settingsMenu({bot,chat,id,p,a,send,button,back}){
 requireThat(String(chat)===String(id)&&a,'Nur im privaten Chat.');
 if(p[0]==='system'){
  requireThat(a.role==='admin','Nur Administratoren.');
  const row=(await db.query(`SELECT count(*) FILTER(WHERE state IN ('sending','pending')) open_count,
    coalesce(extract(epoch from now()-min(created) FILTER(WHERE state IN ('sending','pending')))::int,0) oldest,
    count(*) FILTER(WHERE state='unknown') uncertain,count(*) FILTER(WHERE state='failed') failed,
    max(error_code) FILTER(WHERE state IN ('failed','unknown')) code,
    (SELECT count(*) FROM telegram_groups) groups_count FROM tg_outbox`)).rows[0];
  const info=await (bot.diagnostics?bot.diagnostics():inboxStatus(db)).catch(()=>null);
  const lines=['Systemstatus · Datenbank erreichbar',
   info?(bot.diagnostics?'Gateway erreichbar':'Direktbetrieb')+' · Eingang '+info.pending+' offen, '+info.oldest+' s, '+info.failed+' Fehler':'Eingang nicht erreichbar. Gateway prüfen.',
   'Versand '+row.open_count+' offen, ältester Auftrag '+row.oldest+' s',
   row.failed+' Fehler, '+row.uncertain+' unklar'+(row.code?' · '+row.code:''),
   'Unklare Zustellung vor erneutem Versand prüfen.',
   'Mini-App '+(process.env.MINI_APP_NAME?'konfiguriert':'ohne Kurzname'),
   'Topics '+(info?.topics?info.connections+' verbunden':'aus')+' · Gruppen '+row.groups_count];
  return send(chat,lines.join('\n'),[[button('Aktualisieren','system')],back('manage')]);
 }
 const [,key,value]=p;
 if(['on','off'].includes(key))await db.query('UPDATE staff SET notify_games=$2 WHERE telegram_id=$1',[id,key==='on']);
 else if(Object.hasOwn(categories,key)&&['on','off'].includes(value))
  await db.query('UPDATE staff SET notification_prefs=notification_prefs||jsonb_build_object($2::text,$3::boolean) WHERE telegram_id=$1',[id,key,value==='on']);
 const user=await actor(id),on=user.notify_games;
 const rows=[[button(on?'🔕 Alle pausieren':'🔔 Meldungen aktivieren','alerts:'+(on?'off':'on'))]];
 for(const [k,label] of Object.entries(categories)){
  const yes=selected(user.notification_prefs,k);
  rows.push([button((yes?'✅ ':'○ ')+label,'alerts:'+k+':'+(yes?'off':'on'))]);
 }
 return send(chat,on?'Persönliche Meldungen':'Alle Meldungen pausiert. Deine Auswahl bleibt gespeichert.',[...rows,back()]);
}
