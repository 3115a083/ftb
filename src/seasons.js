import {z} from 'zod';
import {db} from './db.js';
import {requireThat} from './rules.js';
import {displayDate} from './dates.js';

const person=z.number().int().positive().max(2147483647);
export const title=z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f]+$/);
const amount=z.number().int().min(0).max(100000);
export const seasonFields={
 trainings:z.array(z.strictObject({date:z.iso.date(),location:title,event:title,people:z.array(person).min(1).max(100)})).max(100).default([]),
 profiles:z.array(z.strictObject({person,position:title,role:title,number:z.number().int().min(0).max(999)})).max(100).default([]),
 seasons:z.array(z.strictObject({
  season:z.number().int().min(2000).max(2199),person,wins:amount,losses:amount,
  through:z.iso.date().optional(),hitRate:z.number().min(0).max(100).optional(),
  rounds:z.number().positive().max(10000).optional(),seconds:z.number().positive().max(3600).optional(),
  penalties:amount.optional(),bonus:amount.optional(),tournaments:amount.optional(),
  titles:amount.optional(),tournamentGames:amount.optional()
 })).max(100).default([])
};
export const seasonOf=date=>Number(date.slice(0,4))-(date.slice(5,7)<'07'?1:0);
export const seasonName=y=>y+'/'+String(y+1).slice(-2);
export function ratings(s){
 const {rounds,seconds,bonus,hitRate,penalties,tournamentGames,titles,wins,losses}=s;
 const score=x=>Number.isFinite(x)?Math.round(x):null;
 return {
  Wurfgenauigkeit:score(hitRate+45),
  Wurftechnik:score(hitRate+bonus*3+25),
  Trinkgeschwindigkeit:rounds?score(100/rounds+55):null,
  Flaschensicherheit:score(20-3*penalties+100*wins/(wins+losses)+Math.ceil(10-rounds)),
  Laufgeschwindigkeit:seconds?score(100/seconds+60):null,
  Erfahrung:score(60+tournamentGames+titles)
 };
}
export async function inspectExtras(c,data,name,now,lines){
 const seen=new Set(),check=k=>{requireThat(!seen.has(k),'Doppelter Eintrag.');seen.add(k)};
 for(const t of data.trainings||[]){
  requireThat(t.date<=now&&t.date>='2000-01-01','Ungültiger Trainingstag.');
  for(const id of t.people)check(JSON.stringify([t.date,t.location,t.event,id]));
  lines.push([displayDate(t.date),t.event,t.location,'Teilnahme ohne Wertung',t.people.map(name).join(', ')].join(' · '));
 }
 for(const p of data.profiles||[]){
  check('p'+p.person);
  const old=(await c.query('SELECT details FROM player_profiles WHERE person_id=$1',[p.person])).rows[0];
  lines.push([name(p.person),p.position,p.role,'Nr. '+p.number,old?.details?.role?'ersetzt '+Object.values(old.details).join(' / '):''].filter(Boolean).join(' · '));
 }
 for(const s of data.seasons||[]){
  check('s'+s.person+':'+s.season);
  requireThat(s.season<=seasonOf(now)&&(!s.through||s.through<=now&&seasonOf(s.through)===s.season)
    &&!(s.titles>s.tournaments),'Saison oder Stichtag ungültig.');
  const old=(await c.query('SELECT data FROM season_snapshots WHERE person_id=$1 AND season=$2',[s.person,s.season])).rows[0];
  const metrics={hitRate:'Treffer %',rounds:'Runden',seconds:'Sekunden',penalties:'Strafbiere',bonus:'Bonus',tournaments:'Turniere',titles:'Titel',tournamentGames:'Turnierspiele'};
  lines.push([name(s.person),seasonName(s.season),s.wins+' S / '+s.losses+' N',s.through?'inkl. aller Spiele bis '+displayDate(s.through):'nur Vergleich',
   ...Object.keys(metrics).filter(k=>s[k]!=null).map(k=>metrics[k]+' '+s[k]),old?'ersetzt '+old.data.wins+' S / '+old.data.losses+' N':''].filter(Boolean).join(' · '));
 }
}
export async function saveExtras(c,v){
 for(const t of v.trainings||[])await c.query('INSERT INTO training_attendance SELECT $1,$2,$3,unnest($4::int[]) ON CONFLICT DO NOTHING',[t.date,t.location,t.event,t.people]);
 for(const {person,...details} of v.profiles||[])await c.query(`INSERT INTO player_profiles(person_id,details) VALUES($1,$2)
  ON CONFLICT(person_id) DO UPDATE SET details=excluded.details,revision=player_profiles.revision+1`,[person,JSON.stringify(details)]);
 for(const s of v.seasons||[])await c.query('INSERT INTO season_snapshots VALUES($1,$2,$3) ON CONFLICT(person_id,season) DO UPDATE SET data=excluded.data',[s.person,s.season,JSON.stringify(s)]);
}
export async function seasonTable(year,c=db){
 requireThat(Number.isInteger(year)&&year>=2000&&year<=2199,'Ungültige Saison.');
 const args=[year+'-07-01',(year+1)+'-07-01'];
 const people=(await c.query(`SELECT p.id,p.name,p.public_path,s.data FROM people p LEFT JOIN season_snapshots s
 ON s.person_id=p.id AND s.season=$1`,[year])).rows;
 const games=(await c.query(`SELECT r.person_id,m.played_on::text AS played_on,m.winning_side=r.side won,m.event_info info
 FROM match_roster r JOIN match_ops m ON m.id=r.match_id WHERE m.session_id IS NOT NULL AND m.status='finished'
 AND r.person_id IS NOT NULL AND m.played_on BETWEEN $1 AND ($2::date-1)`,args)).rows;
 const attendance=(await c.query('SELECT person_id,played_on::text AS played_on,location,event FROM training_attendance WHERE played_on>=$1 AND played_on<$2 ORDER BY played_on',args)).rows;
 const byId=new Map(people.map(p=>[p.id,{...p,training:[],wins:0,losses:0,coveredWins:0,coveredLosses:0,cupGames:0,cupWins:0}]));
 for(const t of attendance)byId.get(t.person_id)?.training.push(t);
 for(const g of games){
  const r=byId.get(g.person_id);if(!r)continue;
  if(g.info?.tournament){r.cupGames++;if(g.won&&g.info.final)r.cupWins++}
  r[g.won?'wins':'losses']++;
  if(g.played_on<=r.data?.through)r[g.won?'coveredWins':'coveredLosses']++;
 }
 const rows=[];
 for(const r of byId.values()){
  const s=r.data;
  if(!s&&!r.training.length&&!r.wins&&!r.losses)continue;
  r.recorded=r.wins+r.losses;
  r.conflict=!!s?.through&&(s.wins<r.coveredWins||s.losses<r.coveredLosses);
  if(s?.through&&!r.conflict){
   r.wins+=s.wins-r.coveredWins;r.losses+=s.losses-r.coveredLosses;
  }
  r.played=r.wins+r.losses;
  r.rate=r.played?r.wins/r.played:null;
  r.attributes=ratings(s?{...s,tournamentGames:s.tournamentGames??r.cupGames,titles:s.titles??r.cupWins}:{tournamentGames:r.cupGames,titles:r.cupWins});
  rows.push(r);
 }
 if(!(await c.query('SELECT turbo_ranking FROM event_control WHERE id=1')).rows[0].turbo_ranking)
  return rows.sort((a,b)=>a.name.localeCompare(b.name,'de')||a.id-b.id);
 return rows.sort((a,b)=>(b.rate??-1)-(a.rate??-1)||b.played-a.played||a.name.localeCompare(b.name,'de'));
}
