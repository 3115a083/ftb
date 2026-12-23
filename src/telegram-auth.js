import {createHmac,timingSafeEqual} from 'node:crypto';
export function verifyTelegram(raw,token,now=Date.now()){
 if(!token||typeof raw!=='string'||raw.length>8192)return null;
 const fields=new URLSearchParams(raw),hash=fields.get('hash');
 if(!/^[a-f0-9]{64}$/.test(hash)||new Set(fields.keys()).size!==fields.size)return null;
 fields.delete('hash');fields.sort();
 const data=Array.from(fields,([k,v])=>k+'='+v).join('\n');
 const secret=createHmac('sha256','WebAppData').update(token).digest();
 if(!timingSafeEqual(Buffer.from(hash,'hex'),createHmac('sha256',secret).update(data).digest()))return null;
 const age=now/1000-Number(fields.get('auth_date'));
 if(!Number.isFinite(age)||age< -30||age>300)return null;
 let user;try{user=JSON.parse(fields.get('user'))}catch{return null}
 return Number.isSafeInteger(user?.id)&&user.id>0?{id:user.id,start:fields.get('start_param')}:null;
}
