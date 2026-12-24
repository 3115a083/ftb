import {execFile} from 'node:child_process';
import {transact} from './transactions.js';
import {requireThat} from './rules.js';
import {db} from './db.js';
import {today} from './matchday.js';

let converting=false;
export async function thumbnail(url){
 const input=/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(url);
 const bytes=input&&Buffer.from(input[2],'base64');
 requireThat(bytes?.length&&bytes.length<=2000000,'PNG oder JPEG bis 2 MB wählen.');
 requireThat(!converting,'Bildverarbeitung belegt. Bitte kurz warten.');
 converting=true;
 try{
  return await new Promise((resolve,reject)=>{
   const child=execFile(process.env.FTB_IMAGE_COMMAND==='magick'?'magick':'convert',[
    '-limit','thread','1','-limit','memory','96MiB','-limit','map','0','-limit','disk','0',
    '-limit','width','8192','-limit','height','8192','-define','jpeg:size=768x768',
    input[1]+':-[0]','-auto-orient','-strip','-thumbnail','384x384^','-gravity','center',
    '-extent','384x384','-background','white','-alpha','remove','-quality','85','jpeg:-'
   ],{timeout:8000,maxBuffer:600000,encoding:'buffer'},(err,out)=>{
    if(err||out[0]!==255||out[1]!==216)return reject(Error('Bild nicht lesbar oder zu groß. Bitte ein kleineres Foto senden.'));
    resolve(out);
   });
   child.stdin.on('error',()=>{});child.stdin.end(bytes);
  });
 }finally{converting=false}
}
export async function portraitMenu({id,chat,p,a,send,ask,button,back}){
 requireThat(String(chat)===String(id)&&a?.person_id,'Nur mit verknüpftem Spieler im privaten Chat.');
 await today();
 const person=a.person_id;
 const row=(await db.query('SELECT revision,portrait IS NOT NULL AS present FROM player_profiles WHERE person_id=$1',[person])).rows[0];
 if(!['change','remove'].includes(p[1]))return send(chat,'Profilbild · '+a.person_name+'\nDas Foto ist im Personenverzeichnis und im Profil sichtbar. Auf einer offenen Website ist es öffentlich.',[
  [button('📷 Foto ändern','portrait:change')],...(row?.present?[[button('Foto entfernen','portrait:remove')]]:[]),back('team_menu')]);
 const remove=p[1]==='remove';
 return ask(chat,id,{title:remove?'Profilbild entfernen?':'Profilbild für '+a.person_name,
  fields:remove?[]:[{key:'photo',type:'photo',label:'Foto senden. Die Mitte wird quadratisch zugeschnitten. Maximal 2 MB.'}],
  summary:()=>remove?'Das aktuelle Foto wird gelöscht.':'Foto im Profil und Verzeichnis veröffentlichen?',
  cancelTo:'portrait:menu',
  submit:async(v,key)=>{
   const image=remove?null:await thumbnail(v.photo);
   await transact(id,'portrait',key,async(c,user)=>{
    await today(c);
    requireThat(user.person_id===person&&user.auth_epoch===a.auth_epoch,'Zuordnung geändert. Profil neu öffnen.');
    await c.query('INSERT INTO player_profiles(person_id) VALUES($1) ON CONFLICT DO NOTHING',[person]);
    const saved=await c.query(`UPDATE player_profiles SET portrait=$1,mime=$2,revision=revision+1
      WHERE person_id=$3 AND revision=$4`,[image,image?'image/jpeg':null,person,row?.revision||0]);
    requireThat(saved.rowCount,'Profil geändert. Bitte neu öffnen.');
    return {audit:{person,removed:remove}};
   });
   return send(chat,remove?'Profilbild entfernt.':'Profilbild gespeichert.',[back('team_menu')]);
  }});
}
