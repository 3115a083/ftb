import {db} from './db.js';
import {telegramHeading,pinnedGroup} from './groups.js';
import {getMatch,metricValues} from './operations.js';
import {events} from './transactions.js';
export function appButton(username,id){
 const name=process.env.MINI_APP_NAME;
 if(!/^\w{3,30}$/.test(name||'')||!/^\w+$/.test(username||''))return [];
 return [[{text:'📱 '+(id?'Spiel':'App')+' öffnen',url:'https://t.me/'+username+'/'+name+(id?'?startapp=game_'+id:'')}]];
}
export async function liveCard(bot,username,chat,manual=false){
 const group=(await db.query('SELECT * FROM telegram_groups WHERE chat_id=$1',[chat])).rows[0];
 if(!manual&&(!group?.updates||pinnedGroup()&&String(chat)!==pinnedGroup()))return;
 const matches=(await db.query("SELECT id FROM match_ops WHERE status IN ('live','paused','correction') ORDER BY id DESC LIMIT 6")).rows;
 const lines=[],rows=[];
 for(const {id} of matches){
  const m=await getMatch(id),values=await metricValues(id);
  const side=s=>m.roster.filter(x=>x.side===s).map(x=>x.name).join(', ').slice(0,100);
  const hits=s=>values.filter(v=>v.metric==='hits'&&m.roster.some(x=>x.side===s&&x.id===v.subject_id)).reduce((n,v)=>n+v.total,0);
  lines.push((m.status==='live'?'▶ Läuft':m.status==='paused'?'⏸ Pause':'Korrektur')+' · #'+id+' · Runde '+m.current_round+'\n'+side('A')+' gegen '+side('B')+(values.some(v=>v.metric==='hits')?'\nTreffer '+hits('A')+' : '+hits('B'):''));
  for(const [b] of appButton(username,id))rows.push([{...b,text:'📱 Spiel #'+id+' öffnen'}]);
 }
 if(!rows.length)rows.push(...appButton(username));
 const text=await telegramHeading(lines.join('\n\n')||'Zurzeit läuft kein Spiel.');
 const opts=rows.length?{reply_markup:{inline_keyboard:rows}}:{};
 if(group?.live_message&&!manual){
  if(group.live_body===text)return;
  await bot.editMessageText(text,{chat_id:chat,message_id:Number(group.live_message),...opts});
 }else{
  const result=await bot.sendMessage(chat,text,{...opts,disable_notification:true});
  if(group?.updates&&result?.message_id)await db.query('UPDATE telegram_groups SET live_message=$2 WHERE chat_id=$1',[chat,result.message_id]);
 }
 if(group?.updates)await db.query('UPDATE telegram_groups SET live_body=$2 WHERE chat_id=$1',[chat,text]);
}
export function listenLive(bot,username){
 let timer,dirty=false;
 const changed=new Set();
 events.on('match',id=>{
  if(id)changed.add(id);
  if(timer){dirty=true;return;}
  timer=setTimeout(async()=>{
   try{
    const ids=[...changed];changed.clear();
    if(bot.updateCard&&ids.length){
     const {pinText,pinActive}=await import('./match-pins.js');
     for(const mid of ids){
      const pins=(await db.query("SELECT p.chat_id,p.message_id FROM bot_match_pins p JOIN staff s ON s.telegram_id=p.chat_id WHERE p.match_id=$1 AND p.live_widget AND s.role<>'revoked' AND s.notify_games",[mid])).rows;
      if(!pins.length)continue;
      const m=await getMatch(mid);if(!pinActive(m))continue;
      const body=await pinText(m);
      await Promise.allSettled(pins.map(p=>bot.updateCard(String(p.chat_id),Number(p.message_id),body)));
     }
    }
    for(const g of (await db.query('SELECT chat_id FROM telegram_groups WHERE updates')).rows)await liveCard(bot,username,g.chat_id).catch(()=>console.warn('Live-Anzeige nicht erreichbar. /live erneut senden.'))}
   catch{console.warn('Live-Aktualisierung fehlgeschlagen.')}finally{timer=null;if(dirty){dirty=false;events.emit('match')}}
  },1600);timer.unref();
 });
}
