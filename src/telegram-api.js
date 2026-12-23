// Telegram extensions not exposed by the locked SDK. No raw API paths in errors.
export function extension(bot,method,args){
 if(!['sendWidget','editMessageWidgetData','setMySettings'].includes(method))throw Error('Unbekannte Telegram-Funktion.');
 if(typeof bot[method]==='function')return bot[method](args);
 if(typeof bot._form!=='function')throw Error('Telegram-Erweiterung nicht verfügbar.');
 return bot._form(method,args);
}
export function splitText(input,limit=4000){
 const parts=[];let text=String(input);
 while(text.length>limit){
  let cut=text.lastIndexOf('\n',limit-1)+1;
  if(cut<limit/2)cut=limit;
  if(/[\uD800-\uDBFF]/.test(text[cut-1]))cut--;
  parts.push(text.slice(0,cut));text=text.slice(cut);
 }
 return [...parts,text];
}
export async function sendPlain(bot,chat,text,options={}){
 const parts=splitText(text);
 for(const part of parts.slice(0,-1))await bot.sendMessage(chat,part,{message_thread_id:options?.message_thread_id,disable_notification:true});
 return bot.sendMessage(chat,parts.at(-1),options);
}
export function telegramError(e){
 const status=Number(e.response?.body?.error_code||e.response?.status||e.telegramStatus);
 const retry=Number(e.response?.body?.parameters?.retry_after||e.retryAfter);
 return {telegramStatus:Number.isInteger(status)&&status>=400&&status<=599?status:0,retryAfter:Number.isFinite(retry)&&retry>0?Math.ceil(retry):0};
}
