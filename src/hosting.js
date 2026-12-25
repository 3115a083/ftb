import {randomUUID} from 'node:crypto';
import {writeFile,rename,unlink} from 'node:fs/promises';
import {actor} from './operations.js';
import {audit} from './db.js';
import {requireThat} from './rules.js';
export async function hosting({id,chat,p,send,ask,button,back,mini}){
 const check=async()=>requireThat(process.env.INSTANCE_ID==='turbo'&&process.env.CONTROL_SECRET?.length>=32&&String(chat)===String(id)&&(await actor(id))?.role==='admin','Nur private Turbo-Administration.');
 await check();
 const action=p[1];
 if(['index','404'].includes(action)){
  requireThat(!mini,'Bitte im privaten Bot als Dokument senden.');
  return ask(chat,id,{role:'admin',title:action+'.html ersetzen',fields:[{type:'html',key:'file',label:'HTML-Dokument senden (max. 96 KiB). Ersetzt die bisherige Datei sofort.'}],
   submit:async({file})=>{
    await check();
    const tmp='/pages/.'+randomUUID();
    try{
     await writeFile(tmp,file,{flag:'wx',mode:0o644});
     await rename(tmp,'/pages/'+action+'.html');
    }finally{await unlink(tmp).catch(()=>{})}
    await audit(id,'hosting_html',{action});
    return send(chat,action+'.html gespeichert.',[back('hosting')]);
   }});
 }
 if(action==='stop'&&!p[2])return send(chat,'Turnier wirklich stoppen? Laufende Eingaben werden unterbrochen. Die Ersatzseite wird angezeigt.',[[button('Stoppen bestätigen','hosting:stop:yes')],back('hosting')]);
 requireThat(!action||action==='start'||action==='stop'&&p[2]==='yes','Ungültige Aktion.');
 const response=await fetch('http://turnier-control:8080/'+(action||'status'),{method:'POST',redirect:'error',headers:{authorization:'Bearer '+process.env.CONTROL_SECRET},signal:AbortSignal.timeout(38000)});
 requireThat(response.ok,'Turniersteuerung nicht verfügbar.');
 const status=await response.text();
 if(action)await audit(id,'hosting_turnier',{action});
 const running=['running','started'].includes(status);
 return send(chat,'Turnier · '+(running?'aktiv oder startet':'gestoppt')+(mini?'\nHTML-Dateien im privaten Bot senden.':''),[
  [running?button('Turnier stoppen','hosting:stop'):button('Turnier starten','hosting:start')],
  ...(mini?[]:[[button('Homepage ersetzen','hosting:index'),button('404 ersetzen','hosting:404')]]),back('manage')]);
}
