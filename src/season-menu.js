import {today,dayInfo,saveGame} from './matchday.js';
import {saveExtras,seasonOf,seasonName,seasonTable} from './seasons.js';
import {transact} from './transactions.js';
import {parseDate} from './dates.js';
import {requireThat} from './rules.js';

export async function seasonMenu({p,id,chat,send,ask,peopleChoices,button,back}){
 const now=await today();
 requireThat(String(id)===String(chat),'Nur im privaten Chat.');
 if(p[1]==='table'){
  const y=Number(p[2]||seasonOf(now)),rows=await seasonTable(y);
  return send(chat,['Saison '+seasonName(y)+' · Siege / Niederlagen',...rows.map(r=>r.name+' · '+r.wins+' / '+r.losses+(r.conflict?' ⚠️ Bilanz prüfen':''))].join('\n'),
   [[...(y>2000?[button('Vorherige','season:table:'+(y-1))]:[]),...(y<seasonOf(now)?[button('Nächste','season:table:'+(y+1))]:[])],back('team_menu')].filter(r=>r.length));
 }
 const training=p[1]==='training';
 requireThat(training||p[1]==='guest','Unbekannte Aktion.');
 const people=await peopleChoices();
 return ask(chat,id,{title:training?'Training ohne Wertung':'Spiel gegen externes Team',cancelTo:'team_menu',
  fields:[{key:'date',label:'Datum (TT.MM.JJJJ)',parse:parseDate},
    {key:'people',type:'multi',label:'Mitspieler auswählen',choices:people},
    {key:'event',label:training?'Training oder Trainingslager':'Turnier oder Veranstaltung'},
    {key:'location',label:'Ort',optional:!training},
    ...training?[]:[
     {key:'opponent',label:'Gegnerisches Team'},
     {key:'phase',label:'Turnierphase (bei Freundschaftsspiel überspringen)',optional:true},
     {key:'winner',label:'Ergebnis',choices:[{value:'A',label:'Sieg'},{value:'B',label:'Niederlage'}]}
    ]],
  submit:async(v,k)=>{
   requireThat(v.people?.length&&v.date<=now&&v.date>='2000-01-01','Datum und Teilnehmer prüfen.');
   const {date,event,location,people:ids,phase,opponent,winner}=v;
   if(training)await transact(id,'training',k,async c=>{
    await today(c);
    requireThat((await c.query('SELECT id FROM people WHERE active AND id=ANY($1::int[])',[ids])).rowCount===ids.length,'Personen prüfen.');
    await saveExtras(c,{trainings:[{date,event,location,people:ids}]});
    return {audit:{date,count:ids.length}};
   });
   else await saveGame(id,{date,profile:(await dayInfo(date))?.profile||'standard',a:ids,b:[opponent],winner,
    info:{event,location,phase,tournament:!!phase,final:/^finale$/i.test(phase||''),external:true}},k);
   return send(chat,training?'Teilnahme gespeichert.':'Ergebnis gespeichert.',[back('team_menu')]);
  }});
}
