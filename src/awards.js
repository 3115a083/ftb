import {createHash} from 'node:crypto';

export function emptySide(roster,values){
 const empty=new Set(values.filter(v=>v.metric==='empty_round').map(v=>v.subject_id));
 const sides=['A','B'].filter(side=>{
  const team=roster.filter(r=>r.side===side);
  return team.length&&team.every(r=>empty.has(r.id));
 });
 return sides.length===1?sides[0]:null;
}

export function scoreStamp(values){
 const rows=values.map(v=>[v.subject_id,v.metric,v.total]).sort();
 return createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0,16);
}

import {db} from './db.js';
import {z} from 'zod';
const defaults=[
 ['parade','🧤','Glanzparade','Eine Glanzparade im Spiel','parade'],
 ['triple','🎯','Hattrick','Treffer in aufeinanderfolgenden Wurfrunden','hit_run',3],
 ['sniper','🏹','Scharfschütze','Treffer in aufeinanderfolgenden Wurfrunden','hit_run',5],
 ['solo','🖐️','Die Hand Gottes','Einzige Person mit Treffern im Spiel','solo'],
 ['thirst','🍻','Durststiller','Strafbiere in einem Spiel verteilt','distributed',2],
 ['fast','💨','Schluckspecht','Beim ersten Teamtreffer leer','first'],
 ['streak','🔥','Lauf des Tages','Siege in Folge am Spieltag','win_run',3],
 ['regular','⚡','Süchtig','Spiele am selben Tag','games',5],
 ['perfect','🛡️','Unbesiegbar','Spiele an einem Tag, alle gewonnen','perfect',5],
 ['return','🌅','Auferstanden aus Ruinen','Niederlagen am Stück vor einem Sieg','comeback',3],
 ['shutout','⚡','Knechtung','Sieg ohne Gegentreffer','shutout']
];
export const standard=defaults.map(([id,icon,name,description,condition,threshold=1])=>({id,icon,name,description,condition,threshold,enabled:true}));
const safe=n=>z.string().trim().min(1).max(n).regex(/^[^<>\x00-\x1f]+$/u);
export const definitions=z.array(z.strictObject({
 id:z.string().regex(/^[a-z][a-z0-9_]{0,24}$/),icon:safe(12),name:safe(55),description:safe(180),
 condition:z.enum([...new Set(standard.map(x=>x.condition)), 'hits','received']),threshold:z.number().int().min(1).max(1000),enabled:z.boolean()
})).min(1).max(32).refine(a=>new Set(a.map(x=>x.id)).size===a.length&&a.filter(x=>x.condition==='shutout').length<=1);
export async function catalog(){
 return (await db.query('SELECT definitions FROM ftb_content WHERE id=1')).rows[0]?.definitions??standard;
}
export function awards(m,events=[],defs=standard){
 const badges=new Map(m.roster.map(r=>[r.id,[]]));
 const get=(r,k)=>m.values?.[r.id]?.[k];
 const complete=m.roster.length>0&&m.roster.every(r=>get(r,'hits')!=null||(!m.recorded_later&&m.profile&&m.metrics?.includes('hits')));
 const scorers=m.roster.filter(r=>get(r,'hits')>0);
 const event=defs.find(d=>d.enabled&&d.condition==='shutout');
 const shutout=!!(event&&complete&&m.winning_side&&scorers.length&&scorers.every(r=>r.side===m.winning_side)&&m.roster.some(r=>r.side!==m.winning_side));
 for(const r of m.roster){
  let longest=0,run=0,last=0;
  if(!m.recorded_later)for(const e of events){
   if(e.subject_id!==r.id||e.amount!==1||e.metric!=='hits'||!e.round_no||last===e.round_no)continue;
   run=last+1===e.round_no?run+1:1;
   last=e.round_no;longest=Math.max(longest,run);
  }
  const scores={parade:get(r,'parade'),hit_run:longest,distributed:get(r,'distributed'),received:get(r,'received'),hits:get(r,'hits'),
   first:Number(get(r,'empty_round')===1),solo:Number(complete&&scorers.length===1&&scorers[0]===r)};
  for(const d of defs)if(d.enabled&&scores[d.condition]>=d.threshold)badges.get(r.id).push(d.id);
 }
 return {badges,shutout,event};
}
export function dayAwards(entries,defs=standard){
 const people=new Map();
 for(const r of entries){
  if(!r.person_id)continue;
  const key=r.day+':'+r.person_id;
  if(!people.has(key))people.set(key,{id:r.person_id,name:r.name,day:r.day,games:0,run:0,win_run:0,losses:0,comeback:0,badges:[]});
  const p=people.get(key);
  p.games++;
  if(r.side===r.winning_side){
   p.win_run=Math.max(p.win_run,++p.run);p.comeback=Math.max(p.comeback,p.losses);p.losses=0;
  }else{p.run=0;p.losses++}
  p.perfect=p.run===p.games?p.games:0;
 }
 for(const p of people.values())for(const d of defs)if(d.enabled&&['games','win_run','perfect','comeback'].includes(d.condition)&&p[d.condition]>=d.threshold)p.badges.push(d.id);
 return [...people.values()].filter(p=>p.badges.length);
}
export function valueMap(values){
 const result={};
 for(const v of values)(result[v.subject_id]??={})[v.metric]=v.total;
 return result;
}
