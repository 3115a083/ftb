import {appButton,liveCard,listenLive} from './live.js';
import {importMenu} from './history.js';
import {matchPins,pinActive} from './match-pins.js';
import {buttonLabel,messageLabel} from './bot-labels.js';
import {imageBytes} from './media.js';
import {dayMenu} from './day-menu.js';
import {levels,joinTeam} from './matchday.js';
import { groupMessage, inviteGroup, rememberTelegram, groupStatistics, publishGroups, isGroup, groupState, telegramHeading } from './groups.js';
import { parseImport } from './imports.js';
import { parseDate, displayDate } from './dates.js';
import { remoteBot } from './bot-transport.js';
import { siteConfig, configureSite, saveSiteAccount } from './site-control.js';
import { mcpConsent, revokeMcp } from './mcp-consent.js';
import { confirmWebLogin } from './site-auth.js';
import TelegramBot from 'node-telegram-bot-api';
import { randomBytes } from 'node:crypto';
import { db } from './db.js';
import { actor, listMatches, getMatch, matchAction, setup, createTurbo, closeField, suggestions, metricAction, metricValues, repairPreview, repairResult, isInMatch, canCancelMatch, canRecoverMatch, RECOVERY_DAYS } from './operations.js';
import { approveAdmission, rejectAdmission, changeRole, requestAdmission, setEventPassword } from './auth.js';
import { LEADS, LABELS, BUSY, METRICS, requireThat, cleanName } from './rules.js';
import { savePage, telegramToHtml } from './page-settings.js';
import { COMMON_COLORS } from './colors.js';
import { qualificationPlan, standings } from './tournament.js';
import { turboStats, statisticsCsv } from './statistics.js';
import { statisticsPdf, rulesPdf, tournamentPdf } from './pdf.js';

const button=(text,data)=>({text:buttonLabel(text,data),callback_data:data});
const kb=rows=>({reply_markup:{inline_keyboard:rows}});
const back=(data='home',text=data==='home'?'Übersicht':'Zurück')=>[button(text,data)];
const num=s=>{requireThat(/^\d+$/.test(String(s))&&Number.isSafeInteger(Number(s)),'Ungültige Nummer.');return Number(s);};
const lead=a=>requireThat(LEADS.includes(a?.role),'Nur die Turnierleitung darf das.');
const sideName=(m,side)=>m.roster.filter(x=>x.side===side).map(x=>x.name).join(', ');
const title=m=>`${sideName(m,'A')} gegen ${sideName(m,'B')}`;
const pagination=(prefix,page,total)=>[...(page>0?[[button('Vorherige',prefix+':'+(page-1))]]:[]),...((page+1)*8<total?[[button('Weitere',prefix+':'+(page+1))]]:[])];
const clipped=s=>String(s).length>45?String(s).slice(0,42)+'...':String(s);
const privateMessage=m=>m?.chat?.type==='private'&&m.from?.id;
const groupChat=chat=>String(chat).startsWith('-');
const groupAction=data=>/^(?:home|abort|noop|overview|annual|list:(?:mine|active|pending|planned|finished|cancelled|all):\d+|match:\d+|subject:\d+:\d+|zeros:\d+:\d+|metric:.*|winner:\d+|report(?:_preview)?:.*|approve:.*|do:(?:start|pause|resume):.*|problem:\d+|fields|(?:field|field_confirm|field_do|suggest|assign|move|pickhelper|helper|assign_check|assign_do|move_do|more|lock|coordinator|cancel|recover|correct|return|classic_guests):.*|form:.*|day:(?:live|past|history|detail:\d+|play:.*|again:\d+|correct:\d+))$/.test(data);
const draftKey=(id,chat=id)=>groupChat(chat)?String(chat)+':'+id:String(id);

