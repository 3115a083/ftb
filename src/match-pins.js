import {appButton} from './live.js';
import {db} from './db.js';
import {getMatch,listMatches,metricValues} from './operations.js';
import {telegramHeading} from './groups.js';
const ACTIVE=['live','paused','correction'];
export const pinActive=m=>ACTIVE.includes(m.status);
const title=m=>['A','B'].map(side=>m.roster.filter(r=>r.side===side).map(r=>r.name).join(', ')).join(' gegen ');

// A separate, durable shortcut is never part of the ordinary replaceable UI.
// Only linked participants, assigned helpers and coordinators get private pins.
export async function pinText(m){
 const values=await metricValues(m.id);
 const hits=side=>values.filter(v=>v.metric==='hits'&&m.roster.some(r=>r.id===v.subject_id&&r.side===side)).reduce((n,v)=>n+v.total,0);
 const score=values.some(v=>v.metric==='hits')?' · Treffer '+hits('A')+' : '+hits('B'):'';
 return telegramHeading('📌 Dein aktives Spiel\n'+title(m).slice(0,200)+'\n'+({live:'Läuft',paused:'Pausiert',correction:'Korrektur'})[m.status]+' · Runde '+m.current_round+score);
}
export function matchPins(bot,username){
 const queues=new Map();
 const enabled=typeof bot.pinChatMessage==='function'&&typeof bot.unpinChatMessage==='function';
 async function reconcile(matchId){
  if(!enabled)return;
  const previous=queues.get(matchId)||Promise.resolve();
  const task=previous.catch(()=>{}).then(async()=>{
   const existing=(await db.query('SELECT chat_id,message_id FROM bot_match_pins WHERE match_id=$1',[matchId])).rows;
   const m=await getMatch(matchId);
   const recipients=pinActive(m)?(await db.query(`SELECT DISTINCT s.telegram_id FROM staff s LEFT JOIN people p ON p.id=s.person_id WHERE s.role<>'revoked' AND (s.telegram_id=$1 OR s.telegram_id=$2 OR EXISTS(SELECT 1 FROM match_roster r WHERE r.match_id=$3 AND (r.person_id=s.person_id OR r.team_id=p.team_id)))`,[m.helper_id,m.coordinator_id,m.id])).rows.map(r=>String(r.telegram_id)):[];
   for(const old of existing){
    if(recipients.includes(String(old.chat_id)))continue;
    // Remove only the message we pinned; never unpin unrelated messages.
    let removed=false;
    try{await bot.unpinChatMessage(String(old.chat_id),{message_id:Number(old.message_id)});removed=true;}catch{}
    try{await bot.deleteMessage(String(old.chat_id),Number(old.message_id));removed=true;}catch{}
    if(removed)await db.query('DELETE FROM bot_match_pins WHERE match_id=$1 AND chat_id=$2',[m.id,String(old.chat_id)]);
   }
   for(const chat of recipients){
    if(existing.some(p=>String(p.chat_id)===chat))continue;
    let message;
    try{
     message=await (bot.pinCard||bot.sendMessage.bind(bot))(chat,await pinText(m),{reply_markup:{inline_keyboard:[...appButton(username,m.id),[{text:'▶ Spiel öffnen',callback_data:'pinmatch:'+m.id}]]}});
     if(!Number.isSafeInteger(message?.message_id)||message.message_id<=0)continue;
     await bot.pinChatMessage(chat,message.message_id,{disable_notification:true});
     await db.query('INSERT INTO bot_match_pins(match_id,chat_id,message_id,live_widget) VALUES($1,$2,$3,$4) ON CONFLICT(match_id,chat_id) DO NOTHING',[m.id,chat,message.message_id,!!message.liveWidget]);
    }catch{if(message?.message_id)await bot.deleteMessage(chat,message.message_id).catch(()=>{});}
   }
  });
  queues.set(matchId,task);
  try{await task;}finally{if(queues.get(matchId)===task)queues.delete(matchId);}
 }
 async function refresh(matches=null,chatId=null){
  if(!enabled)return;
  const all=matches||await listMatches(),known=(await db.query('SELECT DISTINCT match_id FROM bot_match_pins WHERE ($1::bigint IS NULL OR chat_id=$1)',[chatId===null?null:String(chatId)])).rows;
  for(const id of new Set([...all.filter(pinActive).map(m=>m.id),...known.map(p=>p.match_id)]))await reconcile(id).catch(()=>{});
 }
 return {reconcile,refresh};
}
