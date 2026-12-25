import {createHash} from 'node:crypto';

export function emptySide(roster,values){
 const empty=new Set(values.filter(v=>v.metric==='empty_round'&&v.total>0).map(v=>v.subject_id));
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

export const medals={
 triple:['🎯','Hattrick','Drei eigene Treffer in Folge ohne Fehlwurf'],
 solo:['🖐️','Die Hand Gottes','Einzige Person mit Treffern im Spiel'],
 thirst:['🍻','Durststiller','Mindestens zwei Strafbiere in einem Spiel verteilt'],
 streak:['🔥','Lauf des Tages','Drei eigene Spiele am Stück gewonnen'],
 regular:['⚡','Dauerbrenner','Mindestens fünf Spiele an einem Tag']
};
export function awards(m,events=[]){
 const badges=new Map(m.roster.map(r=>[r.id,[]]));
 const get=(r,k)=>m.values?.[r.id]?.[k];
 for(const r of m.roster){
  if(get(r,'distributed')>=2)badges.get(r.id).push('thirst');
  if(!m.recorded_later&&m.metrics?.includes('misses')){
   let run=0;
   for(const e of events){
    if(e.subject_id!==r.id||e.amount!==1)continue;
    if(e.metric==='misses')run=0;
    if(e.metric==='hits'&&++run===3){badges.get(r.id).push('triple');break;}
   }
  }
 }
 // Live games count positive taps. Historical imports require explicit zeros.
 const complete=m.roster.length>0&&m.roster.every(r=>get(r,'hits')!=null||(!m.recorded_later&&m.profile&&m.metrics?.includes('hits')));
 const scorers=m.roster.filter(r=>get(r,'hits')>0);
 if(complete&&scorers.length===1)badges.get(scorers[0].id).push('solo');
 const shutout=!!(complete&&m.winning_side&&scorers.length&&scorers.every(r=>r.side===m.winning_side)&&m.roster.some(r=>r.side!==m.winning_side));
 return {badges,shutout};
}
export function dayAwards(entries){
 const people=new Map();
 for(const r of entries){
  if(!r.person_id)continue;
  const key=r.day+':'+r.person_id;
  if(!people.has(key))people.set(key,{name:r.name,day:r.day,count:0,run:0,badges:[]});
  const p=people.get(key);
  if(++p.count===5)p.badges.push('regular');
  p.run=r.side===r.winning_side?p.run+1:0;
  if(p.run===3&&!p.badges.includes('streak'))p.badges.push('streak');
 }
 return [...people.values()].filter(p=>p.badges.length);
}
export function valueMap(values){
 const result={};
 for(const v of values)(result[v.subject_id]??={})[v.metric]=v.total;
 return result;
}