// All callbacks and form submissions re-check authorization against the database.
// Drafts expire and cannot be saved using a button from an older dialog.
export function createBotController(bot,{username}={}){
 const drafts=new Map(),queues=new Map(),pending=new Map(),outputs=new Map(),pins=matchPins(bot,username);
 const send=async(chat,text,rows=[])=>{
  if(groupChat(chat))return telegramHeading(messageLabel(text)).then(body=>bot.sendMessage(chat,body,kb(rows.map(row=>row.filter(b=>groupAction(b.callback_data))).filter(row=>row.length))));
  if(bot.mini)return bot.sendMessage(chat,await telegramHeading(messageLabel(text)),kb(rows));
  const chatKey=String(chat),previous=outputs.get(chatKey)||Promise.resolve();
  const task=previous.catch(()=>{}).then(async()=>{
   const old=(await db.query('SELECT message_id FROM bot_ui_messages WHERE chat_id=$1',[chatKey])).rows[0];
   // Delete the prior navigation only after its replacement was delivered and saved.
   const result=await bot.sendMessage(chat,await telegramHeading(messageLabel(text)),kb(rows));
   if(Number.isSafeInteger(result?.message_id)&&result.message_id>0){
    await db.query('INSERT INTO bot_ui_messages(chat_id,message_id) VALUES($1,$2) ON CONFLICT(chat_id) DO UPDATE SET message_id=EXCLUDED.message_id',[chatKey,result.message_id]);
    if(old&&String(old.message_id)!==String(result.message_id))await bot.deleteMessage(chat,Number(old.message_id)).catch(()=>{});
   }
   return result;
  });
  outputs.set(chatKey,task);const release=()=>{if(outputs.get(chatKey)===task)outputs.delete(chatKey);};void task.then(release,release);return task;
 };
 const draftFor=(id,chat=id)=>{const key=draftKey(id,chat),f=drafts.get(key);if(f&&f.expires>Date.now())return f;drafts.delete(key);return null;};
 async function notify(text,ids=null){
  const targets=(await db.query("SELECT telegram_id FROM staff WHERE role<>'revoked' AND notify_games AND (CASE WHEN $1::bigint[] IS NULL THEN role IN ('admin','lead') ELSE telegram_id=ANY($1) END)",[ids?ids.filter(Boolean).map(String):null])).rows;
  await Promise.allSettled(targets.map(x=>send(String(x.telegram_id),text,[back('home','Übersicht öffnen')])));
 }
 async function home(chat,id){
  const a=await actor(id);
  if(!a)return send(chat,'FTB: Melde dich mit dem Veranstaltungspasswort an. Die Turnierleitung muss deinen Zugang anschließend freigeben.',[[button('Als Helfer anmelden','join')]]);
  const config=await siteConfig(),matches=(await listMatches()).filter(m=>config.mode==='turbo'?m.session_id:m.game_id),own=matches.filter(m=>isInMatch(a,m));
  if(!bot.mini&&!groupChat(chat)&&bot.ensureTopic)await bot.ensureTopic(chat,(await db.query('SELECT title FROM settings WHERE id=1')).rows[0].title||'FTB',LEADS.includes(a.role)).catch(()=>{});
  const shortcuts=own.filter(pinActive).map(m=>[button('📌 '+clipped(title(m)),`match:${m.id}`)]);
  await pins.refresh(own,id).catch(()=>{});
  if(groupChat(chat)){
   const pending=matches.filter(m=>m.status==='pending').length;
   const rows=[...(config.mode==='turbo'?[[button('▶ Jetzt spielen','day:live'),button('📝 Spiel nachtragen','day:past')],[button('Spieltage','day:history'),button('Jahresrangliste','annual')]]:[]),[button('Meine Spiele','list:mine:0'),button('Spielbetrieb','list:active:0')],[button('Spielplan','list:all:0'),...(config.mode==='classic'&&LEADS.includes(a.role)?[button('Spielfelder','fields')]:[])],...(LEADS.includes(a.role)&&pending?[[button('Freigaben ('+pending+')','list:pending:0')]]:[])];
   if(process.env.MINI_APP_NAME)return bot.sendMessage(chat,await telegramHeading('🎮 Spielsteuerung'),kb([...appButton(username),...shortcuts,...rows]));
   return send(chat,'🎮 Spielsteuerung · '+(a.person_name||a.display_name)+'\nJeder Klick prüft die eigene Rolle. Einstellungen und Einladungen im privaten Bot.',[...shortcuts,...rows]);
  }
  const rows=[];
  if(!bot.mini&&process.env.MINI_APP_NAME)rows.push([{text:'📱 App öffnen',web_app:{url:new URL('/app',process.env.SITE_URL).href}}]);
  let text=`FTB · ${config.mode==='turbo'?'Turbo':'Teamturnier'} · ${a.person_name||a.display_name}\nRolle: ${{admin:'Administration',lead:'Turnierleitung',helper:'Helfer'}[a.role]}\n${own.filter(m=>BUSY.includes(m.status)).length} eigene aktive Begegnungen`;
  if(config.mode==='turbo'){
    const active=matches.filter(m=>BUSY.includes(m.status));
    if(active.length)rows.push([button('Laufende Spiele ('+active.length+')','list:active:0')]);
    rows.push([button('▶ Jetzt spielen','day:live'),button('📝 Spiel nachtragen','day:past')],[button('Spieltage','day:history'),button('Jahresrangliste','annual')],[button('Meine Spiele','list:mine:0'),button('Spieler & Team','team_menu')]);
  }else{
    rows.push([button('Meine Spiele','list:mine:0'),button('Spielplan & Tabellen','overview')]);
    if(LEADS.includes(a.role))rows.push([button('Spielbetrieb','list:active:0'),button('Spielfelder','fields')]);
  }
  if(LEADS.includes(a.role)){
    const count=matches.filter(m=>m.status==='pending').length;
    if(count){text+=`\n${count} Ergebnisfreigaben offen`;rows.unshift([button(`Freigaben (${count})`,'list:pending:0')]);}
    rows.push([button('Zugänge & Einstellungen','manage'),button('Hilfe','help')]);
  }else rows.push([button('Hilfe','help')]);
  if(bot.mini)rows.push([button(a.notify_games?'🔔 Spielmeldungen ausschalten':'🔕 Spielmeldungen einschalten',a.notify_games?'alerts:off':'alerts:on')]);
  return send(chat,text,[...shortcuts,...rows]);
 }
 async function ask(chat,id,spec){
  const a=await actor(id);if(spec.role==='lead')lead(a);else if(spec.role==='admin')requireThat(a?.role==='admin','Nur Administratoren.');
  for(const [user,old] of drafts)if(old.expires<=Date.now())drafts.delete(user);
  requireThat(drafts.has(draftKey(id,chat))||drafts.size<1000,'Zu viele offene Dialoge. Bitte später versuchen.');
  const f={...spec,step:0,values:{...(spec.initial||{})},nonce:randomBytes(5).toString('hex'),expires:Date.now()+900000};drafts.set(draftKey(id,chat),f);return prompt(chat,id);
 }
 async function prompt(chat,id){
  const f=draftFor(id,chat);requireThat(f,'Dialog abgelaufen. Bitte neu öffnen.');
  const groupActor=groupChat(chat)?await actor(id):null;
  const owner=groupActor?'Dialog für '+(groupActor.person_name||groupActor.display_name||id)+'\n':'';
  if(f.step>=f.fields.length){
   const swap=f.values.sideA&&f.values.sideB&&!f.values.values&&!f.values.winner?[[button('⇄ Seiten tauschen',`form:swap:${f.nonce}`)]]:[];
   const lines=await Promise.all(f.fields.filter(x=>!x.secret).map(async x=>{const choices=typeof x.choices==='function'?await x.choices(f.values):x.choices;const label=v=>choices?.find(c=>c.value===v)?.label??v;const value=f.values[x.key];return x.label+': '+(value==null||value===''?'Nicht angegeben':x.type==='photo'?'Bild hochgeladen':x.type==='rules'?`${value.parts.length} Textteile`:Array.isArray(value)?value.map(label).join(', '):label(value));}));
   return send(chat,`${owner}${f.title}\n\n${f.summary?await f.summary(f.values):lines.join('\n')}\n\nNoch nicht gespeichert.`,[...swap,[button(f.saveLabel||'Speichern',`form:save:${f.nonce}`)],[...(f.fields.length?[button('Zurück',`form:back:${f.nonce}`)]:[]),button('Verwerfen',`form:cancel:${f.nonce}`)]]);
  }
  const field=f.fields[f.step],choices=typeof field.choices==='function'?await field.choices(f.values):field.choices;
  const helpText=field.help||({metrics:'Wähle, welche Werte während des Spiels gezählt werden können. Fehlende Werte bleiben unbekannt und werden nicht als null gewertet.',tiebreakers:'Diese Werte entscheiden bei gleicher Siegquote in deiner Auswahlreihenfolge. Nur aktivierte Metriken stehen zur Wahl.',minGames:'Erst ab dieser Anzahl freigegebener Spiele im gewählten Zeitraum erscheint eine Person gewertet in der Rangliste.',coordinatorId:'Diese Person zählt gemeinsame Runden und Gastwerte. Andere Beteiligte melden ihre eigenen Werte. Die Leitung gibt das Ergebnis frei.',playedOn:'Der Spieltag bestimmt Jahr und Zeitraum der Statistik. Leer bedeutet heute in der Veranstaltungszeitzone.',guestA:'Gäste gehören nur zu dieser Begegnung und erhalten keine dauerhaften Profile. Ihre Werte werden gemeinsam ausgewiesen.',guestB:'Gäste gehören nur zu dieser Begegnung und erhalten keine dauerhaften Profile. Ihre Werte werden gemeinsam ausgewiesen.',methods:'Kombiniere beliebige Anmeldearten. Ohne Auswahl bleibt die Website öffentlich. Website-Konten verleihen keine Bot-Verwaltungsrechte.'})[field.key];
  const rows=[];if(helpText)rows.push([button(f.helpStep===f.step?'? Erklärung schließen':'? Erklärung',`form:help:${f.nonce}`)]);
  if(choices)for(const [offset,x] of choices.slice((f.page||0)*8,bot.mini?undefined:(f.page||0)*8+8).entries()){const index=(f.page||0)*8+offset;const selected=field.type==='multi'&&(f.values[field.key]||[]).includes(x.value);rows.push([button((selected?'✅ ':'')+x.label,`form:pick:${f.nonce}:${index}`)]);}
  if(choices&&!bot.mini)rows.push(...pagination('form:page:'+f.nonce,f.page||0,choices.length));
  if(field.type==='multi')rows.push([button('Auswahl übernehmen',`form:next:${f.nonce}`)]);
  if(field.type==='rules')rows.push([button('Regelwerk übernehmen',`form:next:${f.nonce}`)]);
  if(f.values[field.key]!=null&&!choices)rows.push([button('Vorbelegung übernehmen',`form:keep:${f.nonce}`)]);
  if(field.optional)rows.push([button(field.type==='photo'?'Kein Logo / Logo entfernen':'Überspringen',`form:skip:${f.nonce}`)]);
  rows.push([...(f.step>0?[button('Zurück',`form:back:${f.nonce}`)]:[]),button('Abbrechen',`form:cancel:${f.nonce}`)]);
  return send(chat,`${owner}${f.title}\nSchritt ${f.step+1}/${f.fields.length}: ${field.dynamic?field.dynamic(f.values):field.label}${field.hint?'\n'+field.hint:''}${groupChat(chat)&&!choices?'\nText mit /ftb_eingabe <Text> senden.':''}${f.helpStep===f.step&&helpText?'\n\n'+helpText:''}`,rows);
 }
 async function accept(chat,id,message){
  const f=draftFor(id,chat);if(!f)return send(chat,'Keine Eingabe erwartet. Öffne eine Aktion über /start.',[back()]);
  const a=await actor(id);if(f.role==='lead')lead(a);if(f.role==='admin')requireThat(a?.role==='admin','Keine Berechtigung.');
  const field=f.fields[f.step];requireThat(field,'Bitte Speichern oder Verwerfen wählen.');
  let value=message.text||'';
  if(field.secret){await bot.deleteMessage(chat,message.message_id).catch(()=>{});drafts.delete(draftKey(id,chat));return f.submit({...f.values,[field.key]:value},`msg:${chat}:${message.message_id}`);}
  if(field.type==='photo'){
   const photo=message.document||message.photo?.at(-1);requireThat(photo&&Number.isFinite(photo.file_size)&&photo.file_size>0&&photo.file_size<=2000000,'Bitte PNG oder JPEG mit höchstens 2 MB als Datei senden. Transparenz bleibt bei PNG-Dateien erhalten.');
   if(message.document)requireThat(['image/png','image/jpeg'].includes(photo.mime_type),'Bitte eine PNG- oder JPEG-Datei senden.');
   const data=bot.mini&&message.miniImage?Buffer.from(message.miniImage,'base64'):bot.downloadImage?Buffer.from(await bot.downloadImage(photo.file_id),'base64'):await imageBytes(bot,photo.file_id);const png=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));const jpeg=data[0]===0xff&&data[1]===0xd8&&data[2]===0xff;
   requireThat(png||jpeg,'Datei ist kein PNG- oder JPEG-Bild.');if(message.document)requireThat(photo.mime_type===(png?'image/png':'image/jpeg'),'Dateityp und Bildinhalt passen nicht zusammen.');value='data:image/'+(png?'png':'jpeg')+';base64,'+data.toString('base64');
  }else if(field.type==='rules'){
   requireThat(message.text,'Bitte Text senden.');const current=f.values[field.key]||{parts:[],html:[]};
   requireThat(current.parts.join('\n\n').length+value.length<=60000,'Regelwerk ist zu lang.');current.parts.push(value);current.html.push(telegramToHtml(value,message.entities));f.values[field.key]=current;return send(chat,`Regelteil ${current.parts.length} übernommen. Weitere Nachricht senden oder übernehmen.`,[[button('Regelwerk übernehmen',`form:next:${f.nonce}`)],[button('Verwerfen',`form:cancel:${f.nonce}`)]]);
  }else {requireThat(!field.choices,'Bitte einen Button auswählen.');if(field.parse)value=field.parse(value);else if(!field.optional)value=cleanName(value,field.max||500);else requireThat(value.length<=(field.max||500),'Eingabe zu lang.');}
  f.values[field.key]=value;f.step++;f.page=0;f.expires=Date.now()+900000;return prompt(chat,id);
 }
 async function formCallback(chat,id,parts,key){
  const [,action,nonce,index]=parts,f=draftFor(id,chat);requireThat(f&&f.nonce===nonce,'Veralteter Dialog. Bitte neu öffnen.');
  if(action==='help'){f.helpStep=f.helpStep===f.step?-1:f.step;return prompt(chat,id);}
  if(action==='continue')return prompt(chat,id);
  if(action==='cancel'||(action==='back'&&f.step===0)){drafts.delete(draftKey(id,chat));return f.cancelTo?callback({id:key,from:{id},message:{chat:{id:chat,type:groupChat(chat)?'supergroup':'private'}},data:f.cancelTo}):home(chat,id);}
  if(action==='page'){f.page=num(index);return prompt(chat,id);}
  if(action==='back'){f.page=0;f.step--;f.helpStep=-1;return prompt(chat,id);}
  const field=f.fields[f.step];
  if(action==='swap'&&f.step===f.fields.length&&f.values.sideA&&f.values.sideB&&!f.values.values&&!f.values.winner){
   for(const prefix of ['side','guest'])[f.values[prefix+'A'],f.values[prefix+'B']]=[f.values[prefix+'B'],f.values[prefix+'A']];
   return prompt(chat,id);
  }
  if(action==='save'){
   requireThat(f.step===f.fields.length,'Dialog ist noch nicht vollständig.');const a=await actor(id);if(f.role==='lead')lead(a);if(f.role==='admin')requireThat(a?.role==='admin','Keine Berechtigung.');
   const result=await f.submit(f.values,key);drafts.delete(draftKey(id,chat));return result;
  }
  requireThat(field,'Dialog bereits abgeschlossen.');
  if(action==='keep'){requireThat(f.values[field.key]!=null,'Keine Vorbelegung.');f.step++;f.page=0;return prompt(chat,id);}
  if(action==='pick'){
   const choices=typeof field.choices==='function'?await field.choices(f.values):field.choices;const selected=choices?.[num(index)];requireThat(selected,'Auswahl nicht mehr verfügbar.');
   if(field.type==='multi'){const values=f.values[field.key]||[];f.values[field.key]=values.includes(selected.value)?values.filter(x=>x!==selected.value):[...values,selected.value];return prompt(chat,id);}
   f.values[field.key]=selected.value;f.step++;f.page=0;
  }else if(action==='skip'){requireThat(field.optional,'Pflichtfeld.');f.values[field.key]=null;if(field.key==='players'){f.values.sideA=[];f.values.sideB=[];}f.step++;f.page=0;}
  else if(action==='next'){if(field.key==='sideA')f.values.sideB=(f.values.sideB||[]).filter(id=>!(f.values.sideA||[]).includes(id));if(field.key==='players'){const selected=[...(f.values.players||[])];for(let i=selected.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[selected[i],selected[j]]=[selected[j],selected[i]];}f.values.sideA=selected.slice(0,Math.ceil(selected.length/2));f.values.sideB=selected.slice(Math.ceil(selected.length/2));}if(field.key==='metrics')f.values.tiebreakers=(f.values.tiebreakers||[]).filter(x=>(f.values.metrics||[]).includes(x));requireThat(['multi','rules'].includes(field.type),'Ungültiger Schritt.');if(field.type==='multi')requireThat(field.optional||(f.values[field.key]||[]).length,'Mindestens eine Person auswählen.');if(field.type==='rules')requireThat(f.values[field.key]?.parts.length,'Regeltext fehlt.');f.step++;f.page=0;}
  return prompt(chat,id);
 }
 async function showList(chat,id,filter='active',page=0){
  const a=await actor(id);requireThat(a,'Keine Berechtigung.');const config=await siteConfig(),all=(await listMatches()).filter(m=>filter==='other'?(config.mode==='turbo'?m.game_id:m.session_id):config.mode==='turbo'?m.session_id:m.game_id);
  const matches=all.filter(m=>filter==='mine'?isInMatch(a,m):['active','other'].includes(filter)?BUSY.includes(m.status):filter==='pending'?m.status==='pending':filter==='planned'?m.status==='planned':filter==='finished'?m.status==='finished':filter==='cancelled'?m.status==='cancelled':true);
  const offset=page*8,rows=matches.slice(offset,offset+8).map(m=>[button(`${LABELS[m.status]} · ${clipped(title(m))}`,`match:${m.id}`)]);
  if(page>0)rows.push([button('Vorherige',`list:${filter}:${page-1}`)]);if(offset+8<matches.length)rows.push([button('Weitere',`list:${filter}:${page+1}`)]);
  rows.push([button('Meine','list:mine:0'),button('Laufend','list:active:0')],[button('Offen','list:planned:0'),button('Abgeschlossen','list:finished:0')],[button('Abgebrochen','list:cancelled:0')],back());
  return send(chat,`${{mine:'Meine Spiele',active:'Spielbetrieb',pending:'Ergebnisfreigaben',planned:'Noch nicht zugewiesen',finished:'Abgeschlossene Spiele',cancelled:'Abgebrochene Spiele'}[filter]||'Spielplan'}\n${matches.length} Begegnungen`,rows);
 }
 async function showMatch(chat,id,matchId,subjectId=null,messageId=null){
  const a=await actor(id);requireThat(a,'Keine Berechtigung.');const m=await getMatch(matchId),isLead=LEADS.includes(a.role),controller=!!m.profile||isLead||String(m.helper_id)===String(id),participant=m.session_id&&m.roster.some(r=>r.person_id&&r.person_id===a.person_id);
  const values=await metricValues(m.id),config=(await db.query(m.session_id?'SELECT metrics FROM turbo_sessions WHERE id=$1':'SELECT metrics FROM event_control WHERE id=$1',[m.session_id||1])).rows[0];
  if(!messageId||bot.mini&&!subjectId)await pins.reconcile(m.id).catch(()=>{});
  const scoring=m.profile!=='simple'&&['live','correction'].includes(m.status);
  const subjects=scoring?m.roster.filter(r=>m.profile||isLead||(String(m.helper_id)===String(id)&&!participant)||(m.session_id&&r.person_id&&r.person_id===a.person_id)||(r.guest_name&&String(m.coordinator_id)===String(id))):[];
  const selected=subjects.find(x=>x.id===Number(subjectId));
  const active=['live','paused','correction'].includes(m.status);
  let text=`${m.profile?displayDate(m.played_on)+' · '+levels[m.profile]:(m.field_name||'Kein Feld')} · ${LABELS[m.status]}\n${title(m)}\nRunde ${m.current_round}`;
  if(!m.profile)text+='\nBetreuung: '+(m.helper_name||'Noch nicht zugewiesen');
  if(m.winning_side&&m.status!=='cancelled')text+='\nSieger: '+sideName(m,m.winning_side);
  if(m.reason)text+='\nHinweis: '+m.reason;
  if(m.status==='cancelled'&&m.cancelled_at)text+='\nAbgebrochen: '+displayDate(String(new Date(m.cancelled_at).toISOString()).slice(0,10))+' · Wiederherstellung innerhalb '+RECOVERY_DAYS+' Tagen.';
  if(selected){text+='\n\n'+selected.name+'\n'+config.metrics.map(k=>METRICS[k].label+': '+(values.find(v=>v.subject_id===selected.id&&v.metric===k)?.total??'–')).join(' · ');}
  else if(!active&&m.status!=='cancelled')for(const r of m.roster){const vals=values.filter(x=>x.subject_id===r.id);if(vals.length)text+='\n'+r.name+': '+vals.map(x=>METRICS[x.metric].label+' '+x.total).join(', ');}
  const rows=[];
  const sides=['A','B'].map(side=>m.roster.filter(r=>r.side===side));
  if(active||m.status==='assigned'){
   rows.push([button('Gruppe A','noop'),button('Gruppe B','noop')]);
   for(let i=0;i<Math.max(...sides.map(x=>x.length));i++)rows.push(sides.map(side=>{
    const r=side[i];if(!r)return button('·','noop');
    const allowed=subjects.some(x=>x.id===r.id);
    return button((selected?.id===r.id?'✓ ':'')+r.name,allowed?`subject:${m.id}:${r.id}`:'noop');
   }));
  }
  if(selected){
   const empty=config.metrics.includes('empty_round'),marked=values.some(v=>v.subject_id===selected.id&&v.metric==='empty_round');
   rows.push([button('👤 '+selected.name,'noop'),...(empty?[button(marked?'Leer zurücknehmen':'Leer melden',`metric:${m.id}:${selected.id}:empty_round:${marked?'clear':'add'}`)]:[])]);
   for(const k of config.metrics.filter(k=>k!=='empty_round'))rows.push([button(METRICS[k].label+' +1',`metric:${m.id}:${selected.id}:${k}:add`),button('-1',`metric:${m.id}:${selected.id}:${k}:minus`)]);
   if(config.metrics.some(k=>k!=='empty_round'&&!values.some(v=>v.subject_id===selected.id&&v.metric===k)))rows.push([button('0 erfassen',`zeros:${m.id}:${selected.id}`)]);
  }
  if(scoring&&m.status==='live'&&(m.profile||isLead||String(m.coordinator_id)===String(id)||(String(m.helper_id)===String(id)&&!participant)))rows.push([button('Runde weiter',`metric:${m.id}:${selected?.id||0}:round:add`),...(m.current_round>1?[button('Runde zurück',`metric:${m.id}:${selected?.id||0}:round:minus`)]:[])]);
  if(m.profile&&m.status==='finished')rows.push([button(m.recorded_later?'Weitere Runde':'Revanche','day:again:'+m.id),button('Korrigieren','day:correct:'+m.id)]);
  if(m.session_id&&isLead&&!m.profile)rows.push([button('Besetzung als Vorlage',`turbo_repeat:${m.id}`)]);
  if(m.game_id&&['planned','assigned'].includes(m.status)&&isLead)rows.push([button('Gäste für dieses Spiel',`classic_guests:${m.id}`)]);
  if(m.status==='planned'&&isLead)rows.push([button('Feld & Helfer zuweisen',`assign:${m.id}`)]);
  const actions=[];
  if(m.status==='assigned'&&controller)actions.push(button('Spiel starten',`do:start:${m.id}:${m.version}`));
  if(m.status==='live'&&controller)actions.push(button('Pausieren',`do:pause:${m.id}:${m.version}`));
  if(m.status==='paused'&&controller)actions.push(button('Fortsetzen',`do:resume:${m.id}:${m.version}`));
  if(!['finished','cancelled'].includes(m.status)&&canCancelMatch(a,m))actions.push(button('Spiel abbrechen',`cancel:${m.id}`));
  if(actions.length)rows.push(actions);
  if(active&&(controller||participant))rows.push([button('Problem melden',`problem:${m.id}`),button('Gewinner melden',`winner:${m.id}`)]);
  if(m.status==='pending'&&isLead)rows.push([button('Ergebnis freigeben',`approve:${m.id}:${m.version}`)],[button('Gewinner korrigieren',`correct:${m.id}`),button('Zurückgeben',`return:${m.id}:${m.version}`)]);
  if(m.status==='finished'&&isLead&&!m.profile)rows.push([button('Ergebnis reparieren',`repair:${m.id}`)]);
  if(canRecoverMatch(a,m))rows.push([button('Spiel wiederherstellen',`recover:${m.id}`)]);
  if(!m.profile&&isLead&&BUSY.includes(m.status))rows.push([button('Weitere Aktionen',`more:${m.id}`)]);
  rows.push(back());
  if(messageId&&bot.editMessageText){try{return await bot.editMessageText(await telegramHeading(messageLabel(text)),{chat_id:chat,message_id:messageId,...kb(groupChat(chat)?rows.map(r=>r.filter(b=>groupAction(b.callback_data))).filter(r=>r.length):rows)});}catch(e){if(String(e.response?.body?.description||'').includes('message is not modified'))return;}}
  return send(chat,text,rows);
 }
 async function overview(chat,id){requireThat(await actor(id),'Keine Berechtigung.');if((await siteConfig()).mode==='turbo')return send(chat,'Du kannst fortlaufende Spiele ohne Finalspiel erfassen. Neue Begegnungen können jederzeit in einer offenen Sitzung zusammengestellt werden.',[[button('Jahresrangliste','annual'),button('Sitzungen','sessions')],[button('Spielplan','list:all:0')],back()]);const tables=await standings();return send(chat,tables.map(g=>`Gruppe ${g.group}\n${g.teams.map(t=>`${t.disqualified?'DQ':t.place+'.'} ${t.name}: ${t.wins} Siege, ${t.losses} Niederlagen${t.tie_unresolved?' · Gleichstand':''}`).join('\n')}`).join('\n\n')||'Noch keine Gruppen.',[[button('Spielplan','list:all:0'),button('Turbo-Statistik','sessions')],back()]);}
 async function page(chat,id){lead(await actor(id));return send(chat,'Website gestalten',[[button('Ersteinrichtung','p:onboarding')],[button('Titel','p:title'),button('Beschreibung','p:description')],[button('Farben','p:branding'),button('Seitenlogo','p:logo')],[button('Laufbanner setzen','p:ticker'),button('Banner aus','p:banner_off')],[button('Regelwerk','p:rules'),button('Regelwerk-PDF','export:rules:0')],[button('Sponsoren','sponsors')],back('manage')]);}
 async function fields(chat,id){lead(await actor(id));const rows=(await db.query('SELECT * FROM fields ORDER BY id')).rows;return send(chat,'Spielfelder', [...rows.map(x=>[button(`${x.name} · ${x.closed?'geschlossen':'geöffnet'}`,`field:${x.id}`)]),[button('Feld hinzufügen','field_add')],back()]);}
 async function manage(chat,id){const a=await actor(id);lead(a);const config=await siteConfig();return send(chat,'Zugänge & Einstellungen',[[button('Website gestalten','page'),button(config.mode==='turbo'?'Sitzungen':'Turnier','tournament')],...(config.mode==='turbo'&&a.role==='admin'?[[button('Importentwürfe','imports')]]:[]),...(a.role==='admin'?[[button('Instanz & Website-Zugang','webconfig')]]:[]),[button('Beitrittsanfragen','admissions'),button('Personen & Rollen','staff')],[button('Teilnehmer & Teams','participants'),button('Spielfelder','fields')],[button('Gruppen & Updates','groupsettings')],[button('Veranstaltungspasswort','password')],[button('Änderungsverlauf','audit:0'),button('Testdaten','demo')],back()]);}
 async function tournament(chat,id){lead(await actor(id));if((await siteConfig()).mode==='turbo')return callback({id:'turbo-menu',from:{id},message:{chat:{id:chat,type:'private'}},data:'sessions'});return send(chat,'Turnier verwalten',[[button('Teams','teams'),button('Gruppen & Spielplan','groups')],[button('K.-o.-Phase','knockout'),button('Finalmodus','p:final_mode')],[button('Wertung & Metriken','classic_metrics')],[button('Turnier-PDF','export:tournament:0')],back('manage')]);}
 const finish=async(chat,id,text='Gespeichert.')=>{await pins.refresh([]).catch(()=>{});return send(chat,text,[back()]);};
 const simple=(chat,id,title,fields,submit,extra={})=>ask(chat,id,{title,fields,role:'lead',submit:async(v,k)=>{await submit(v,k);return extra.completion?undefined:finish(chat,id);},...extra});
 const peopleChoices=async()=> (await db.query("SELECT p.id,p.name FROM people p WHERE p.active ORDER BY name,p.id")).rows.map(x=>({label:x.name,value:x.id}));
 const guestList=v=>v?String(v).split(',').map(x=>cleanName(x)).filter(Boolean):[];
 async function websiteSettings(chat,id,p,a){
  requireThat(a?.role==='admin','Nur Administratoren.');const config=await siteConfig();
  const save=(v,k)=>configureSite(id,{...v,version:config.site_version},k);
  if(p[0]==='webconfig')return send(chat,`Instanz: ${config.mode==='turbo'?'Turbo':'Teamturnier'}\nZeitzone: ${config.timezone}\nWebsite: ${config.site_methods.join(', ')||'öffentlich'}\nMindestspiele Jahreswertung: ${config.turbo_min_games}`,[[button('Modus wählen','wc:mode'),button('Zeitzone','wc:timezone')],[button('Anmeldearten kombinieren','wc:methods')],...(config.mode==='turbo'?[[button('Öffentliche Bereiche','wc:sections')]]:[]),[button('Seitenpasswort ändern','wc:password')],[button('Website-Benutzer','webusers')],[button('Mindestspiele Jahreswertung','wc:minGames')],[button('Tiebreaker Jahreswertung','wc:ties')],[button('Alle Website-Sitzungen widerrufen','wc:revoke')],[button('Andere Spiele abschließen','list:other:0')],back('manage')]);
  if(p[0]==='webusers'){const users=(await db.query("SELECT id,coalesce(username,'Telegram-Konto '||id) username,active FROM site_accounts ORDER BY id")).rows;const page=num(p[1]||0);return send(chat,'Website-Zugänge vergeben keine Verwaltungsrechte.',[...users.slice(page*8,page*8+8).map(u=>[button(u.username+(u.active?' · aktiv':' · gesperrt'),`webuser:${u.id}:${u.active?'off':'on'}`)]),...pagination('webusers',page,users.length),[button('Passwortkonto anlegen / ändern','wc:account'),button('Telegram-ID freigeben','wc:telegram')],back('webconfig')]);}
  if(p[0]==='webuser')return simple(chat,id,'Website-Zugang ändern',[],(v,k)=>saveSiteAccount(id,{id:num(p[1]),active:p[2]==='on'},k),{role:'admin',summary:async()=>`Konto ${(await db.query('SELECT username FROM site_accounts WHERE id=$1',[num(p[1])])).rows[0]?.username||'Unbekannt'} ${p[2]==='on'?'aktivieren':'sperren und Sitzungen widerrufen'}.`});
  if(p[1]==='mode')return simple(chat,id,'Instanzmodus wählen',[{key:'mode',label:'Modus',choices:[{label:'Teamturnier',value:'classic'},{label:'Turbo',value:'turbo'}]}],save,{role:'admin',summary:v=>`Website und Bot zeigen ${v.mode==='turbo'?'Turbo':'Teamturnier'}. Ein Wechsel ist nur ohne laufende oder zugewiesene Spiele möglich. Bestehende Daten bleiben erhalten.`});
  if(p[1]==='timezone')return simple(chat,id,'Zeitzone',[{key:'timezone',label:'IANA-Zeitzone, z. B. Europe/Berlin'}],save,{role:'admin'});
  if(p[1]==='sections'){
    requireThat(config.site_methods.length,'Zuerst eine Anmeldeart aktivieren. Ohne Anmeldung sind alle Inhalte öffentlich.');
    return simple(chat,id,'Öffentliche Bereiche',[{key:'sections',label:'Ohne Anmeldung sichtbar. Leer = alles geschützt. Spiele und Downloads enthalten Namen und Einzelwerte.',type:'multi',optional:true,choices:[{value:'ranking',label:'Jahresrangliste mit Namen'},{value:'matches',label:'Live, Spielplan und Begegnungen'},{value:'people',label:'Personen und Werte'},{value:'exports',label:'PDF und CSV mit Einzelwerten'},{value:'rules',label:'Regelwerk'}]}],save,{role:'admin',initial:{sections:config.public_sections}});
  }
  if(p[1]==='methods')return simple(chat,id,'Website-Zugang',[{key:'methods',label:'Anmeldearten, leer = öffentlich',type:'multi',optional:true,choices:[{label:'Gemeinsames Seitenpasswort',value:'password'},{label:'Benutzername und Passwort',value:'account'},{label:'Telegram mit Browser-Bestätigung',value:'telegram'}]}],save,{role:'admin',initial:{methods:config.site_methods},summary:v=>`Zugang: ${(v.methods||[]).join(', ')||'Öffentlich ohne Anmeldung'}. Bei geänderten Anmeldearten werden alle bisherigen Browser-Sitzungen widerrufen. PDF und CSV erhalten denselben Zugangsschutz.`});
  if(p[1]==='password')return ask(chat,id,{role:'admin',title:'Seitenpasswort ändern',fields:[{key:'password',label:'12 bis 200 Zeichen, Nachricht wird gelöscht. Getrennt vom Helferpasswort.',secret:true}],submit:async(v,k)=>{await save(v,k);return finish(chat,id,'Seitenpasswort geändert. Browser-Sitzungen widerrufen. Anmeldeart bei Bedarf aktivieren.');}});
  if(p[1]==='ties')return simple(chat,id,'Tiebreaker Jahreswertung',[{key:'tiebreakers',label:'Metriken in Reihenfolge auswählen. Leer = nur Siegquote.',type:'multi',optional:true,choices:Object.entries(METRICS).map(([value,m])=>({label:m.label,value}))}],save,{role:'admin',initial:{tiebreakers:config.turbo_tiebreakers}});
  if(p[1]==='minGames')return simple(chat,id,'Jahreswertung',[{key:'minGames',label:'Mindestspiele im gewählten Zeitraum: 1 bis 1000',parse:num}],save,{role:'admin'});
  if(p[1]==='revoke')return simple(chat,id,'Website-Sitzungen widerrufen',[],(v,k)=>save({...v,revokeSessions:true},k),{role:'admin',summary:()=> 'Alle Besucher müssen sich erneut anmelden.'});
  if(p[1]==='account'||p[1]==='telegram')return ask(chat,id,{role:'admin',title:'Website-Zugang',fields:[{key:'username',label:'Benutzername: a-z, 0-9, Punkt, Bindestrich, Unterstrich'},...(p[1]==='telegram'?[{key:'telegramId',label:'Numerische Telegram-ID'}]:[{key:'password',label:'Neues Passwort: 12 bis 200 Zeichen. Nachricht wird gelöscht.',secret:true}])],submit:async(v,k)=>{await saveSiteAccount(id,v,k);return finish(chat,id,'Website-Zugang gespeichert. Die passende Anmeldeart muss aktiviert sein.');}});
 }
 async function callback(q){
  const m=q.message,id=q.from.id,chat=m?.chat?.id,group=isGroup(m?.chat);
  if(!group&&!privateMessage({...m,from:q.from}))return;
  if(group){
   const state=await groupState(chat);
   if(!state?.control_enabled||!await actor(id)||!groupAction(q.data||'')){await bot.answerCallbackQuery(q.id,{text:'Keine Berechtigung oder nur im privaten Bot möglich.'}).catch(()=>{});return;}
   if((q.data||'').startsWith('form:')&&!draftFor(id,chat)){await bot.answerCallbackQuery(q.id,{text:'Dieser Dialog gehört einer anderen Person oder ist abgelaufen.'}).catch(()=>{});return;}
  }
  const data=q.data||'';
  if(data==='noop'){await bot.answerCallbackQuery(q.id).catch(()=>{});return;}
  if(!data.startsWith('metric:'))await bot.answerCallbackQuery(q.id).catch(()=>{});
  if(data.startsWith('ml:')){await mcpConsent(data.slice(3),id,true);return send(chat,'MCP-Zugriff bestätigt. Kehre zum Browser zurück.');}
  if(data.startsWith('wl:')){await confirmWebLogin(data.slice(3),id,true);return send(chat,'Website-Anmeldung bestätigt. Kehre zum Browser zurück.');}
  requireThat(Buffer.byteLength(data)<=64,'Ungültige Aktion.');const p=data.split(':'),a=await actor(id);
  if(p[0]==='acceptTeam'){await joinTeam(q.from,p[1]);return home(chat,id);}
  if(p[0]==='join')return ask(chat,id,{title:'Als Helfer anmelden',fields:[{key:'password',label:'Veranstaltungspasswort als private Nachricht senden.',secret:true}],submit:async v=>{const ok=await requestAdmission(q.from,v.password);if(ok)await notify(`Neue Beitrittsanfrage: ${q.from.first_name||'Helfer'}. Bitte Person prüfen und freigeben.`);return send(chat,ok?'Anfrage übermittelt. Die Turnierleitung muss dich persönlich freigeben.':'Anmeldung nicht möglich. Bitte später erneut versuchen.',[back()]);}});
  if(p[0]==='abort'){drafts.delete(draftKey(id,chat));return home(chat,id);}
  if(p[0]==='form')return formCallback(chat,id,p,'callback:'+q.id);
  if(p[0]==='home'&&!a)return home(chat,id);
  requireThat(a,'Bitte zuerst anmelden.');
  if(draftFor(id,chat))drafts.delete(draftKey(id,chat));
  if(p[0]==='home')return home(chat,id);
  if(p[0]==='team_menu'){requireThat((await siteConfig()).mode==='turbo','Nur für Teamspiele.');return send(chat,'Spieler & Team',[[button('Spieler hinzufügen','day:person')],...(a.role==='admin'?[[button('Teammitglied einladen','day:invite'),button('Link widerrufen','day:revoke')]]:[]),back()]);}
  if(p[0]==='imports')return importMenu({chat,id,p,a,send,button,back,key:'callback:'+q.id});
  if(p[0]==='day'){requireThat((await siteConfig()).mode==='turbo','Nur für Teamspiele.');return dayMenu({mini:bot.mini,chat,id,p,a,send,ask,button,back,username,key:'callback:'+q.id,peopleChoices,showMatch,guestList});}
  if(p[0]==='alerts'&&!group){
   await db.query("UPDATE staff SET notify_games=$2 WHERE telegram_id=$1 AND role<>'revoked'",[String(id),p[1]==='on']);
   return home(chat,id);
  }
  if(p[0]==='help')return send(chat,'Bedienung: /start öffnet die Übersicht. /spiele zeigt deine Begegnungen. /abbrechen verwirft einen Eingabedialog. Schnellaktionen zählen einzelne Werte. Erst Leitungsfreigaben veröffentlichen Ergebnisse. Gäste gelten nur für die jeweilige Turbo-Begegnung.',[back()]);
  if(p[0]==='list')return showList(chat,id,p[1],num(p[2]));
  if(p[0]==='match'||p[0]==='pinmatch')return showMatch(chat,id,num(p[1]));
  if(p[0]==='subject')return showMatch(chat,id,num(p[1]),num(p[2]),m.message_id);
  if(p[0]==='overview')return overview(chat,id);
  if(p[0]==='page')return page(chat,id);
  if(p[0]==='manage')return manage(chat,id);
  if(p[0]==='webconfig'||p[0]==='wc'||p[0]==='webusers'||p[0]==='webuser')return websiteSettings(chat,id,p,a);
  if(p[0]==='tournament')return tournament(chat,id);
  if(p[0]==='zeros'){
   const mid=num(p[1]),sid=num(p[2]),x=await getMatch(mid),cfg=(await db.query(x.session_id?'SELECT metrics FROM turbo_sessions WHERE id=$1':'SELECT metrics FROM event_control WHERE id=$1',[x.session_id||1])).rows[0],values=await metricValues(mid);
   return send(chat,'Welcher Wert wurde tatsächlich mit 0 erfasst?', [...cfg.metrics.filter(k=>k!=='empty_round'&&!values.some(v=>v.subject_id===sid&&v.metric===k)).map(k=>[button(METRICS[k].label+' = 0',`metric:${mid}:${sid}:${k}:zero`)]),[button('Zurück',`subject:${mid}:${sid}`)]]);
  }
  if(p[0]==='metric'){
   try{await metricAction(id,num(p[1]),num(p[2]),p[3],p[4],'callback:'+q.id);}
   catch(e){await bot.answerCallbackQuery(q.id,{text:e.code?'Aktion fehlgeschlagen.':String(e.message).slice(0,180)}).catch(()=>{});return;}
   await bot.answerCallbackQuery(q.id).catch(()=>{});return showMatch(chat,id,num(p[1]),num(p[2]),m.message_id);
  }
  if(p[0]==='winner'){
   const x=await getMatch(num(p[1]));return send(chat,'Gewinner auswählen:\n'+title(x),[[button(clipped(sideName(x,'A')),`report_preview:${x.id}:A:${x.version}`)],[button(clipped(sideName(x,'B')),`report_preview:${x.id}:B:${x.version}`)],back(`match:${x.id}`)]);
  }
  if(p[0]==='report_preview'){
   const x=await getMatch(num(p[1]));requireThat(x.version===num(p[3]),'Spiel wurde inzwischen geändert.');return send(chat,`Gewinner: ${sideName(x,p[2])}\nVerlierer: ${sideName(x,p[2]==='A'?'B':'A')}\n${x.profile?'Direkt für das Team speichern.':'Alle erfassten Werte werden zur Prüfung eingereicht.'} Fehlende Werte bleiben ausdrücklich nicht erfasst.`,[[button(x.profile?'Ergebnis speichern':'Meldung absenden',`report:${x.id}:${p[2]}:${x.version}`)],back(`match:${x.id}`)]);
  }
  if(p[0]==='report'){
   await matchAction(id,num(p[1]),'report',{side:p[2],version:num(p[3])},'callback:'+q.id);const x=await getMatch(num(p[1]));if(x.profile)return showMatch(chat,id,x.id);await notify(`Ergebnisfreigabe benötigt: ${title(x)}\nFeld: ${x.field_name}\nGemeldeter Gewinner: ${sideName(x,x.winning_side)}`);return showMatch(chat,id,x.id);
  }
  if(p[0]==='approve'){
   await matchAction(id,num(p[1]),'approve',{version:num(p[2])},'callback:'+q.id);const x=await getMatch(num(p[1]));await notify(`Ergebnis freigegeben: ${title(x)}\nGewinner: ${sideName(x,x.winning_side)}`,[x.reporter_id,x.helper_id]);await publishGroups(bot,'✅ Ergebnis freigegeben: '+title(x)+'\nGewonnen: '+sideName(x,x.winning_side),{statistics:true});return showMatch(chat,id,x.id);
  }
  if(p[0]==='correct'||p[0]==='return'){
   lead(a);const x=await getMatch(num(p[1]));const correct=p[0]==='correct';return simple(chat,id,correct?'Gewinner korrigieren und freigeben':'Meldung zurückgeben',[
    ...(correct?[{key:'side',label:'Tatsächlicher Gewinner',choices:['A','B'].map(s=>({label:sideName(x,s),value:s}))}]:[]),{key:'reason',label:'Begründung',max:500}],async(v,k)=>{await matchAction(id,x.id,correct?'approve':'return',{...v,version:x.version},k);await notify(`${correct?'Ergebnis korrigiert und freigegeben':'Korrektur erforderlich'}: ${title(x)}\n${v.reason}`,[x.reporter_id,x.helper_id]);if(correct){const approved=await getMatch(x.id);await publishGroups(bot,'✅ Ergebnis korrigiert und freigegeben: '+title(approved)+'\nGewonnen: '+sideName(approved,approved.winning_side),{statistics:true});}});
  }
  if(p[0]==='do'){
   const action=p[1],mid=num(p[2]),version=num(p[3]);
   if(action==='pause'){await matchAction(id,mid,'pause',{version,reason:'Pausiert'},'callback:'+q.id);return showMatch(chat,id,mid);}
   requireThat(['start','resume'].includes(action),'Ungültige Spielaktion.');await matchAction(id,mid,action,{version},'callback:'+q.id);await publishGroups(bot,(action==='start'?'▶ Spiel gestartet: ':'▶ Spiel fortgesetzt: ')+title(await getMatch(mid)));return showMatch(chat,id,mid);
  }
  if(p[0]==='problem')return simple(chat,id,'Problem melden',[{key:'reason',label:'Problem beschreiben',max:500}],async(v,k)=>{await matchAction(id,num(p[1]),'problem',v,k);await notify(`Problem bei ${title(await getMatch(num(p[1])))}:\n${v.reason}`);},{role:null});
  if(p[0]==='more'){
   lead(a);const x=await getMatch(num(p[1]));return send(chat,'Weitere Aktionen: '+title(x),[[button('Feld wechseln',`move:${x.id}`),button('Helfer wechseln',`helper:${x.id}`)],[button('Fortsetzung sperren',`lock:${x.id}:${x.version}`)],[button('Rundenzähler festlegen',`coordinator:${x.id}`)],back(`match:${x.id}`)]);
  }
  if(p[0]==='lock'){await matchAction(id,num(p[1]),'lock_resume',{version:num(p[2])},'callback:'+q.id);return showMatch(chat,id,num(p[1]));}
  if(p[0]==='cancel'||p[0]==='recover'){
   const x=await getMatch(num(p[1])),recover=p[0]==='recover';requireThat(recover?canRecoverMatch(a,x):canCancelMatch(a,x),'Keine Berechtigung oder Wiederherstellungsfrist abgelaufen.');
   return ask(chat,id,{role:null,title:recover?'Spiel wiederherstellen?':'Spiel wirklich abbrechen?',fields:[],cancelTo:'match:'+x.id,saveLabel:recover?'Wiederherstellen bestätigen':'Abbruch bestätigen',summary:()=>title(x)+'\n'+(recover?'Erfasste Werte bleiben erhalten. Ein zuvor laufendes Spiel wird pausiert wiederhergestellt.':'Das Spiel zählt nicht für die Statistik. Die Werte bleiben erhalten und das Spiel ist '+RECOVERY_DAYS+' Tage wiederherstellbar.'),submit:async(v,k)=>{await matchAction(id,x.id,recover?'recover':'cancel',{version:x.version},k);return showMatch(chat,id,x.id);}});
  }
  if(p[0]==='repair'){
   lead(a);const preview=await repairPreview(num(p[1]));return simple(chat,id,'Ergebnisreparatur',[{key:'side',label:'Richtiger Gewinner',choices:['A','B'].map(s=>({label:sideName(preview.match,s),value:s}))},{key:'reason',label:'Begründung'}],(v,k)=>repairResult(id,preview.match.id,{...v,token:preview.token},k),{saveLabel:'Korrigieren und genannte Folgespiele annullieren',summary:async v=>`Neuer Gewinner: ${sideName(preview.match,v.side)}\nGrund: ${v.reason}\nBetroffene Folgespiele werden annulliert, ihre bisherigen Werte bleiben im Verlauf erhalten:\n${preview.affected.map(x=>`Spiel ${x.id}: ${x.home_name} gegen ${x.away_name} · ${x.round_label} · ${LABELS[x.status]}${x.winner_name?' · bisheriger Gewinner: '+x.winner_name:''}`).join('\n')||'Keine Folgespiele betroffen.'}\nGruppenänderung: K.-o.-Phase danach erneut planen.`});
  }
  if(p[0]==='fields')return fields(chat,id);
  if(p[0]==='field_rename')return simple(chat,id,'Feld umbenennen',[{key:'name',label:'Neuer Feldname',max:80}],(v,k)=>setup(id,'field_rename',{...v,id:num(p[1])},k));
  if(p[0]==='field_add')return simple(chat,id,'Spielfeld hinzufügen',[{key:'name',label:'Feldname',max:80}],(v,k)=>setup(id,'field_add',v,k));
  if(p[0]==='field'){
   lead(a);const f=(await db.query('SELECT * FROM fields WHERE id=$1',[num(p[1])])).rows[0];requireThat(f,'Feld fehlt.');return send(chat,`${f.name}: ${f.closed?'geschlossen':'geöffnet'}`,f.closed?[[button('Feld wieder öffnen',`field_do:${f.id}:open`)],back('fields')]:[[button('Nächstes Spiel vorschlagen',`suggest:${f.id}`)],[button('Nach aktuellem Spiel schließen',`field_confirm:${f.id}:finish`)],[button('Jetzt schließen und Spiel pausieren',`field_confirm:${f.id}:pause`)],[button('Feld umbenennen',`field_rename:${f.id}`)],back('fields')]);
  }
  if(p[0]==='field_confirm'){lead(a);return send(chat,'Feld schließen? Zugewiesene und laufende Spiele bleiben erhalten. Bei sofortiger Schließung wird ein laufendes Spiel pausiert. Über die Spielkarte kann es anschließend verlegt werden.',[[button('Schließung bestätigen',`field_do:${num(p[1])}:${p[2]}`)],back(`field:${num(p[1])}`)]);}
  if(p[0]==='field_do'){await closeField(id,num(p[1]),p[2],'callback:'+q.id);await notify(`Feldstatus geändert: Feld ${p[1]}, ${p[2]}`);return fields(chat,id);}
  if(p[0]==='suggest'){
   lead(a);const items=await suggestions(num(p[1]));return send(chat,'Spielvorschläge. Letzte freigegebene Spielenden helfen bei der Pausenentscheidung.\n'+items.slice(0,6).map(x=>`${title(x)}\n${x.lastPlayed.map(t=>t.name+': '+(t.at?new Date(t.at).toLocaleTimeString('de-DE',{timeZone:'Europe/Paris',hour:'2-digit',minute:'2-digit'}):'noch kein Spiel')).join(' · ')}`).join('\n\n'),[...items.slice(0,6).map(x=>[button(clipped(title(x)),`pickhelper:${x.id}:${p[1]}`)]),[button('Alle offenen Spiele','list:planned:0')],back('fields')]);
  }
  if(p[0]==='assign'||p[0]==='move'){
   lead(a);const fs=(await db.query('SELECT * FROM fields WHERE NOT closed ORDER BY id')).rows;
   return send(chat,'Freies Zielfeld wählen. Belegte Felder werden beim Bestätigen zusätzlich geprüft.',[...fs.map(f=>[button(f.name,p[0]==='assign'?`pickhelper:${p[1]}:${f.id}`:`move_do:${p[1]}:${f.id}`)]),back(`match:${p[1]}`)]);
  }
  if(p[0]==='pickhelper'||p[0]==='helper'){
   lead(a);const x=await getMatch(num(p[1])),users=(await db.query("SELECT s.*,p.team_id,p.name person_name FROM staff s LEFT JOIN people p ON p.id=s.person_id WHERE s.role<>'revoked' ORDER BY coalesce(p.name,s.display_name)")).rows;
   const filtered=users.filter(u=>!(x.game_id&&u.team_id&&x.roster.some(r=>r.team_id===u.team_id)));
   const pageIndex=num(p[3]||0),fieldId=p[0]==='helper'?0:num(p[2]);
   return send(chat,'Betreuung auswählen. Eigene Teambegegnungen sind ausgeschlossen.',[...filtered.slice(pageIndex*8,pageIndex*8+8).map(u=>[button(u.person_name||u.display_name,`assign_check:${x.id}:${fieldId}:${u.telegram_id}:${x.version}`)]),...pagination(`pickhelper:${x.id}:${fieldId}`,pageIndex,filtered.length),back(`match:${x.id}`)]);
  }
  if(p[0]==='assign_check'){
   lead(a);const [mid,fid,uid,ver]=[num(p[1]),num(p[2]),p[3],num(p[4])];const h=await actor(uid);requireThat(h,'Helfer fehlt.');const helperTeam=h.person_id?(await db.query('SELECT team_id FROM people WHERE id=$1',[h.person_id])).rows[0]?.team_id:null;const matches=await listMatches();const conflicts=matches.filter(x=>x.id!==mid&&BUSY.includes(x.status)&&(String(x.helper_id)===String(uid)||x.roster.some(r=>r.person_id&&r.person_id===h.person_id)||(helperTeam&&x.game_id&&x.roster.some(r=>r.team_id===helperTeam))));
   return send(chat,`${h.person_name||h.display_name} zuweisen?\n${conflicts.length?'Achtung: Weitere aktive Begegnungen/Aufgaben prüfen:\n'+conflicts.map(x=>title(x)).join('\n'):'Keine weiteren eigenen aktiven Aufgaben.'}`,[[button('Zuweisung bestätigen',`assign_do:${mid}:${fid}:${uid}:${ver}`)],back(`match:${mid}`)]);
  }
  if(p[0]==='assign_do'){
   const mid=num(p[1]),fid=num(p[2]);await matchAction(id,mid,fid?'assign':'helper',{fieldId:fid,helperId:p[3],version:num(p[4])},'callback:'+q.id);await notify(`Neue Spielzuweisung: ${title(await getMatch(mid))}`,[p[3]]);return showMatch(chat,id,mid);
  }
  if(p[0]==='move_do'){await matchAction(id,num(p[1]),'move',{fieldId:num(p[2])},'callback:'+q.id);const x=await getMatch(num(p[1]));await notify(`Spiel verlegt auf ${x.field_name}: ${title(x)}`,[x.helper_id,x.coordinator_id]);return showMatch(chat,id,x.id);}
  if(p[0]==='coordinator'){
   lead(a);const x=await getMatch(num(p[1])),users=(await db.query('SELECT s.telegram_id,p.name person_name,s.person_id FROM staff s JOIN people p ON p.id=s.person_id WHERE s.person_id=ANY($1::int[]) AND s.role<>\'revoked\'',[x.roster.filter(r=>r.person_id).map(r=>r.person_id)])).rows;
   return simple(chat,id,'Rundenzähler wählen',[{key:'userId',label:'Beteiligte Person',choices:users.map(u=>({label:u.person_name,value:u.telegram_id}))}],(v,k)=>matchAction(id,x.id,'coordinator',v,k));
  }
  if(p[0]==='annual'){const stats=await turboStats(null);return send(chat,`${stats.session.name}\nMindestspiele: ${stats.session.min_games}\n${stats.rows.map(r=>`${r.place??'–'} ${r.name}: ${r.played} Spiele, ${r.wins} Siege`).join('\n')}`,[[button('Zeitraum / Export','period:gesamt')],back('sessions')]);}
  if(p[0]==='period'){return ask(chat,id,{title:'Statistikzeitraum',fields:[{key:'year',label:'Jahr (z. B. 2026) oder all',parse:v=>{requireThat(v==='all'||/^\d{4}$/.test(v),'Jahr oder all eingeben.');return v;}},{key:'day',label:'Optionaler Spieltag DD.MM.YY',optional:true,parse:parseDate},{key:'format',label:'Dateiformat',choices:[{label:'PDF',value:'pdf'},{label:'CSV',value:'csv'}]}],submit:async v=>{const stats=await turboStats(p[1]==='gesamt'?null:num(p[1]),db,v);return bot.sendDocument(chat,v.format==='pdf'?await statisticsPdf(stats):Buffer.from(statisticsCsv(stats)),{},{filename:'statistik.'+v.format,contentType:v.format==='pdf'?'application/pdf':'text/csv'});}});}
  if(p[0]==='sessions'){
   const pageIndex=num(p[1]||0);const sessions=(await db.query('SELECT * FROM turbo_sessions ORDER BY id DESC ')).rows;return send(chat,'Sitzungen: beliebig viele Spiele, kein Finalspiel. Eine Sitzung bleibt offen, bis du sie ausdrücklich beendest.',[[button('Jahresrangliste','annual')],...sessions.slice(pageIndex*8,pageIndex*8+8).map(s=>[button(s.name+(s.finished?' · beendet':''),`session:${s.id}`)]),...(LEADS.includes(a.role)?[[button('Sitzung anlegen','session_add')]]:[]),...pagination('sessions',pageIndex,sessions.length),back()]);
  }
  if(p[0]==='session_add')return simple(chat,id,'Sitzung anlegen',[{key:'name',label:'Name'},{key:'minGames',label:'Mindestspiele für Rangliste (1 bis 1000)',parse:num}],(v,k)=>setup(id,'session_add',v,k));
  if(p[0]==='session'){
   const stats=await turboStats(num(p[1]));return send(chat,`${stats.session.name}\nMindestspiele: ${stats.session.min_games}\n${stats.rows.map(r=>`${r.place??'–'} ${r.name}: ${r.played} Spiele, ${r.wins} Siege${r.qualified?'':' · noch ungewertet'}`).join('\n')}\nGäste: ${stats.guests.played} gemeinsame Einsätze`,[
    ...(LEADS.includes(a.role)&&!stats.session.finished&&!(await db.query('SELECT 1 FROM turbo_days WHERE session_id=$1',[stats.session.id])).rowCount?[[button('➕ Spiel zusammenstellen',`round_method:${p[1]}`)],[button('Wertung einstellen',`session_config:${p[1]}`),button('Sitzung beenden',`session_finish:${p[1]}`)]]:[]),[button('PDF',`export:stats_pdf:${p[1]}`),button('CSV',`export:stats_csv:${p[1]}`)],[button('Zeitraum / Export',`period:${p[1]}`)],back('sessions')]);
  }
  if(p[0]==='round_method'){lead(a);return send(chat,'Wie sollen die Seiten zusammengestellt werden?',[[button('🎲 Ausgewählte Personen mischen',`turbo:${p[1]}:shuffle`)],[button('👥 Seiten selbst festlegen',`turbo:${p[1]}:manual`)],back(`session:${p[1]}`)]);}
  if(p[0]==='turbo'||p[0]==='turbo_repeat'){
   lead(a);const people=await peopleChoices(),shuffle=p[0]==='turbo'&&p[2]==='shuffle';let initial={};
   let sessionId=num(p[1]);if(p[0]==='turbo_repeat'){const old=await getMatch(num(p[1]));requireThat(old.session_id,'Nur Turbo.');sessionId=old.session_id;initial={sideA:old.roster.filter(r=>r.side==='A'&&r.person_id).map(r=>r.person_id),sideB:old.roster.filter(r=>r.side==='B'&&r.person_id).map(r=>r.person_id),guestA:old.roster.filter(r=>r.side==='A'&&r.guest_name).map(r=>r.guest_name).join(', '),guestB:old.roster.filter(r=>r.side==='B'&&r.guest_name).map(r=>r.guest_name).join(', ')};}
   return simple(chat,id,'Begegnung zusammenstellen',[
    ...(shuffle?[{key:'players',label:'Welche Personen spielen mit? Nur diese werden gemischt.',type:'multi',optional:true,choices:people}]:[
    {key:'sideA',label:'Seite A: Personen auswählen',type:'multi',optional:true,choices:people},
    {key:'sideB',label:'Seite B: Personen auswählen',type:'multi',optional:true,choices:v=>people.filter(x=>!(v.sideA||[]).includes(x.value))}]),
    {key:'guestA',label:'Jetzt Gäste für Seite A: Namen durch Komma trennen.',optional:true,max:500},
    {key:'guestB',label:'Gäste für Seite B: Namen durch Komma trennen.',optional:true,max:500},
    {key:'playedOn',label:'Spieltag DD.MM.YY, überspringen für heute',optional:true,parse:parseDate},
    {key:'coordinatorId',label:'Gemeinsame Runden zählt',choices:async v=>[{label:'Turnierleitung / neutrale Betreuung',value:null},...(await db.query("SELECT s.*,p.name person_name FROM staff s JOIN people p ON p.id=s.person_id WHERE s.person_id=ANY($1::int[]) AND s.role<>'revoked'",[ [...(v.sideA||[]),...(v.sideB||[]) ]])).rows.map(u=>({label:u.person_name,value:u.telegram_id}))]},
   ],async(v,k)=>{const row=await createTurbo(id,{sessionId,playedOn:v.playedOn,sideA:[...(v.sideA||[]).map(personId=>({personId})),...guestList(v.guestA).map(guestName=>({guestName}))],sideB:[...(v.sideB||[]).map(personId=>({personId})),...guestList(v.guestB).map(guestName=>({guestName}))],coordinatorId:v.coordinatorId},k);await showMatch(chat,id,row.id);},{initial,summary:async v=>`Seite A: ${[...(v.sideA||[]).map(id=>people.find(p=>p.value===id)?.label),...guestList(v.guestA).map(n=>n+' (Gast)')].join(', ')||'Leer'}\nSeite B: ${[...(v.sideB||[]).map(id=>people.find(p=>p.value===id)?.label),...guestList(v.guestB).map(n=>n+' (Gast)')].join(', ')||'Leer'}\nSpieltag: ${v.playedOn?displayDate(v.playedOn):'Heute'}\nRunden zählt: ${v.coordinatorId?(await actor(v.coordinatorId))?.person_name:'Turnierleitung / neutrale Betreuung'}`});
  }
  if(p[0]==='session_config'||p[0]==='classic_metrics'){
   lead(a);const turbo=p[0]==='session_config',current=(await db.query(turbo?'SELECT * FROM turbo_sessions WHERE id=$1':'SELECT * FROM event_control WHERE id=$1',[turbo?num(p[1]):1])).rows[0];
   return simple(chat,id,'Metriken und Wertung',[
    {key:'metrics',label:'Aktive Metriken',type:'multi',optional:true,choices:Object.entries(METRICS).map(([value,m])=>({label:m.label,value}))},
    {key:'tiebreakers',label:'Tiebreaker in der gewünschten Reihenfolge auswählen',type:'multi',optional:true,choices:v=>(v.metrics||[]).map(value=>({label:METRICS[value].label,value}))},
    ...(turbo?[{key:'minGames',label:'Mindestspielzahl (1 bis 1000)',parse:num}]:[])],(v,k)=>setup(id,turbo?'session_config':'classic_metrics',{...v,tiebreakers:v.tiebreakers||[],id:turbo?num(p[1]):1},k),{initial:{metrics:current.metrics,tiebreakers:current.tiebreakers}});
  }
  if(p[0]==='session_finish')return simple(chat,id,'Sitzung beenden',[],(v,k)=>setup(id,'session_finish',{id:num(p[1])},k),{summary:()=> 'Nur ohne laufende Spiele oder offene Freigaben möglich. Statistik und Exporte bleiben verfügbar.',saveLabel:'Sitzung beenden'});
  if(p[0]==='participants'){lead(a);return send(chat,'Teilnehmer & Teams',[[button('Personen','people'),button('Teams','teams')],[button('Personen gesammelt importieren','bulk:people')],[button('Teams mit Spielernamen importieren','bulk:teams')]],back('manage'));}
  if(p[0]==='bulk'){
   lead(a);const kind=p[1];return simple(chat,id,kind==='teams'?'Teams gesammelt importieren':'Personen gesammelt importieren',[{key:'text',label:kind==='teams'?'Eine Zeile pro Team. Optional Spieler nach Doppelpunkt: Team Nord: Max, Anna':'Eine Person pro Zeile, z. B. Max und Anna in getrennten Zeilen.',max:12000,help:'Die gesamte Liste wird vor dem Speichern geprüft. Bereits vorhandene Namen im selben Team werden übersprungen. Neue Teams dürfen auch ohne Spielernamen angelegt werden.',parse:v=>{parseImport(v,kind);return v;}}],async(v,k)=>{const result=await setup(id,'bulk_import',{kind,text:v.text},k);await send(chat,`✅ Importiert: ${result.teams} Teams, ${result.people} Personen. ${result.skipped} bereits vorhanden.`,[back('participants')]);},{completion:true,summary:v=>{const rows=parseImport(v.text,kind);return `${rows.length} ${kind==='teams'?'Teams':'Personen'}, ${rows.reduce((n,r)=>n+r.players.length,0)} zugehörige Spielernamen.\n`+rows.slice(0,12).map(r=>r.name+(r.players.length?': '+r.players.join(', '):'')).join('\n');}});
  }
  if(p[0]==='classic_guests'){
   lead(a);const x=await getMatch(num(p[1]));requireThat(x.game_id&&['planned','assigned'].includes(x.status),'Gäste nur vor Spielbeginn bei Teambegegnungen ändern.');return simple(chat,id,'Gäste für diese Teambegegnung',[{key:'guestA',label:sideName(x,'A')+': Gästenamen durch Komma trennen',optional:true},{key:'guestB',label:sideName(x,'B')+': Gästenamen durch Komma trennen',optional:true}],(v,k)=>setup(id,'classic_guests',{id:x.id,version:x.version,guestA:guestList(v.guestA),guestB:guestList(v.guestB)},k),{initial:{guestA:x.roster.filter(r=>r.side==='A'&&r.guest_name).map(r=>r.guest_name).join(', '),guestB:x.roster.filter(r=>r.side==='B'&&r.guest_name).map(r=>r.guest_name).join(', ')}});
  }
  if(p[0]==='groupsettings'){lead(a);return send(chat,'Gruppen & Updates',[[button('Gruppe verbinden','groupinvite')],[button('? So funktioniert es','grouphelp')]],back('manage'));}
  if(p[0]==='grouphelp')return send(chat,'Gruppen erhalten nur freigegebene Statistiken und auf Wunsch Spielstarts sowie freigegebene Ergebnisse. Erstelle einen Verbindungscode und sende ihn selbst in der Gruppe. /steuerung an erlaubt Spielaktionen für freigegebene Personen. Einstellungen bleiben privat. Codes gelten zehn Minuten und einmal. /updates an oder aus steuert Meldungen. /ftb_trennen trennt die Gruppe. Verwaltung und Geheimnisse bleiben privat.',[back('groupsettings')]);
  if(p[0]==='groupinvite'){lead(a);const token=await inviteGroup(id,'callback:'+q.id),instance=process.env.INSTANCE_ID||'local';return send(chat,`Füge den Bot zur Gruppe hinzu und sende dort selbst:\n/ftb_verbinden${username?'@'+username:''} ${instance} ${token}\n\nGilt einmal und zehn Minuten. Danach /statistik oder /updates an.`,[back('groupsettings')]);}
  if(p[0]==='people'){
   lead(a);const pageIndex=num(p[1]||0);const people=await db.query('SELECT p.*,t.name team FROM people p LEFT JOIN teams t ON t.id=p.team_id ORDER BY p.id');return send(chat,'Teilnehmer und Teammitgliedschaften',[...people.rows.slice(pageIndex*8,pageIndex*8+8).map(x=>[button(x.name+(x.team?' · '+x.team:''),`person:${x.id}`)]),[button('Person hinzufügen','person_add'),button('Mehrere importieren','bulk:people')],...pagination('people',pageIndex,people.rows.length),back('manage')]);
  }
  if(p[0]==='person_add')return simple(chat,id,'Person hinzufügen',[{key:'name',label:'Name'},{key:'teamId',label:'Klassisches Team (optional)',choices:async()=>[{label:'Kein festes Team',value:null},...(await db.query('SELECT * FROM teams WHERE NOT is_demo ORDER BY name')).rows.map(x=>({label:x.name,value:x.id}))]}],(v,k)=>setup(id,'person_add',v,k));
  if(p[0]==='person')return simple(chat,id,'Teamzugehörigkeit ändern',[{key:'teamId',label:'Team',choices:async()=>[{label:'Kein festes Team',value:null},...(await db.query('SELECT * FROM teams WHERE NOT is_demo ORDER BY name')).rows.map(x=>({label:x.name,value:x.id}))]}],(v,k)=>setup(id,'person_team',{...v,personId:num(p[1])},k));
  if(p[0]==='teams'){
   lead(a);const pageIndex=num(p[1]||0);const teams=(await db.query('SELECT * FROM teams WHERE NOT is_demo ORDER BY name')).rows;return send(chat,'Teams',[...teams.slice(pageIndex*8,pageIndex*8+8).map(t=>[button(t.name+(t.disqualified?' · DQ':''),`team:${t.id}`)]),[button('Team hinzufügen','team_add'),button('Mehrere importieren','bulk:teams')],...pagination('teams',pageIndex,teams.length),back('tournament')]);
  }
  if(p[0]==='team_add')return simple(chat,id,'Team hinzufügen',[{key:'name',label:'Teamname'}],(v,k)=>setup(id,'team_add',v,k));
  if(p[0]==='team'){
   lead(a);const t=(await db.query('SELECT * FROM teams WHERE id=$1',[num(p[1])])).rows[0];requireThat(t,'Team fehlt.');return send(chat,`${t.name}\nGruppe: ${t.group_name||'Keine'}\n${t.disqualified?'Disqualifiziert':'Spielberechtigt'}`,[[button('Name ändern',`team_edit:${t.id}:name`),button('Gruppe ändern',`team_edit:${t.id}:group_name`)],[button('Logo ändern',`team_edit:${t.id}:logo`)],[button(t.disqualified?'DQ aufheben':'Disqualifizieren',`team_edit:${t.id}:disqualified`)],back('teams')]);
  }
  if(p[0]==='team_edit'){
   const field=p[2],t=(await db.query('SELECT * FROM teams WHERE id=$1',[num(p[1])])).rows[0];requireThat(t,'Team fehlt.');
   return simple(chat,id,'Team bearbeiten',field==='disqualified'?[]:[{key:'value',label:field==='logo'?'Neues Logo als PNG-/JPEG-Datei senden':field==='name'?'Neuer Name':'Neue Gruppe',type:field==='logo'?'photo':undefined,optional:field!=='name'}],(v,k)=>setup(id,'team_edit',{id:t.id,field,value:field==='disqualified'?!t.disqualified:v.value||null},k),{summary:field==='disqualified'?()=>`${t.name}: ${t.disqualified?'Disqualifikation aufheben':'disqualifizieren'}. Offene Gruppenspiele dieses Teams werden bei Disqualifikation annulliert. Bereits freigegebene Gruppenergebnisse bleiben erhalten. K.-o.-Beteiligung erfordert den Reparaturdialog.`:undefined});
  }
  if(p[0]==='groups')return send(chat,'Gruppen & Spielplan',[[button('Automatisch einteilen','groups_auto')],[button('Gruppenspiele erzeugen','group_games')],[button('Gleichstände auflösen','ties')],[button('Ungespielten Plan verwerfen','groups_reset')],back('tournament')]);
  if(p[0]==='groups_auto')return simple(chat,id,'Gruppen einteilen',[{key:'count',label:'Anzahl Gruppen (1 bis 26)',parse:num}],(v,k)=>setup(id,'groups_auto',v,k),{summary:v=>`${v.count} Gruppen. Vorhandene Gruppenzuordnungen werden ersetzt. Nur vor Erzeugung der Spiele möglich.`});
  if(p[0]==='groups_reset')return simple(chat,id,'Ungespielten Spielplan verwerfen',[],(v,k)=>setup(id,'groups_reset',{},k),{summary:()=> 'Alle ungespielten Gruppenspiele werden annulliert; anschließend können Gruppen korrigiert und der Plan neu erzeugt werden. Bereits begonnene Turniere sind gesperrt.'});
  if(p[0]==='group_games')return simple(chat,id,'Gruppenspiele erzeugen',[],(v,k)=>setup(id,'group_games',{},k),{summary:()=> 'Round-Robin aus den aktuellen Gruppen erzeugen. Existierende Gruppenspiele werden nicht überschrieben.'});
  if(p[0]==='knockout'){
   lead(a);const plan=await qualificationPlan();return send(chat,`K.-o.-Empfehlung: ${plan.size} Teams\n${plan.unresolved.length?'Gleichstände zuerst auflösen.':'Alle Gruppenspiele müssen freigegeben sein.'}\n${plan.qualified.map(t=>t.source+' · '+t.name).join('\n')}`,[[button('Gleichstände','ties')],[button('K.-o.-Phase vorbereiten','ko_prepare')],back('tournament')]);
  }
  if(p[0]==='ko_prepare'){const plan=await qualificationPlan();requireThat(!plan.unresolved.length,'Zuerst Gleichstände klären.');return simple(chat,id,'K.-o.-Phase erzeugen',[{key:'mode',label:'Finalmodus',choices:[{label:'Ein Entscheidungsspiel',value:'single'},{label:'Best of Three',value:'bo3'}]}],(v,k)=>setup(id,'knockout',v,k),{summary:v=>`K.-o.-Phase mit Finalmodus ${v.mode} erzeugen. Bestehende aktive K.-o.-Spiele werden niemals überschrieben.\n${plan.qualified.map(t=>t.name).join(', ')}`});}
  if(p[0]==='wildcard'){
   lead(a);const plan=await qualificationPlan(),w=plan.wildcard;
   requireThat(w,'Keine offenen Zusatzplätze.');
   return simple(chat,id,'Zusatzplätze entscheiden',[{key:'ids',label:'Genau '+w.count+' Teams wählen',type:'multi',choices:w.candidates.map(t=>({label:t.source+' · '+t.name+' · '+t.wins+'/'+t.played,value:t.id}))}],(v,k)=>setup(id,'wildcard',{ids:v.ids,signature:w.signature},k));
  }
  if(p[0]==='ties'){
   lead(a);const plan=await qualificationPlan();return send(chat,'Ungeklärte Gleichstände',[...(plan.wildcard?[[button('Zusatzplätze entscheiden','wildcard')]]:[]),...plan.unresolved.filter(g=>!g.wildcard).map(g=>[button('Gruppe '+g.group,`tie:${g.teams[0].id}`)]),back('groups')]);
  }
  if(p[0]==='tie'){
   lead(a);const group=(await db.query('SELECT group_name FROM teams WHERE id=$1',[num(p[1])])).rows[0]?.group_name;requireThat(group,'Gruppe fehlt.');const teams=(await db.query('SELECT id,name FROM teams WHERE group_name=$1 AND NOT disqualified AND NOT is_demo ORDER BY name',[group])).rows;
   return simple(chat,id,'Reihenfolge für Gruppe '+group,[{key:'ids',label:'Teams in der gewünschten Reihenfolge auswählen',type:'multi',choices:teams.map(t=>({label:t.name,value:t.id}))}],(v,k)=>setup(id,'tie_order',{group,ids:v.ids},k),{summary:v=>'Reihenfolge: '+v.ids.map(x=>teams.find(t=>t.id===x)?.name).join(', ')});
  }
  if(p[0]==='staff'){
   lead(a);const pageIndex=num(p[1]||0);const users=(await db.query('SELECT s.*,p.name person_name FROM staff s LEFT JOIN people p ON p.id=s.person_id ORDER BY coalesce(p.name,s.display_name)')).rows;return send(chat,'Personen & Rollen',[...users.slice(pageIndex*8,pageIndex*8+8).map(u=>[button(`${u.person_name||u.display_name} · ${u.role}`,`user:${u.telegram_id}`)]),...pagination('staff',pageIndex,users.length),back('manage')]);
  }
  if(p[0]==='user'){
   lead(a);const u=(await db.query('SELECT s.*,p.name person_name FROM staff s LEFT JOIN people p ON p.id=s.person_id WHERE s.telegram_id=$1',[p[1]])).rows[0];requireThat(u,'Person fehlt.');const rows=[];
   if(a.role==='admin')for(const role of ['admin','lead','helper','revoked'])rows.push([button({admin:'Administration ernennen',lead:'Turnierleitung ernennen',helper:'Helferrechte',revoked:'Zugang entziehen'}[role],`role:${p[1]}:${role}`)]);
   else if(u.role==='helper')rows.push([button('Zugang entziehen',`role:${p[1]}:revoked`)]);
   rows.push([button('Mit Teilnehmerprofil verknüpfen',`link:${p[1]}`)],back('staff'));return send(chat,(u.person_name||u.display_name)+' · '+u.role+(u.person_name?'\nTelegram: '+u.display_name:''),rows);
  }
  if(p[0]==='role')return simple(chat,id,'Berechtigung ändern',[],(v,k)=>changeRole(id,p[1],p[2],k),{summary:async()=>`${(await actor(p[1]))?.display_name||'Person'} erhält Rolle ${{admin:'Administration',lead:'Turnierleitung',helper:'Helfer',revoked:'Zugang entzogen'}[p[2]]}. Der letzte Administrator bleibt erhalten.`,role:p[2]==='revoked'?'lead':'admin'});
  if(p[0]==='link')return simple(chat,id,'Teilnehmerprofil verknüpfen',[{key:'personId',label:'Person auswählen',choices:peopleChoices}],(v,k)=>setup(id,'person_link',{userId:p[1],personId:v.personId},k));
  if(p[0]==='password')return ask(chat,id,{role:'lead',title:'Veranstaltungspasswort ändern',fields:[{key:'password',label:'Neues Passwort als private Nachricht senden (12 bis 200 Zeichen).',secret:true}],submit:async(v,k)=>{await setEventPassword(id,v.password,k);return finish(chat,id,'Veranstaltungspasswort geändert. Alte offene Beitrittsanfragen sind ungültig. Bestehende Freigaben bleiben erhalten.');}});
  if(p[0]==='admissions'){
   lead(a);const pageIndex=num(p[1]||0);const users=(await db.query("SELECT j.* FROM join_requests j,event_control e WHERE e.id=1 AND j.status='pending' AND j.password_epoch=e.password_epoch ORDER BY created_at")).rows;return send(chat,'Beitrittsanfragen. Person vor Freigabe prüfen.',[...users.slice(pageIndex*8,pageIndex*8+8).map(u=>[button(u.display_name,`admit:${u.telegram_id}`),button('Ablehnen',`reject:${u.telegram_id}`)]),...pagination('admissions',pageIndex,users.length),back('manage')]);
  }
  if(p[0]==='reject'){await rejectAdmission(id,p[1],'callback:'+q.id);return finish(chat,id,'Beitrittsanfrage abgelehnt.');}
  if(p[0]==='admit')return simple(chat,id,'Helfer persönlich freigeben',[{key:'personId',label:'Teilnehmerprofil',choices:async()=>[{label:'Kein eigenes Teilnehmerprofil',value:null},...await peopleChoices()]}],(v,k)=>approveAdmission(id,p[1],v.personId,k),{summary:async v=>`${(await db.query('SELECT display_name FROM join_requests WHERE telegram_id=$1',[p[1]])).rows[0]?.display_name||'Person'} als Helfer freigeben. Teilnehmerprofil: ${v.personId?(await db.query('SELECT name FROM people WHERE id=$1',[v.personId])).rows[0]?.name:'Keines'}.`});
  if(p[0]==='audit'){
   lead(a);const page=num(p[1]),rows=(await db.query('SELECT a.*,s.display_name FROM audit_log a LEFT JOIN staff s ON s.telegram_id=a.telegram_user_id ORDER BY a.id DESC LIMIT 12 OFFSET $1',[page*12])).rows;
   return send(chat,rows.map(x=>`${new Date(x.created_at).toLocaleString('de-DE',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'})} · ${x.display_name||x.telegram_user_id}\n${x.action}\n${JSON.stringify(x.details).slice(0,200)}`).join('\n\n')||'Keine weiteren Einträge.',[[button('Weitere',`audit:${page+1}`)],back('manage')]);
  }
  if(p[0]==='demo'){const enabled=(await db.query('SELECT demo_enabled FROM settings WHERE id=1')).rows[0].demo_enabled;return send(chat,'🧪 Testdaten '+(enabled?'sichtbar':'ausgeblendet')+'\nBeispielspiele, Ranglisten und Personen erscheinen in klar markierten Bereichen der Website. Echte Spiele, Statistiken und Exporte bleiben unverändert.',[[button(enabled?'Testdaten löschen':'Testdaten erstellen',enabled?'p:demo_clear':'p:demo_seed')],back('manage')]);}
  if(p[0]==='sponsors'){
   lead(a);const sponsors=(await db.query('SELECT * FROM sponsors ORDER BY sort_order,id')).rows;return send(chat,'Sponsoren',[...sponsors.map(s=>[button(s.name,`sponsor:${s.id}`)]),[button('Sponsor hinzufügen','p:sponsor_add')],back('page')]);
  }
  if(p[0]==='sponsor')return send(chat,'Sponsor verwalten',[[button('Daten bearbeiten',`p:sponsor_edit:${p[1]}`)],[button('Entfernen',`p:sponsor_delete:${p[1]}`)],back('sponsors')]);
  if(p[0]==='p'){
   lead(a);const expectedVersion=(await db.query('SELECT version FROM settings WHERE id=1')).rows[0].version;let kind=p[1],fields=[],title='Seite bearbeiten',submit;
   const colors=COMMON_COLORS.map(([label,value])=>({label,value}));
   if(['title','description','ticker','logo'].includes(kind))fields=[{key:'value',label:{title:'Seitentitel',description:'Beschreibung',ticker:'Laufbanner',logo:'Logo als PNG-/JPEG-Datei senden. PNG als Datei erhält Transparenz.'}[kind],optional:kind!=='title',type:kind==='logo'?'photo':undefined,max:kind==='title'?120:500}];
   else if(kind==='banner_off'){kind='ticker';submit=(v,k)=>savePage(id,'ticker',{value:''},k);}
   else if(kind==='final_mode'){requireThat((await siteConfig()).mode==='classic','Im Turbo-Modus gibt es keinen Finalmodus.');fields=[{key:'value',label:'Finalmodus',choices:[{label:'Ein Entscheidungsspiel',value:'single'},{label:'Best of Three',value:'bo3'}]}];}
   else if(kind==='branding')fields=[{key:'primary',label:'Primärfarbe',choices:colors},{key:'secondary',label:'Sekundärfarbe',choices:colors},{key:'accent',label:'Tertiärfarbe',choices:colors}];
   else if(kind==='rules')fields=[{key:'rules',label:'Formatierte Nachrichten senden. Mehrere Teile möglich.',type:'rules'}];
   else if(kind==='sponsor_add'||kind==='sponsor_edit')fields=[{key:'name',label:'Sponsorname',max:120},{key:'logo',label:'Sponsorlogo als PNG-/JPEG-Datei senden',type:'photo',optional:true},{key:'url',label:'Website (http/https)',optional:true}];
   else if(kind==='sponsor_delete')title='Sponsor entfernen';
   else if(kind==='demo_seed'||kind==='demo_clear'){title=kind==='demo_seed'?'Testdaten erstellen':'Testdaten löschen';return ask(chat,id,{title,role:'lead',fields:[],cancelTo:'demo',summary:()=>kind==='demo_seed'?'Markierte Beispielspiele und Ranglisten auf der Website einblenden. Echte Daten bleiben unverändert.':'Alle Beispielanzeigen aus der Website entfernen. Echte Daten bleiben unverändert.',submit:async(v,k)=>{await savePage(id,kind,{expectedVersion},k);return send(chat,kind==='demo_seed'?'✅ Testdaten sichtbar. Lade die Website neu.':'✅ Testdaten entfernt.',[back('demo')]);}});}
   else if(kind==='onboarding'){
    title='Ersteinrichtung';fields=[{key:'title',label:'Seitentitel',max:120},{key:'description',label:'Beschreibung',optional:true},{key:'logo',label:'Seitenlogo als PNG-/JPEG-Datei. PNG als Datei erhält Transparenz.',type:'photo',optional:true},{key:'primary',label:'Primärfarbe',choices:colors},{key:'secondary',label:'Sekundärfarbe',choices:colors},{key:'accent',label:'Tertiärfarbe',choices:colors},...((await siteConfig()).mode==='classic'?[{key:'final_mode',label:'Finalmodus',choices:[{label:'Ein Entscheidungsspiel',value:'single'},{label:'Best of Three',value:'bo3'}]}]:[])];
   }else throw Error('Unbekannter Seitenbereich.');
   return simple(chat,id,title,fields,submit||((v,k)=>savePage(id,kind,{...v,expectedVersion,id:p[2]?num(p[2]):undefined,...(kind==='rules'?{plain:v.rules.parts.join('\n\n'),html:v.rules.html.join('<br><br>')}:{}),...(kind==='description'||kind==='ticker'?{value:v.value||''}:{})},k)));
  }
  if(p[0]==='export'){
   if(p[1]==='rules')return bot.sendDocument(chat,await rulesPdf(),{},{filename:'regelwerk.pdf',contentType:'application/pdf'});
   if(p[1]==='tournament'){lead(a);return bot.sendDocument(chat,await tournamentPdf(),{},{filename:'turnier.pdf',contentType:'application/pdf'});}
   const stats=await turboStats(num(p[2]));if(p[1]==='stats_pdf')return bot.sendDocument(chat,await statisticsPdf(stats),{},{filename:'statistik.pdf',contentType:'application/pdf'});
   if(p[1]==='stats_csv')return bot.sendDocument(chat,Buffer.from(statisticsCsv(stats)),{},{filename:'statistik.csv',contentType:'text/csv'});
  }
  throw Error('Aktion nicht verfügbar. Bitte /start öffnen.');
 }
 async function message(m){
  const query=/^\/(live|statistik)(?:@(\w+))?(?:\s+(.*))?$/s.exec((m.text||'').trim());
  if(query&&(privateMessage(m)||isGroup(m.chat))){
   if(query[2]&&username&&query[2].toLowerCase()!==username.toLowerCase())return;
   const chat=m.chat.id,options=m.message_thread_id?{message_thread_id:m.message_thread_id}:{};
   const reply=async text=>bot.sendMessage(chat,await telegramHeading(text),options);
   try{
    if(isGroup(m.chat)){
     if(!await groupState(chat))return reply('Diese Gruppe ist nicht verbunden.');
    }else if(String(chat)!==String(m.from.id)||!await actor(m.from.id))return reply('Keine Berechtigung für diese Instanz. Bitte die Leitung um Zugang.');
    if(query[1]==='live')return await liveCard(bot,username,chat,true,options);
    const filter={};
    for(const part of (query[3]||'').split(/\s+/).filter(Boolean)){
     const pair=/^(year|day|from|to|s)=(\d{4}-\d{2}-\d{2}|\d{1,9}|all)$/.exec(part);
     if(!pair)return reply('Beispiel: /statistik year=all from=2026-01-01 to=2026-06-30');
     filter[pair[1]]=pair[2];
    }
    return await reply((await groupStatistics(filter)).slice(0,3800));
   }catch{return reply('Abruf fehlgeschlagen. Prüfe Zeitraum und Sitzung oder versuche es später erneut.').catch(()=>{});}
  }
  if(isGroup(m.chat)){
   const addressed=/^\/\w+@(\w+)/.exec(m.text||'')?.[1];if(username&&addressed&&addressed.toLowerCase()!==username.toLowerCase())return;
   const command=/^\/(ftb|spiele|abbrechen|ftb_eingabe)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(m.text||'');
   if(!command)return groupMessage(bot,m);
   const id=m.from?.id,chat=m.chat.id,state=await groupState(chat);
   if(!state?.control_enabled||!await actor(id))return;
   if(command[1]==='ftb_eingabe'){requireThat(command[2],'Text nach /ftb_eingabe eingeben.');return accept(chat,id,{...m,text:command[2]});}
   if(command[1]!=='abbrechen'&&draftFor(id,chat)){const f=draftFor(id,chat);return send(chat,'Offener Dialog. Fortsetzen oder verwerfen?',[[button('Dialog fortsetzen',`form:continue:${f.nonce}`),button('Verwerfen',`form:cancel:${f.nonce}`)]]);}
   return callback({id:'group:'+chat+':'+m.message_id,from:m.from,message:m,data:command[1]==='abbrechen'?'abort':command[1]==='spiele'?'list:mine:0':'home'});
  }
  if(!privateMessage(m))return;const id=m.from.id,chat=m.chat.id,text=m.text||'',command=text.match(/^\/(\w+)(?:@\w+)?(?:\s|$)/)?.[1];
  if(command){
   if(command==='bilanz'&&bot.summary&&await actor(id))return bot.summary(chat,await telegramHeading((await groupStatistics()).slice(0,3800)));
   if(command==='mcp_widerrufen'){await revokeMcp(id);return send(chat,'Alle deine MCP-Anmeldungen widerrufen.');}
   const mcp=/^\/start(?:@\w+)? mcp_([a-z0-9-]{1,12})_([\w-]{32})$/.exec(text);
   if(mcp&&mcp[1]===(process.env.INSTANCE_ID||'local')){const v=await mcpConsent(mcp[2],id);return send(chat,`MCP-Zugriff für ${v.origin}
Rückgabe an: ${new URL(v.redirect_uri).hostname}
Rechte: ${v.scopes.join(', ')}
Browser-Code: ${v.code}
Nur bestätigen, wenn du diese Anmeldung selbst gestartet hast und der Code übereinstimmt.`,[[button('MCP-Zugriff bestätigen','ml:'+mcp[2])]]);}
   const team=/^\/start(?:@\w+)? team_([a-z0-9-]{1,12})_([\w-]{32})$/.exec(text);
   if(team&&team[1]===(process.env.INSTANCE_ID||'local'))return send(chat,'Team beitreten? Du kannst danach Spiele erfassen.',[[button('Team beitreten','acceptTeam:'+team[2])],back('abort','Abbrechen')]);
   if(command==='start'&&/^\/start(?:@\w+)? web_/.test(text)){const token=/^\/start(?:@\w+)? web_([a-z0-9-]{1,12})_([\w-]{32})$/.exec(text);requireThat(token&&token[1]===(process.env.INSTANCE_ID||'local'),'Anmeldung gehört zu einer anderen Instanz.');const preview=await confirmWebLogin(token[2],id);return send(chat,`Website-Anmeldung für ${preview.site}\nBrowser-Code: ${preview.code}\nNur bestätigen, wenn du diese Anmeldung selbst im Browser begonnen hast und der Code dort übereinstimmt.`,[[button('Meine Browser-Anmeldung bestätigen','wl:'+token[2])]]);}
   const routes={importe:'imports',start:'home',spiele:'list:mine:0',teams:'teams',turnier:'tournament',seite:'page',verwaltung:'manage',hilfe:'help',abbrechen:'abort'};
   if(routes[command]){
    const f=draftFor(id,chat);if(f&&command!=='abbrechen')return send(chat,'Du hast einen ungespeicherten Dialog. Fortsetzen oder verwerfen?',[[button('Dialog fortsetzen',`form:continue:${f.nonce}`)],[button('Verwerfen und Übersicht öffnen','abort')]]);
    return callback({id:'command:'+chat+':'+m.message_id,from:m.from,message:m,data:routes[command]});
   }
  }
  return accept(chat,id,m);
 }
 async function safe(fn,update){try{return await fn(update);}catch(e){
  // Telegram errors may include token-bearing request URLs. Never log raw errors.
  const chat=update.message?.chat?.id||update.chat?.id;
  if(chat&&isGroup(update.message?.chat||update.chat))return bot.sendMessage(chat,await telegramHeading('⚠️ '+(e.code?'Aktion fehlgeschlagen.':String(e.message).slice(0,300)))).catch(()=>{});
  if(chat)return send(chat,'⚠️ '+(e.code?'Aktion fehlgeschlagen. Bitte aktuellen Stand öffnen.':String(e.message).slice(0,300)),[back()]).catch(()=>{});
 }}
 function enqueue(update,fn){const id=String(update.from?.id||'');if((pending.get(id)||0)>=10)return Promise.resolve();pending.set(id,(pending.get(id)||0)+1);const previous=queues.get(id)||Promise.resolve();const task=previous.catch(()=>{}).then(()=>safe(async ev=>{if(!bot.mini&&privateMessage({...ev.message,...ev,chat:ev.message?.chat||ev.chat,from:ev.from}))await rememberTelegram(ev.from);return fn(ev);},update));queues.set(id,task);void task.finally(()=>{pending.set(id,(pending.get(id)||1)-1);if(!pending.get(id))pending.delete(id);if(queues.get(id)===task)queues.delete(id);});return task;}
 return {refreshPins:()=>pins.refresh(),onCallback:q=>enqueue(q,callback),onMessage:m=>enqueue(m,async update=>{const result=await message(update);if(privateMessage(update)&&Number.isSafeInteger(update.message_id)&&update.message_id>0)await bot.deleteMessage(update.chat.id,update.message_id).catch(()=>{});return result;}),home,drafts};
}
export async function startBot(){
 if(!process.env.TELEGRAM_BOT_TOKEN&&!process.env.BOT_GATEWAY_URL)return null;
 requireThat(!(process.env.TELEGRAM_BOT_TOKEN&&process.env.BOT_GATEWAY_URL),'Bot-Token nur im Gateway setzen oder Standalone-Betrieb wählen.');
 const remote=Boolean(process.env.BOT_GATEWAY_URL),bot=remote?remoteBot():new TelegramBot(process.env.TELEGRAM_BOT_TOKEN,{polling:false});
 let me;try{me=await bot.getMe();}catch{throw Error('Bot-Verbindung fehlgeschlagen. Token und Gateway prüfen.');}
 const controller=createBotController(bot,{username:me.username});
 if(!remote){bot.on('callback_query',controller.onCallback);bot.on('message',controller.onMessage);bot.on('polling_error',()=>console.error('Telegram-Verbindung fehlgeschlagen.'));await bot.setMyCommands([{command:'live',description:'Laufende Spiele'},{command:'statistik',description:'Freigegebene Ergebnisse'},{command:'start',description:'Übersicht und offene Aufgaben'},{command:'spiele',description:'Meine Spiele'},{command:'turnier',description:'Turnier verwalten'},{command:'verwaltung',description:'Zugänge & Einstellungen'},{command:'abbrechen',description:'Dialog verwerfen'}]).catch(()=>{});await bot.startPolling();}
 listenLive(bot,me.username);void controller.refreshPins().catch(()=>{});return {bot,controller,username:me.username};
}
