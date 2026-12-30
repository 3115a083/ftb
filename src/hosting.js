import {randomUUID} from 'node:crypto';
import {writeFile,rename,unlink} from 'node:fs/promises';
import {actor} from './operations.js';
import {audit} from './db.js';
import {requireThat} from './rules.js';
export async function hosting({id,chat,p,send,ask,button,back,mini}){
 const check=async()=>requireThat(process.env.INSTANCE_ID==='turbo'&&process.env.FTB_PAGE_UPLOAD==='1'&&String(chat)===String(id)&&(await actor(id))?.role==='admin','Nur private Turbo-Administration.');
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
 requireThat(!action,'Diese Funktion wurde entfernt.');
 return send(chat,mini?'HTML-Dateien im privaten Bot senden.':'Statische Seiten bearbeiten',[
  ...(mini?[]:[[button('Homepage ersetzen','hosting:index'),button('404 ersetzen','hosting:404')]]),back('manage')]);
}
