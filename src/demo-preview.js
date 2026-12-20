import { METRICS, rankPeople } from './rules.js';
import { periodFilter } from './statistics.js';

// Preview records never enter people, match_ops, metric_events or the real statistics.
export function demoPreview(mode,timezone){
 const turbo=mode==='turbo';
 const names=turbo?['Test · Alex','Test · Jona','Test · Kim','Test · Sam']:['Test · Nord','Test · Süd','Test · Ost','Test · West'];
 const date=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const pairs=turbo?[[[0,1],[2,3]],[[0,2],[1,3]],[[0,3],[1,2]]]:[[[0],[1]],[[2],[3]],[[0],[2]],[[1],[3]]];
 const rows=names.map((name,i)=>({id:i+1,name,played:0,wins:0,losses:0,metrics:{},measured:{}}));
 const matches=[];
 for(let i=0;i<8;i++){
  const [a,b]=pairs[i%pairs.length],status=i<5?'finished':i===5?'live':i===6?'assigned':'planned',winning_side=status==='finished'?(i%3===0?'B':'A'):null;
  const roster=[...a.map(n=>({n,side:'A'})),...b.map(n=>({n,side:'B'}))].map(({n,side},r)=>({id:r+1,name:names[n],side,n}));
  const values=Object.fromEntries(roster.map(r=>[r.id,{hits:(i+r.n)%5+2,misses:(i+r.n)%3+1,received:(i+r.n)%3,distributed:(i+r.n+1)%3,empty_round:4+(i+r.n)%4}]));
  if(winning_side)for(const r of roster){const row=rows[r.n];row.played++;if(r.side===winning_side)row.wins++;else row.losses++;for(const k of Object.keys(METRICS)){row.metrics[k]=(row.metrics[k]||0)+values[r.id][k];row.measured[k]=(row.measured[k]||0)+1;}}
  matches.push({id:'demo-'+i,is_demo:true,status,winning_side,roster,values,metrics:Object.keys(METRICS),field_name:turbo?null:'Testfeld '+(i%2+1),session_name:turbo?'Beispielspieltag':null,round_label:turbo?null:'Beispielgruppe',played_on:date,current_round:3});
 }
 for(const r of rows)if(r.measured.empty_round)r.metrics.empty_round/=r.measured.empty_round;
 return {matches,rows:rankPeople(rows,1,[]),period:periodFilter({},timezone)};
}
