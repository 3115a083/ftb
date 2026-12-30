import {db} from './db.js';
import {actor} from './operations.js';
import {requireThat,cleanName} from './rules.js';
import {telegramToHtml} from './page-settings.js';
import {imageBytes} from './media.js';
import {randomBytes} from 'node:crypto';

export function dialogs({bot,drafts,draftFor,draftKey,groupChat,button,back,num,lead,pagination,callback,home,send}){
 async function forget(id,chat){
  drafts.delete(draftKey(id,chat));
  if(!bot.mini&&!groupChat(chat))await db.query('DELETE FROM bot_drafts WHERE actor_id=$1',[id]);
 }
 async function loadDraft(id){
  if(bot.mini)return;
  return (await db.query(`SELECT d.route,d.snapshot FROM bot_drafts d JOIN staff s ON s.telegram_id=d.actor_id
   WHERE actor_id=$1 AND s.role=d.role AND s.role<>'revoked' AND s.auth_epoch=d.epoch
   AND expires_at>now() AND snapshot->>'v'='1'`,[id])).rows[0];
 }
 async function ask(chat,id,spec,saved){
  const a=await actor(id);if(spec.role==='lead')lead(a);else if(spec.role==='admin')requireThat(a?.role==='admin','Nur Administratoren.');
  for(const [user,old] of drafts)if(old.expires<=Date.now())drafts.delete(user);
  requireThat(drafts.has(draftKey(id,chat))||drafts.size<1000,'Zu viele offene Dialoge. Bitte später versuchen.');
  const f={...spec,step:0,values:{...(spec.initial||{})},nonce:randomBytes(5).toString('hex'),expires:Date.now()+900000};if(!bot.mini&&!groupChat(chat)&&spec.resumeRoute){
   f.saveKey=saved?.saveKey||'draft:'+randomBytes(16).toString('hex');
   f.epoch=a.auth_epoch;f.roleAtStart=a.role;
   if(saved){f.step=spec.resumeRoute?.startsWith('day:play:')&&!saved.volumeFlow?0:saved.step;f.values=saved.values;f.page=saved.page;}
  }
  drafts.set(draftKey(id,chat),f);return prompt(chat,id);
 }
 async function prompt(chat,id){
  const f=draftFor(id,chat);requireThat(f,'Dialog abgelaufen. Bitte neu öffnen.');
  if(f.saveKey){
   const snapshot={v:1,volumeFlow:true,step:f.step,page:f.page,values:f.values,nonce:f.nonce,saveKey:f.saveKey};
   const result=await db.query(`INSERT INTO bot_drafts(actor_id,role,epoch,route,snapshot,expires_at)
    SELECT telegram_id,role,auth_epoch,$4,$5,$6 FROM staff WHERE telegram_id=$1 AND role=$2 AND auth_epoch=$3
    ON CONFLICT(actor_id) DO UPDATE SET role=excluded.role,epoch=excluded.epoch,route=excluded.route,snapshot=excluded.snapshot,expires_at=excluded.expires_at`,
    [id,f.roleAtStart,f.epoch,f.resumeRoute,JSON.stringify(snapshot),new Date(f.expires)]);
   requireThat(result.rowCount,'Berechtigung geändert.');
  }
  const groupActor=groupChat(chat)?await actor(id):null;
  const owner=groupActor?'Dialog für '+(groupActor.person_name||groupActor.display_name||id)+'\n':'';
  if(f.step>=f.fields.length){
   const swap=f.values.sideA&&f.values.sideB&&!f.values.values&&!f.values.winner?[[button('⇄ Seiten tauschen',`form:swap:${f.nonce}`)]]:[];
   const lines=await Promise.all(f.fields.filter(x=>!x.secret).map(async x=>{const choices=typeof x.choices==='function'?await x.choices(f.values):x.choices;const label=v=>choices?.find(c=>c.value===v)?.label??v;const value=f.values[x.key];return x.label+': '+(value==null||value===''?'Nicht angegeben':x.type==='photo'?'Bild hochgeladen':x.type==='rules'?`${value.parts.length} Textteile`:Array.isArray(value)?value.map(label).join(', '):label(value));}));
   return send(chat,`${owner}${f.title}\n\n${f.summary?await f.summary(f.values):lines.join('\n')}\n\nNoch nicht gespeichert.`,[...swap,[button(f.saveLabel||'Speichern',`form:save:${f.nonce}`)],[...(f.fields.length?[button('Zurück',`form:back:${f.nonce}`)]:[]),button(f.saveLabel==='Abbruch bestätigen'?'↩️ Weiter zum Spiel':'Verwerfen',`form:cancel:${f.nonce}`)]]);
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
  if(field.type==='history'||field.type==='html'){
   requireThat(!bot.mini&&!groupChat(chat)&&a?.role==='admin'&&message.document?.file_size>0&&message.document.file_size<=98304,'Dokument bis 96 KiB erforderlich.');
   const file=message.document.file_id;
   const bytes=bot.downloadImage?Buffer.from(await bot.downloadImage(file),'base64'):await imageBytes(bot,file);
   requireThat(bytes.length<=98304,'Datei zu groß.');
   if(field.type==='html'){
    const html=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    requireThat(/<html[\s>]/i.test(html)&&!html.includes('\0'),'Vollständiges HTML-Dokument erforderlich.');
    await forget(id,chat);return f.submit({file:html});
   }
   try{value=JSON.parse(bytes.toString('utf8'))}catch{throw Error('Ungültige JSON-Datei.')}
   await forget(id,chat);
   try{return await f.submit({file:value})}catch(e){if(e.name==='ZodError')throw Error('Importformat prüfen.');throw e}
  }
  if(field.type==='photo'){
   const photo=message.document||message.photo?.at(-1);requireThat(photo&&Number.isFinite(photo.file_size)&&photo.file_size>0&&photo.file_size<=2000000,'Bitte PNG oder JPEG mit höchstens 2 MB als Datei senden. Transparenz bleibt bei PNG-Dateien erhalten.');
   if(message.document)requireThat(['image/png','image/jpeg'].includes(photo.mime_type),'Bitte eine PNG- oder JPEG-Datei senden.');
   const data=bot.mini&&message.miniImage?Buffer.from(message.miniImage,'base64'):bot.downloadImage?Buffer.from(await bot.downloadImage(photo.file_id),'base64'):await imageBytes(bot,photo.file_id);const png=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));const jpeg=data[0]===0xff&&data[1]===0xd8&&data[2]===0xff;
   requireThat(png||jpeg,'Datei ist kein PNG- oder JPEG-Bild.');if(message.document)requireThat(photo.mime_type===(png?'image/png':'image/jpeg'),'Dateityp und Bildinhalt passen nicht zusammen.');value='data:image/'+(png?'png':'jpeg')+';base64,'+data.toString('base64');
  }else if(field.type==='rules'){
   requireThat(message.text,'Bitte Text senden.');const current=f.values[field.key]||{parts:[],html:[]};
   requireThat(current.parts.join('\n\n').length+value.length<=60000,'Regelwerk ist zu lang.');current.parts.push(value);current.html.push(telegramToHtml(value,message.entities));f.values[field.key]=current;return send(chat,`Regelteil ${current.parts.length} übernommen. Weitere Nachricht senden oder übernehmen.`,[[button('Regelwerk übernehmen',`form:next:${f.nonce}`)],[button(f.saveLabel==='Abbruch bestätigen'?'↩️ Weiter zum Spiel':'Verwerfen',`form:cancel:${f.nonce}`)]]);
  }else {requireThat(!field.choices,'Bitte einen Button auswählen.');if(field.parse)value=field.parse(value);else if(!field.optional)value=cleanName(value,field.max||500);else requireThat(value.length<=(field.max||500),'Eingabe zu lang.');}
  f.values[field.key]=value;f.step++;f.page=0;f.expires=Date.now()+900000;return prompt(chat,id);
 }
 async function formCallback(chat,id,parts,key){
  const [,action,nonce,index]=parts,f=draftFor(id,chat);requireThat(f&&f.nonce===nonce,'Veralteter Dialog. Bitte neu öffnen.');
  if(action==='help'){f.helpStep=f.helpStep===f.step?-1:f.step;return prompt(chat,id);}
  if(action==='continue')return prompt(chat,id);
  if(action==='cancel'||(action==='back'&&f.step===0)){await forget(id,chat);return f.cancelTo?callback({id:key,from:{id},message:{chat:{id:chat,type:groupChat(chat)?'supergroup':'private'}},data:f.cancelTo}):home(chat,id);}
  if(action==='page'){f.page=num(index);return prompt(chat,id);}
  if(action==='back'){f.page=0;f.step--;f.helpStep=-1;return prompt(chat,id);}
  const field=f.fields[f.step];
  if(action==='swap'&&f.step===f.fields.length&&f.values.sideA&&f.values.sideB&&!f.values.values&&!f.values.winner){
   for(const prefix of ['side','guest'])[f.values[prefix+'A'],f.values[prefix+'B']]=[f.values[prefix+'B'],f.values[prefix+'A']];
   return prompt(chat,id);
  }
  if(action==='save'){
   requireThat(f.step===f.fields.length,'Dialog ist noch nicht vollständig.');const a=await actor(id);if(f.role==='lead')lead(a);if(f.role==='admin')requireThat(a?.role==='admin','Keine Berechtigung.');
   if(f.saveKey)requireThat((await loadDraft(id))?.snapshot.nonce===nonce,'Entwurf abgelaufen.');
   const result=await f.submit(f.values,f.saveKey||key);await forget(id,chat);return result;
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
 return {ask,formCallback,accept,forget,loadDraft};
}
