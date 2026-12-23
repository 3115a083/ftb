import {extension} from './telegram-api.js';
// Fixed widget markup. Only plain text is supplied by the instance.
const html='<style>body{font:15px/1.5 system-ui;margin:10px;white-space:pre-wrap}summary{font-weight:bold;cursor:pointer}</style><details open><summary>Spielübersicht</summary><div id="data"></div></details><script>function render(){document.getElementById("data").textContent=TelegramWidget.chatData}TelegramWidget.onEvent("chatDataChanged",render);render();TelegramWidget.ready()</script>';
export async function pinCard(bot,chat,text,options){
 if(process.env.FTB_MODERN==='1'&&Number(chat)>0&&Buffer.byteLength(text)<=1024){
  try{
   const message=await extension(bot,'sendWidget',{...options,chat_id:chat,html,chat_data:text,allow_queries:false,disable_notification:true});
   return {message_id:message.message_id,liveWidget:true};
  }catch{ /* Telegram API without widgets */ }
 }
 return bot.sendMessage(chat,text,options);
}
export async function summary(bot,chat,text,options){
 if(process.env.FTB_MODERN==='1'&&Number(chat)>0){
  try{
   if(Buffer.byteLength(text)<=1024)return await extension(bot,'sendWidget',{...options,chat_id:chat,html,chat_data:text,allow_queries:false});
   const escaped=text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
   return await bot.sendRichMessage(chat,{html:'<pre>'+escaped+'</pre>'},options);
  }catch{ /* Older clients and self-hosted API servers */ }
 }
 return bot.sendMessage(chat,text,options);
}
export function inlineLinks(bot){
 const url=process.env.FTB_SHARE_URL;
 if(!url||new URL(url).protocol!=='https:')return;
 bot.on('inline_query',q=>bot.answerInlineQuery(q.id,[{type:'article',id:'schedule',title:'Öffentlichen Spielplan teilen',input_message_content:{message_text:new URL('/spielplan',url).href}},{type:'article',id:'stats',title:'Öffentliche Statistik teilen',input_message_content:{message_text:new URL('/statistik',url).href}}],{cache_time:60,is_personal:true}).catch(()=>{}));
}
