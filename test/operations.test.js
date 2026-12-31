import {metricValues} from "../src/operations.js";
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import { database } from './harness.js';
import { migrate } from '../src/db.js';
import { actor, setup, createTurbo, getMatch, matchAction, metricAction, closeField, syncGames, repairPreview, repairResult } from '../src/operations.js';
import { changeRole, requestAdmission, setEventPassword, approveAdmission } from '../src/auth.js';
import { turboStats, statisticsCsv } from '../src/statistics.js';
import { statisticsPdf } from '../src/pdf.js';
import { createBotController } from '../src/bot.js';
import { buttonLabel } from '../src/bot-labels.js';
const matchesLabel=(actual,expected)=>actual===expected||actual.replace(/^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}]\uFE0F?|0️⃣)\s+/u,'')===expected;
let db,stop;
before(async()=>{({db,stop}=await database());});
after(async()=>{await stop();});
beforeEach(async()=>{
 await db.query('TRUNCATE tg_outbox,bot_drafts,tg_receipts,group_invites,telegram_groups,bot_ui_messages,bot_match_pins,site_sessions,site_accounts,site_challenges,teams,people,staff,fields,turbo_sessions,match_ops,match_roster,metric_events,join_requests,login_limits,operation_requests,audit_log,event_control RESTART IDENTITY CASCADE');
 await db.query('INSERT INTO event_control(id) VALUES(1)');
 await db.query("INSERT INTO staff(telegram_id,display_name,role) VALUES(1,'Admin','admin'),(2,'Leitung','lead'),(3,'Helfer','helper'),(4,'Helfer zwei','helper')");
 await db.query('UPDATE settings SET winner_team_id=NULL,tournament_finished=false,demo_enabled=false,logo=NULL');
});
let seq=0;const key=()=>`test-${++seq}`;
async function fixture({guest=false}={}){
 await db.query("UPDATE event_control SET mode='turbo' WHERE id=1");
 const alice=await setup(1,'person_add',{name:'Alice'},key()),bob=await setup(1,'person_add',{name:'Bob'},key());
 await setup(1,'person_link',{userId:'3',personId:alice.id},key());await setup(1,'person_link',{userId:'4',personId:bob.id},key());
 const field=await setup(1,'field_add',{name:'Feld Nord'},key());
 const session=await setup(1,'session_add',{name:'Turbo',minGames:1},key());
 const game=await createTurbo(2,{sessionId:session.id,sideA:[{personId:alice.id},...(guest?[{guestName:'Gast nur Runde 1'}]:[])],sideB:[{personId:bob.id}],coordinatorId:'3'},key());
 await matchAction(2,game.id,'assign',{fieldId:field.id,helperId:'2'},key());await matchAction(2,game.id,'start',{},key());
 return {alice,bob,field,session,game};
}
test('additive migration is repeatable and keeps existing team results',async()=>{
 const a=await setup(1,'team_add',{name:'A'},key()),b=await setup(1,'team_add',{name:'B'},key());
 await db.query("INSERT INTO games(home_team_id,away_team_id,winner_team_id,status) VALUES($1,$2,$1,'finished')",[a.id,b.id]);
 await migrate();await syncGames();assert.equal((await db.query('SELECT winner_team_id FROM games')).rows[0].winner_team_id,a.id);
});
test('guests are round-local, aggregate separately, and never enter personal rankings',async()=>{
 const f=await fixture({guest:true}),m=await getMatch(f.game.id),alice=m.roster.find(x=>x.person_id===f.alice.id),guest=m.roster.find(x=>x.guest_name);
 await metricAction(3,m.id,alice.id,'hits','add',key());
 await metricAction(3,m.id,guest.id,'received','add',key());
 await metricAction(3,m.id,0,'round','add',key());await metricAction(3,m.id,alice.id,'empty_round','add',key());
 await metricAction(3,m.id,alice.id,'received','zero',key());
 await matchAction(3,m.id,'report',{side:'A'},key());
 assert.equal((await turboStats(f.session.id)).rows.length,0);
 await assert.rejects(()=>matchAction(3,m.id,'approve',{},key()),/Turnierleitung/);
 await matchAction(2,m.id,'approve',{},key());
 const stats=await turboStats(f.session.id);assert.equal(stats.rows.length,2);assert.equal(stats.guests.played,1);assert.equal(stats.guests.metrics.received,1);
 assert.equal(stats.rows.find(x=>x.id===f.alice.id).metrics.empty_round,1);assert.equal(stats.rows.find(x=>x.id===f.alice.id).metrics.received,0);
 assert.equal((await db.query('SELECT * FROM people')).rows.length,2);assert.match(statisticsCsv(stats),/Gäste gemeinsam/);
 const next=await createTurbo(2,{sessionId:f.session.id,sideA:[{personId:f.alice.id}],sideB:[{personId:f.bob.id}]},key());assert.equal((await getMatch(next.id)).roster.some(x=>x.guest_name),false);
 const pdf=await statisticsPdf(stats);assert.equal(pdf.subarray(0,4).toString(),'%PDF');
});
test('participants cannot change other people, but coordinator handles guests and rounds',async()=>{
 const f=await fixture({guest:true}),m=await getMatch(f.game.id),bob=m.roster.find(x=>x.person_id===f.bob.id);
 await assert.rejects(()=>metricAction(3,m.id,bob.id,'hits','add',key()),/eigene Werte/);
 await assert.rejects(()=>metricAction(4,m.id,0,'round','add',key()),/Runden/);
 await metricAction(4,m.id,bob.id,'hits','add',key());
});
test('replayed Telegram update counts once, separate clicks count twice, own undo is audited',async()=>{
 const f=await fixture(),m=await getMatch(f.game.id),subject=m.roster[0].id,k=key();
 await metricAction(3,m.id,subject,'hits','add',k);await metricAction(3,m.id,subject,'hits','add',k);
 await metricAction(3,m.id,subject,'hits','add',key());
 let rows=(await db.query("SELECT * FROM metric_events WHERE metric='hits' AND undone_by IS NULL")).rows;assert.equal(rows.length,2);
 await metricAction(3,m.id,0,'_','undo',key());rows=(await db.query('SELECT * FROM metric_events WHERE undone_by IS NOT NULL')).rows;assert.equal(rows.length,1);
});
test('pause and field closure reserve the field and prevent unapproved resume',async()=>{
 const f=await fixture();await matchAction(2,f.game.id,'helper',{helperId:'3'},key());
 await matchAction(3,f.game.id,'pause',{},key());await closeField(2,f.field.id,'pause',key());
 await assert.rejects(()=>matchAction(3,f.game.id,'resume',{},key()),/geschlossen/);
 await assert.rejects(()=>metricAction(3,f.game.id,0,'round','add',key()),/verändert/);
 await closeField(2,f.field.id,'open',key());await matchAction(3,f.game.id,'resume',{},key());assert.equal((await getMatch(f.game.id)).status,'live');
 await matchAction(3,f.game.id,'report',{side:'B'},key());
 const another=await createTurbo(2,{sessionId:f.session.id,sideA:[{guestName:'X'}],sideB:[{guestName:'Y'}]},key());
 await assert.rejects(()=>matchAction(2,another.id,'assign',{fieldId:f.field.id,helperId:'2'},key()),/belegt/);
 await matchAction(2,f.game.id,'approve',{},key());await matchAction(2,another.id,'assign',{fieldId:f.field.id,helperId:'2'},key());
});
test('classic helper own-team assignment is rejected',async()=>{
 const a=await setup(1,'team_add',{name:'A'},key()),b=await setup(1,'team_add',{name:'B'},key());
 const person=await setup(1,'person_add',{name:'Playing helper',teamId:a.id},key());await setup(1,'person_link',{userId:'3',personId:person.id},key());
 await db.query('INSERT INTO games(home_team_id,away_team_id) VALUES($1,$2)',[a.id,b.id]);await syncGames();const mid=(await db.query('SELECT id FROM match_ops')).rows[0].id;
 const field=await setup(1,'field_add',{name:'Court'},key());await assert.rejects(()=>matchAction(2,mid,'assign',{fieldId:field.id,helperId:'3'},key()),/eigenen Teams/);
});
test('roles cannot self-escalate and the last administrator cannot be removed',async()=>{
 await assert.rejects(()=>changeRole(2,3,'admin',key()),/Administratoren/);
 await assert.rejects(()=>changeRole(1,1,'revoked',key()),/letzte Administrator/);
 await changeRole(1,2,'admin',key());await changeRole(1,1,'lead',key());assert.equal((await actor(2)).role,'admin');
});
test('shared password only creates a pending request, throttles persist, rotation invalidates pending requests',async()=>{
 await setEventPassword(1,'Example test password 43!',key());
 assert.equal(await requestAdmission({id:9,first_name:'New'},'Example test password 43!'),true);
 assert.equal(await actor(9),undefined);
 await approveAdmission(2,9,null,key());assert.equal((await actor(9)).role,'helper');
 assert.equal(await requestAdmission({id:10,first_name:'Pending'},'Example test password 43!'),true);
 await setEventPassword(2,'New example password 91!',key());await assert.rejects(()=>approveAdmission(2,10,null,key()),/gültig/);
 assert.equal(await requestAdmission({id:11,first_name:'Bad'},'incorrect-password'),false);
 const before=(await db.query("SELECT count FROM login_limits WHERE key='11'")).rows[0].count;
 assert.equal(await requestAdmission({id:11,first_name:'Bad'},'incorrect-password'),false);
 assert.equal((await db.query("SELECT count FROM login_limits WHERE key='11'")).rows[0].count,before);
 const audits=(await db.query('SELECT details FROM audit_log')).rows;assert.ok(!JSON.stringify(audits).includes('Example test password'));
});
test('stale approvals and revoked helpers cannot change state',async()=>{
 const f=await fixture(),before=await getMatch(f.game.id);await matchAction(3,f.game.id,'report',{side:'A',version:before.version},key());
 await assert.rejects(()=>matchAction(2,f.game.id,'approve',{version:before.version},key()),/Veralteter/);
 await matchAction(2,f.game.id,'approve',{},key());await assert.rejects(()=>matchAction(2,f.game.id,'approve',{},key()),/bearbeitet/);
 await changeRole(2,3,'revoked',key());await assert.rejects(()=>metricAction(3,f.game.id,0,'round','add',key()),/Berechtigung/);
});
test('repair previews protect against changed dependencies and preserve annulled results in audit',async()=>{
 const a=await setup(1,'team_add',{name:'A'},key()),b=await setup(1,'team_add',{name:'B'},key());
 await db.query("INSERT INTO games(home_team_id,away_team_id,winner_team_id,status,phase,round_no,round_label) VALUES($1,$2,$1,'finished','group',1,'Gruppe'),($1,$2,$1,'finished','knockout',2,'Finale')",[a.id,b.id]);await syncGames();
 const mid=(await db.query("SELECT o.id FROM match_ops o JOIN games g ON g.id=o.game_id WHERE g.phase='group'")).rows[0].id;
 const preview=await repairPreview(mid);assert.equal(preview.affected.length,1);
 await assert.rejects(()=>repairResult(3,mid,{side:'B',reason:'wrong',token:preview.token},key()),/Turnierleitung/);
 await db.query('UPDATE match_ops SET version=version+1 WHERE id=$1',[preview.affected[0].id]);
 await assert.rejects(()=>repairResult(2,mid,{side:'B',reason:'wrong',token:preview.token},key()),/Auswirkungen/);
 const fresh=await repairPreview(mid);await repairResult(2,mid,{side:'B',reason:'Verwechslung geprüft',token:fresh.token},key());
 assert.equal((await getMatch(fresh.affected[0].id)).status,'cancelled');
 const log=(await db.query("SELECT details FROM audit_log WHERE action='result_repaired'")).rows[0].details;assert.equal(log.annulled[0].winner_team_id,a.id);
});
test('bot role menus, real quick action path and stale draft rejection',async()=>{
 const f=await fixture();const sent=[];const bot={sendMessage:async(chat,text,options)=>{sent.push({chat,text,options});return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{},sendDocument:async()=>{}};
 const controller=createBotController(bot),q=(data,id=3)=>({id:key(),data,from:{id,first_name:'Helfer'},message:{chat:{id,type:'private'}}});
 await controller.onCallback(q('home'));assert.ok(!sent.at(-1).options.reply_markup.inline_keyboard.flat().some(b=>b.text==='Verwaltung'));
 await controller.onCallback(q('subject:'+f.game.id+':'+(await getMatch(f.game.id)).roster[0].id));assert.match(sent.at(-1).text,/Alice/);assert.ok(sent.at(-1).options.reply_markup.inline_keyboard.some(row=>row[1]?.text==='-1'));
 await controller.onCallback(q('p:title'));assert.match(sent.at(-1).text,/Turnierleitung/);
 await controller.onCallback(q('p:title',2));const token=controller.drafts.get('2').nonce;
 await controller.onMessage({message_id:20,from:{id:2},chat:{id:2,type:'private'},text:'New title'});
 await controller.onCallback(q('abort',2));await controller.onCallback(q('form:save:'+token,2));assert.match(sent.at(-1).text,/Veralteter/);
});
test('PostgreSQL serializes concurrent metric requests and duplicate approvals',{skip:!process.env.DATABASE_URL},async()=>{
 const f=await fixture(),m=await getMatch(f.game.id),subject=m.roster[0].id;
 await Promise.all(Array.from({length:10},()=>metricAction(3,m.id,subject,'hits','add',key())));
 assert.equal(Number((await db.query("SELECT sum(amount) n FROM metric_events WHERE metric='hits'")).rows[0].n),10);
 await matchAction(3,m.id,'report',{side:'A'},key());const results=await Promise.allSettled([matchAction(1,m.id,'approve',{},key()),matchAction(2,m.id,'approve',{},key())]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
});

test('public statistics, PDF and CSV use approved data without Telegram identities',async()=>{
 const f=await fixture({guest:true});await matchAction(3,f.game.id,'report',{side:'B'},key());await matchAction(2,f.game.id,'approve',{},key());
 const { app }=await import('../src/index.js');const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try{
  const base=`http://127.0.0.1:${server.address().port}`;
  const html=await fetch(base+'/statistik?s='+f.session.id).then(r=>r.text());assert.match(html,/Gäste gemeinsam/);assert.match(html,/Bob/);assert.ok(!html.includes('telegram_id'));
  const csv=await fetch(base+`/statistik/${f.session.id}.csv`);assert.match(csv.headers.get('content-type'),/text\/csv/);assert.match(await csv.text(),/Gäste gemeinsam/);
  const pdf=await fetch(base+`/statistik/${f.session.id}.pdf`);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF');
  assert.equal((await fetch(base+'/turnier.pdf')).status,404);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('a completed session rejects starting a remaining planned match',async()=>{
 const f=await fixture();await matchAction(3,f.game.id,'report',{side:'A'},key());await matchAction(2,f.game.id,'approve',{},key());
 const next=await createTurbo(2,{sessionId:f.session.id,sideA:[{personId:f.alice.id}],sideB:[{personId:f.bob.id}]},key());await setup(2,'session_finish',{id:f.session.id},key());
 await assert.rejects(()=>matchAction(2,next.id,'assign',{fieldId:f.field.id,helperId:'2'},key()),/beendet/);
});

test('classic approval controls standings and final propagation atomically',async()=>{
 const {standings}=await import('../src/tournament.js');const teams=[];
 for(const name of ['AA','AB','BA','BB'])teams.push(await setup(1,'team_add',{name},key()));
 for(let i=0;i<teams.length;i++)await setup(1,'team_edit',{id:teams[i].id,field:'group_name',value:i<2?'A':'B'},key());
 await setup(2,'group_games',{},key());const field=await setup(2,'field_add',{name:'Finalfeld'},key());
 for(const row of (await db.query('SELECT id FROM match_ops ORDER BY id')).rows){
  await matchAction(2,row.id,'assign',{fieldId:field.id,helperId:'3'},key());await matchAction(3,row.id,'start',{},key());await matchAction(3,row.id,'report',{side:'A'},key());
  assert.ok((await standings()).flatMap(g=>g.teams).every(t=>t.wins===0)||row.id>1);
  await matchAction(2,row.id,'approve',{},key());
 }
 await setup(2,'knockout',{mode:'bo3'},key());
 for(let round=0;round<2;round++){
  const m=(await db.query("SELECT o.id FROM match_ops o JOIN games g ON g.id=o.game_id WHERE g.phase='knockout' AND o.status='planned' ORDER BY o.id LIMIT 1")).rows[0];
  assert.ok(m);await matchAction(2,m.id,'assign',{fieldId:field.id,helperId:'3'},key());await matchAction(3,m.id,'start',{},key());await matchAction(3,m.id,'report',{side:'A'},key());
  assert.equal((await db.query('SELECT tournament_finished FROM settings WHERE id=1')).rows[0].tournament_finished,false);
  await matchAction(2,m.id,'approve',{},key());
 }
 assert.equal((await db.query('SELECT tournament_finished FROM settings WHERE id=1')).rows[0].tournament_finished,true);
 assert.equal(Number((await db.query("SELECT count(*) n FROM games WHERE series_key='final' AND status<>'cancelled'")).rows[0].n),2);
});

test('separate guest appearances accumulate across rounds without becoming people',async()=>{
 const f=await fixture({guest:true});let m=await getMatch(f.game.id);
 await metricAction(3,m.id,m.roster.find(r=>r.guest_name).id,'hits','add',key());await matchAction(3,m.id,'report',{side:'A'},key());await matchAction(2,m.id,'approve',{},key());
 const next=await createTurbo(2,{sessionId:f.session.id,sideA:[{personId:f.alice.id}],sideB:[{personId:f.bob.id},{guestName:'Different guest'}],coordinatorId:'4'},key());
 await matchAction(2,next.id,'assign',{fieldId:f.field.id,helperId:'2'},key());await matchAction(2,next.id,'start',{},key());m=await getMatch(next.id);
 for(let i=0;i<2;i++)await metricAction(4,m.id,m.roster.find(r=>r.guest_name).id,'hits','add',key());
 await matchAction(4,m.id,'report',{side:'B'},key());await matchAction(2,m.id,'approve',{},key());
 const stats=await turboStats(f.session.id);assert.equal(stats.guests.played,2);assert.equal(stats.guests.metrics.hits,3);assert.equal(stats.rows.length,2);assert.ok(stats.rows.every(p=>p.played===2));
 assert.equal(Number((await db.query('SELECT count(*) n FROM people')).rows[0].n),2);
});

test('page drafts reject stale changes instead of overwriting another leader',async()=>{
 const {savePage}=await import('../src/page-settings.js');const version=(await db.query('SELECT version FROM settings WHERE id=1')).rows[0].version;
 await savePage(1,'title',{value:'First change',expectedVersion:version},key());
 await assert.rejects(()=>savePage(2,'title',{value:'Stale change',expectedVersion:version},key()),/inzwischen geändert/);
 assert.equal((await db.query('SELECT title FROM settings WHERE id=1')).rows[0].title,'First change');
});

test('an unlinked helper is not a participant merely because a guest has no person ID',async()=>{
 const f=await fixture({guest:true});await db.query("INSERT INTO staff(telegram_id,display_name,role) VALUES(5,'Unlinked helper','helper')");
 await assert.rejects(()=>matchAction(5,f.game.id,'report',{side:'A'},key()),/Meldeberechtigung/);
 await matchAction(2,f.game.id,'helper',{helperId:'5'},key());const m=await getMatch(f.game.id);
 await metricAction(5,m.id,m.roster.find(r=>r.person_id===f.alice.id).id,'hits','add',key());
});

test('Telegram wizard creates a round-local guest using names and buttons',async()=>{
 const f=await fixture(),messages=[];const bot={sendMessage:async(chat,text,options)=>{messages.push({text,options});return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}};
 const controller=createBotController(bot);const q=data=>({id:key(),data,from:{id:2},message:{chat:{id:2,type:'private'}}});
 const click=async label=>{const b=messages.at(-1).options.reply_markup.inline_keyboard.flat().find(x=>matchesLabel(x.text,label));assert.ok(b,`Button ${label}`);await controller.onCallback(q(b.callback_data));};
 await controller.onCallback(q('turbo:'+f.session.id+':manual'));await click('Alice');await click('Auswahl übernehmen');
 await controller.onMessage({message_id:44,from:{id:2},chat:{id:2,type:'private'},text:'Gast nur jetzt'});
 await click('Bob');await click('Auswahl übernehmen');
 await click('Überspringen');await click('0,5 l');await click('Überspringen');await click('Alice');
 assert.match(messages.at(-1).text,/Alice/);assert.match(messages.at(-1).text,/Bob/);await click('Speichern');
 const newest=(await db.query('SELECT id FROM match_ops ORDER BY id DESC LIMIT 1')).rows[0];const m=await getMatch(newest.id);assert.equal(m.status,'planned');assert.equal(m.beer_ml,500);assert.equal(m.roster.filter(r=>r.guest_name).length,1);assert.equal(m.roster.find(r=>r.guest_name).guest_name,'Gast nur jetzt');assert.equal(String(m.coordinator_id),'3');
});

test('mode switches are admin-only, persist and refuse occupied fields',async()=>{
 const {configureSite,siteConfig}=await import('../src/site-control.js');
 await assert.rejects(()=>configureSite(2,{mode:'turbo'},key()),/Administrator/);
 await configureSite(1,{mode:'turbo',minGames:2,tiebreakers:['hits']},key());await migrate();assert.equal((await siteConfig()).mode,'turbo');assert.deepEqual((await turboStats(null)).session.tiebreakers,['hits']);
 const f=await fixture();await db.query("UPDATE event_control SET mode='classic' WHERE id=1");await configureSite(1,{mode:'turbo'},key());await assert.rejects(()=>configureSite(1,{mode:'classic'},key()),/abschließen/);
 await matchAction(1,f.game.id,'cancel',{reason:'Test beendet'},key());await configureSite(1,{mode:'classic'},key());
 const wrong=await createTurbo(1,{sessionId:f.session.id,sideA:[{personId:f.alice.id}],sideB:[{personId:f.bob.id}]},key());
 await assert.rejects(()=>matchAction(1,wrong.id,'assign',{fieldId:f.field.id,helperId:1},key()),/anderen Instanzmodus/);
});
test('year and day filters count only approved appearances, guests and exports in the selected period',async()=>{
 const f=await fixture({guest:true});await db.query("UPDATE match_ops SET played_on='2025-12-31' WHERE id=$1",[f.game.id]);
 await matchAction(1,f.game.id,'report',{side:'A'},key());await matchAction(1,f.game.id,'approve',{},key());
 let s=await turboStats(null,db,{year:'2026'});assert.equal(s.rows.length,0);assert.equal(s.guests.played,0);
 s=await turboStats(null,db,{year:'2025',day:'2025-12-31'});assert.equal(s.rows.length,2);assert.equal(s.guests.played,1);assert.equal(s.rows[0].qualified,false);assert.match(statisticsCsv(s),/Spieltag 31.12.25/);
 await assert.rejects(()=>turboStats(null,db,{year:'2026',day:'2025-12-31'}),/passt nicht/);
});
test('public live data hides pending winners and exposes preliminary metrics without staff identities',async()=>{
 const f=await fixture({guest:true}),m=await getMatch(f.game.id);await metricAction(1,m.id,m.roster[0].id,'hits','add',key());await matchAction(1,m.id,'report',{side:'A'},key());
 const {app}=await import('../src/index.js'),server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));try{
  const base=`http://127.0.0.1:${server.address().port}`,r=await fetch(base+'/api/live'),data=await r.json();assert.match(data.fieldsHtml,/Werte vorläufig/);assert.match(data.fieldsHtml,/Treffer/);assert.ok(!data.fieldsHtml.includes('Gewonnen:'));assert.ok(!JSON.stringify(data).includes('telegram_id'));
  await matchAction(1,m.id,'approve',{},key());assert.match((await fetch(base+'/api/live').then(r=>r.json())).fieldsHtml,/Wartet auf die nächste/);
 }finally{await new Promise(r=>server.close(r));}
});
async function loginServer(fn){
 process.env.ALLOW_HTTP_TEST='1';const {app}=await import('../src/index.js'),server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{await fn(`http://127.0.0.1:${server.address().port}`);}finally{await new Promise(r=>server.close(r));delete process.env.TELEGRAM_BOT_USERNAME;}
}
const cookiePair=r=>(r.headers.getSetCookie?.()||[]).map(x=>x.split(';')[0]).join('; ');
const formToken=html=>/name="csrf" value="([\w-]+)"/.exec(html)?.[1]||/name="csrf-token" content="([\w-]+)"/.exec(html)?.[1];
test('combined website login protects exports, remembers sessions, prevents CSRF and revokes accounts',async()=>{
 const {configureSite,saveSiteAccount}=await import('../src/site-control.js');await configureSite(1,{password:'Shared website password!',methods:['password','account']},key());
 await saveSiteAccount(1,{username:'visitor',password:'Private account password!'},key());assert.equal(await actor(77),undefined);
 await loginServer(async base=>{
  assert.equal((await fetch(base+'/favicon.ico')).status,204);
  const locked=await fetch(base+'/statistik/gesamt.csv',{redirect:'manual'});assert.equal(locked.status,302);assert.equal(locked.headers.get('location'),'/login?next=%2Fstatistik%2Fgesamt.csv');
  const form=await fetch(base+'/login'),html=await form.text(),cookie=cookiePair(form),csrf=formToken(html);assert.equal(form.headers.get('referrer-policy'),'strict-origin-when-cross-origin');
  assert.equal((await fetch(base+'/login',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded',origin:'null'},body:new URLSearchParams({csrf,method:'account',username:'visitor',password:'Private account password!'}),redirect:'manual'})).status,403);
  assert.equal((await fetch(base+'/login',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({method:'account',username:'visitor',password:'Private account password!'}),redirect:'manual'})).status,403);
  const login=await fetch(base+'/login',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded',origin:base},body:new URLSearchParams({csrf,method:'account',username:'visitor',password:'Private account password!',remember:'1'}),redirect:'manual'});assert.equal(login.status,303);assert.match(login.headers.get('set-cookie'),/HttpOnly/);assert.match(login.headers.get('set-cookie'),/Max-Age=2592000/);
  assert.equal(Number((await db.query("SELECT count FROM login_limits WHERE key LIKE 'site:%' AND key<>'site:global'")).rows[0].count),0);
  const session=cookiePair(login);assert.equal((await fetch(base+'/statistik/gesamt.csv',{headers:{cookie:session}})).status,200);
  const account=(await db.query("SELECT id FROM site_accounts WHERE username='visitor'")).rows[0];await saveSiteAccount(1,{id:account.id,active:false},key());assert.equal((await fetch(base+'/',{headers:{cookie:session},redirect:'manual'})).status,302);
  const publicAgain=await configureSite(1,{methods:[]},key());assert.ok(publicAgain);assert.equal((await fetch(base+'/')).status,200);
 });
});
test('Telegram website login requires allowed identity, explicit consent and the initiating browser',async()=>{
 const {configureSite,saveSiteAccount}=await import('../src/site-control.js');const {confirmWebLogin}=await import('../src/site-auth.js');
 await configureSite(1,{methods:['telegram']},key());await saveSiteAccount(1,{username:'telegram-viewer',telegramId:'77'},key());process.env.TELEGRAM_BOT_USERNAME='FtbTestBot';
 await loginServer(async base=>{
  const r=await fetch(base+'/login'),csrf=formToken(await r.text()),cookie=cookiePair(r);
  const start=await fetch(base+'/login/telegram',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded',origin:base},body:new URLSearchParams({csrf,remember:'1',next:'/personen/7?page=2'})});const html=await start.text(),token=/data-token="([\w-]+)"/.exec(html)?.[1];assert.ok(token);assert.match(html,/web_local_/);
  await assert.rejects(()=>confirmWebLogin(token,78,true),/freigegeben/);await confirmWebLogin(token,77,false);
  const check=extra=>fetch(base+'/login/telegram/check',{method:'POST',headers:{cookie:extra,'Content-Type':'application/x-www-form-urlencoded',origin:base},body:new URLSearchParams({csrf,token})});
  const bound=cookie+'; '+cookiePair(start);await configureSite(1,{minGames:3},key());assert.deepEqual(await check(bound).then(r=>r.json()),{ready:false});await confirmWebLogin(token,77,true);
  assert.equal((await check(cookie)).status,403);const finish=await check(bound);assert.deepEqual(await finish.json(),{ready:true,next:'/personen/7?page=2'});assert.ok(cookiePair(finish).includes('ftb-session='));assert.equal((await check(bound)).status,410);
 });
});
test('website brute-force limits survive new clients and rotation invalidates shared sessions',async()=>{
 const {configureSite}=await import('../src/site-control.js');const {reserveLogin}=await import('../src/site-auth.js');
 for(let i=0;i<8;i++)assert.equal(await reserveLogin('limit-test'),true);assert.equal(await reserveLogin('limit-test'),false);assert.equal(Number((await db.query("SELECT count FROM login_limits WHERE key='site:global'")).rows[0].count),8);
 await configureSite(1,{password:'Shared password old!',methods:['password']},key());await loginServer(async base=>{
  const r=await fetch(base+'/login'),csrf=formToken(await r.text()),cookie=cookiePair(r);
  const login=await fetch(base+'/login',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf,method:'password',password:'Shared password old!'}),redirect:'manual'});assert.equal(login.status,303);assert.ok(!login.headers.get('set-cookie').includes('Max-Age'));
  const session=cookiePair(login);await configureSite(1,{password:'Shared password new!'},key());assert.equal((await fetch(base+'/',{headers:{cookie:session},redirect:'manual'})).status,302);
 });
});
test('website return destinations stay internal and preserve filters through failed and successful logins',async()=>{
 const {returnPath}=await import('../src/site-auth.js');
 for(const unsafe of ['https://evil.invalid','//evil.invalid','/\\evil.invalid','/login','/internal/update','/%2f%2fevil.invalid','/statistik\n','/statistik/../../login'])assert.equal(returnPath(unsafe),'/',unsafe);
 for(const safe of ['/spiele/12','/personen/7?page=2','/statistik?year=2025&day=2025-12-31','/statistik/12.pdf','/statistik/gesamt.csv'])assert.equal(returnPath(safe),safe);
 const {configureSite}=await import('../src/site-control.js');await configureSite(1,{password:'Return destination password!',methods:['password']},key());
 await loginServer(async base=>{
  const target='/statistik?year=2025&day=2025-12-31',locked=await fetch(base+target,{redirect:'manual'});
  assert.equal(locked.headers.get('location'),'/login?next='+encodeURIComponent(target));
  const form=await fetch(base+locked.headers.get('location')),html=await form.text(),csrf=formToken(html),cookie=cookiePair(form);assert.match(html,/name="next" value="\/statistik\?year=2025&amp;day=2025-12-31"/);
  const submit=password=>fetch(base+'/login',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf,method:'password',password,next:target}),redirect:'manual'});
  const failed=await submit('Wrong password');assert.equal(failed.status,401);assert.match(await failed.text(),/name="next" value="\/statistik\?year=2025&amp;day=2025-12-31"/);
  const login=await submit('Return destination password!');assert.equal(login.headers.get('location'),target);const session=cookiePair(login);
  await configureSite(1,{minGames:5,timezone:'Europe/Brussels',tiebreakers:['hits']},key());assert.equal((await fetch(base+target,{headers:{cookie:session},redirect:'manual'})).status,200);
  assert.equal((await fetch(base+'/login?next=//evil.invalid',{headers:{cookie:session},redirect:'manual'})).headers.get('location'),'/');
  await configureSite(1,{revokeSessions:true},key());assert.equal((await fetch(base+target,{headers:{cookie:session},redirect:'manual'})).status,302);
 });
});
test('expired Telegram challenges cannot issue sessions and explicit revocation cancels pending logins',async()=>{
 const {configureSite,saveSiteAccount}=await import('../src/site-control.js');const {confirmWebLogin,digest}=await import('../src/site-auth.js');
 await configureSite(1,{methods:['telegram']},key());await saveSiteAccount(1,{username:'telegram-viewer',telegramId:'77'},key());process.env.TELEGRAM_BOT_USERNAME='FtbTestBot';
 await loginServer(async base=>{
  const r=await fetch(base+'/login'),csrf=formToken(await r.text()),cookie=cookiePair(r);
  const start=async()=>{const r=await fetch(base+'/login/telegram',{method:'POST',headers:{cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf,next:'//evil.invalid'})}),html=await r.text();assert.match(html,/data-expires="/);return {token:/data-token="([\w-]+)"/.exec(html)[1],bound:cookie+'; '+cookiePair(r)};};
  const check=c=>fetch(base+'/login/telegram/check',{method:'POST',headers:{cookie:c.bound,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf,token:c.token})});
  const expired=await start();await confirmWebLogin(expired.token,77,true);await db.query("UPDATE site_challenges SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[digest(expired.token)]);assert.equal((await check(expired)).status,410);assert.equal(Number((await db.query('SELECT count(*) FROM site_sessions')).rows[0].count),0);
  const revoked=await start();await configureSite(1,{revokeSessions:true},key());assert.equal((await check(revoked)).status,410);await assert.rejects(()=>confirmWebLogin(revoked.token,77,true),/abgelaufen/);
  const good=await start();await confirmWebLogin(good.token,77,true);assert.deepEqual(await check(good).then(r=>r.json()),{ready:true,next:'/'});
 });
});
test('gateway binds old buttons to their originating instance and user across switches and restarts',async()=>{
 const {createGateway,parseInstances}=await import('../src/gateway.js');
 const instances=parseInstances(JSON.stringify([{id:'one',name:'Erste',url:'http://one:3000',secret:'a'.repeat(48)},{id:'two',name:'Zweite',url:'http://two:3000',secret:'b'.repeat(48)}]));
 const messages=[],forwarded=[],bot={sendMessage:async(...args)=>{messages.push(args);return {message_id:1};},answerCallbackQuery:async()=>{}};
 const request=async(url,options)=>{forwarded.push({url,body:JSON.parse(options.body)});return {ok:true};};
 const gateway=await createGateway({bot,pool:db,instances,request});const server=gateway.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const from={id:1},message={chat:{id:1,type:'private'},message_id:2};try{
  const r=await fetch(`http://127.0.0.1:${server.address().port}/rpc/one`,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+instances[0].secret},body:JSON.stringify({method:'sendMessage',args:[1,'[Echter Seitentitel]\nSpiel prüfen',{reply_markup:{inline_keyboard:[[{text:'Freigeben',callback_data:'approve:12:2'}]]}}]})});assert.equal(r.status,200);const old=messages.at(-1)[2].reply_markup.inline_keyboard[0][0].callback_data;assert.ok(Buffer.byteLength(old)<=64);assert.equal(messages.at(-1)[1],'[Echter Seitentitel]\nSpiel prüfen');
  await gateway.onCallback({id:'select',from,message,data:'select:two'});assert.match(forwarded.at(-1).url,/two/);
  const restarted=await createGateway({bot,pool:db,instances,request});await restarted.onCallback({id:'old',from,message,data:old});assert.match(forwarded.at(-1).url,/one/);assert.equal(forwarded.at(-1).body.payload.data,'approve:12:2');
  const before=forwarded.length;await restarted.onCallback({id:'stolen',from:{id:2},message:{chat:{id:2,type:'private'}},data:old});assert.equal(forwarded.length,before);
  await restarted.onMessage({from,message_id:3,chat:message.chat,text:'/start web_one_'+'x'.repeat(32)});assert.match(forwarded.at(-1).url,/one/);
  const forbidden=await fetch(`http://127.0.0.1:${server.address().port}/rpc/one`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(forbidden.status,403);
 }finally{await new Promise(r=>server.close(r));}
});

test('LAN HTTP serves assets without upgrading them while production retains HTTPS protections',async()=>{
 const {app}=await import('../src/index.js'),server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const old=process.env.ALLOW_HTTP_TEST;
 try{const base=`http://127.0.0.1:${server.address().port}`;
  process.env.ALLOW_HTTP_TEST='1';const testPage=await fetch(base+'/');const markup=await testPage.clone().text();assert.match(markup,/assets\/site\.css\?v=[a-f0-9]{16}/);assert.match(markup,/assets\/site\.js\?v=[a-f0-9]{16}/);assert.ok(!testPage.headers.get('content-security-policy').includes('upgrade-insecure-requests'));assert.equal(testPage.headers.get('strict-transport-security'),null);
  for(const [file,type] of [['site.css','text/css'],['site.js','javascript'],['theme.js','javascript']]){const r=await fetch(base+'/assets/'+file);assert.equal(r.status,200);assert.ok(r.headers.get('content-type').includes(type));assert.ok(!r.headers.get('content-security-policy').includes('upgrade-insecure-requests'));}
  delete process.env.ALLOW_HTTP_TEST;const secure=await fetch(base+'/');assert.match(secure.headers.get('content-security-policy'),/upgrade-insecure-requests/);assert.ok(secure.headers.get('strict-transport-security'));
 }finally{if(old===undefined)delete process.env.ALLOW_HTTP_TEST;else process.env.ALLOW_HTTP_TEST=old;await new Promise(r=>server.close(r));}
});
test('Turbo onboarding omits finals and approved games never finish the ongoing series',async()=>{
 const {savePage}=await import('../src/page-settings.js');await db.query("UPDATE event_control SET mode='turbo' WHERE id=1");
 const sent=[],controller=createBotController({sendMessage:async(chat,text,options)=>{sent.push({text,options});return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const q=data=>({id:key(),data,from:{id:1},message:{chat:{id:1,type:'private'}}});
 await controller.onCallback(q('p:onboarding'));assert.ok(!controller.drafts.get('1').fields.some(x=>x.key==='final_mode'));await controller.onCallback(q('abort'));
 await controller.onCallback(q('overview'));assert.match(sent.at(-1).text,/fortlaufende Spiele ohne Finalspiel/);assert.ok(!sent.at(-1).text.includes('Gruppen'));
 await savePage(1,'onboarding',{title:'Jahresrunde',primary:'#15803D',secondary:'#FFFFFF',accent:'#111111'},key());
 await assert.rejects(()=>savePage(1,'final_mode',{value:'bo3'},key()),/keinen Finalmodus/);await assert.rejects(()=>setup(1,'knockout',{mode:'single'},key()),/kein Finalspiel/);
 const f=await fixture();for(let i=0;i<3;i++){
  const game=i===0?f.game:await createTurbo(2,{sessionId:f.session.id,sideA:[{personId:f.bob.id}],sideB:[{personId:f.alice.id},{guestName:'Gast '+i}]},key());
  if(i){await matchAction(2,game.id,'assign',{fieldId:f.field.id,helperId:'2'},key());await matchAction(2,game.id,'start',{},key());}
  await matchAction(2,game.id,'report',{side:'A'},key());await matchAction(1,game.id,'approve',{},key());
  assert.equal((await db.query('SELECT finished FROM turbo_sessions WHERE id=$1',[f.session.id])).rows[0].finished,false);
 }
 assert.equal(Number((await db.query('SELECT count(*) FROM games')).rows[0].count),0);
 await db.query("UPDATE event_control SET mode='classic' WHERE id=1");await controller.onCallback(q('p:onboarding'));assert.ok(controller.drafts.get('1').fields.some(x=>x.key==='final_mode'));
});
test('Telegram logo uploads preserve PNG bytes and reject documents with misleading image types',async()=>{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=','base64');
 const sent=[],controller=createBotController({sendMessage:async(chat,text)=>{sent.push(text);return{};},getFileLink:async()=> 'https://api.telegram.org/file/botTEST/logo.png',answerCallbackQuery:async()=>{},deleteMessage:async()=>{}}),q=data=>({id:key(),data,from:{id:1},message:{chat:{id:1,type:'private'}}});
 const realFetch=globalThis.fetch;try{
  await controller.onCallback(q('p:logo'));const nonce=controller.drafts.get('1').nonce;globalThis.fetch=async()=>new Response(bytes);
  await controller.onMessage({message_id:10,from:{id:1},chat:{id:1,type:'private'},document:{file_id:'png',file_size:bytes.length,mime_type:'image/png'}});
  assert.equal(controller.drafts.get('1').values.value,'data:image/png;base64,'+bytes.toString('base64'));await controller.onCallback(q('form:save:'+nonce));assert.equal((await db.query('SELECT logo FROM settings WHERE id=1')).rows[0].logo,'data:image/png;base64,'+bytes.toString('base64'));
  await controller.onCallback(q('p:logo'));await controller.onMessage({message_id:11,from:{id:1},chat:{id:1,type:'private'},document:{file_id:'svg',file_size:100,mime_type:'image/svg+xml'}});assert.match(sent.at(-1),/PNG- oder JPEG-Datei/);
  await controller.onMessage({message_id:12,from:{id:1},chat:{id:1,type:'private'},document:{file_id:'mismatch',file_size:bytes.length,mime_type:'image/jpeg'}});assert.match(sent.at(-1),/passen nicht zusammen/);
 }finally{globalThis.fetch=realFetch;}
});
test('bot navigation cleanup persists across restarts and only removes a menu after replacement succeeds',async()=>{
 let nextId=100,failSend=false,failDelete=false;const deleted=[],delivered=[];
 const bot={sendMessage:async(chat,text)=>{if(failSend)throw Error('Synthetic delivery failure');const id=++nextId;delivered.push({chat,id});return {message_id:id};},answerCallbackQuery:async()=>{},deleteMessage:async(chat,id)=>{deleted.push({chat,id});if(failDelete)throw Error('Synthetic delete denied');}};
 const q=(data,id=1)=>({id:key(),data,from:{id},message:{chat:{id,type:'private'}}});
 let controller=createBotController(bot);await controller.onCallback(q('home'));assert.deepEqual(deleted,[]);await controller.onCallback(q('help'));assert.deepEqual(deleted,[{chat:1,id:101}]);
 controller=createBotController(bot);await controller.onCallback(q('home'));assert.deepEqual(deleted.at(-1),{chat:1,id:102});
 await controller.onMessage({message_id:20,from:{id:1},chat:{id:1,type:'private'},text:'/start'});assert.deepEqual(deleted.slice(-2),[{chat:1,id:103},{chat:1,id:20}]);
 const before=deleted.length;failSend=true;await controller.onCallback(q('help'));assert.equal(deleted.length,before);assert.equal(Number((await db.query('SELECT message_id FROM bot_ui_messages WHERE chat_id=1')).rows[0].message_id),104);
 failSend=false;failDelete=true;await controller.onCallback(q('help'));assert.equal(Number((await db.query('SELECT message_id FROM bot_ui_messages WHERE chat_id=1')).rows[0].message_id),105);failDelete=false;
 await controller.onCallback(q('home',2));assert.ok(!deleted.some(x=>x.chat===2));
});

test('bulk imports validate atomically and publish unique named paths with permanent aliases',async()=>{
 const {parseImport}=await import('../src/imports.js');const {entityUrl}=await import('../src/catalog.js');
 assert.equal(parseImport('Nord: Max, Anna\nSüd\nWest: Max','teams').length,3);
 await assert.rejects(()=>setup(3,'bulk_import',{kind:'teams',text:'Nicht erlaubt'},key()),/Turnierleitung/);
 await assert.rejects(()=>setup(1,'bulk_import',{kind:'teams',text:'Gültig\n'+('X'.repeat(101))},key()),/gültigen Namen/);assert.equal(Number((await db.query('SELECT count(*) FROM teams')).rows[0].count),0);
 const first=await setup(1,'bulk_import',{kind:'teams',text:'Nord: Max, Anna\nSüd\nWest: Max'},key());assert.equal(first.teams,3);assert.equal(first.people,3);
 const again=await setup(1,'bulk_import',{kind:'teams',text:'Nord: Max, Anna'},key());assert.equal(again.people,0);assert.equal(again.teams,0);
 await setup(1,'bulk_import',{kind:'people',text:'Max\nAnna\nMax'},key());
 const paths=(await db.query('SELECT name,public_path FROM people ORDER BY id')).rows.map(r=>r.public_path);assert.ok(paths.includes('Nord/Max'));assert.ok(paths.includes('West/Max'));assert.ok(paths.includes('Max'));
 const other=await setup(1,'person_add',{name:'Max'},key());assert.equal((await db.query('SELECT public_path FROM people WHERE id=$1',[other.id])).rows[0].public_path,'Max-2');
 const team=(await db.query("SELECT id FROM teams WHERE name='Nord'")).rows[0],person=(await db.query("SELECT id FROM people WHERE public_path='Nord/Max'")).rows[0];
 await setup(1,'team_edit',{id:team.id,field:'name',value:'Nord Neu'},key());await setup(1,'team_edit',{id:team.id,field:'name',value:'nord neu'},key());assert.equal((await db.query('SELECT public_path FROM people WHERE id=$1',[person.id])).rows[0].public_path,'Nord-Neu/Max');
 await loginServer(async base=>{
  const old=await fetch(base+'/personen/Nord/Max?page=2',{redirect:'manual'});assert.equal(old.status,301);assert.equal(old.headers.get('location'),'/personen/Nord-Neu/Max?page=2');
  assert.equal((await fetch(base+'/personen/'+person.id,{redirect:'manual'})).headers.get('location'),'/personen/Nord-Neu/Max');assert.equal((await fetch(base+'/personen/Nord-Neu/Max')).status,200);
  const html=await fetch(base+entityUrl('team','Nord-Neu')).then(r=>r.text());assert.match(html,/href="\/personen\/Nord-Neu\/Max"/);
 });
 await migrate();assert.equal((await db.query('SELECT public_path FROM people WHERE id=$1',[person.id])).rows[0].public_path,'Nord-Neu/Max');
});
test('round wizard shuffles only selected people, then guests, and keeps expandable help in place',async()=>{
 const f=await fixture(),excluded=await setup(1,'person_add',{name:'Nicht dabei'},key()),messages=[];
 const controller=createBotController({sendMessage:async(chat,text,options)=>{messages.push({text,options});return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}}),q=data=>({id:key(),data,from:{id:2},message:{chat:{id:2,type:'private'}}});
 const click=async label=>{const b=messages.at(-1).options.reply_markup.inline_keyboard.flat().find(x=>matchesLabel(x.text,label));assert.ok(b,'Missing '+label);await controller.onCallback(q(b.callback_data));};
 await controller.onCallback(q('turbo:'+f.session.id+':manual'));await click('Alice');await click('Auswahl übernehmen');await click('Überspringen');await click('Bob');await click('Auswahl übernehmen');await click('Zurück');await click('Zurück');await click('Zurück');await click('Bob');await click('Auswahl übernehmen');assert.deepEqual(controller.drafts.get('2').values.sideB,[]);await controller.onCallback(q('abort'));
 await controller.onCallback(q('round_method:'+f.session.id));await click('🎲 Ausgewählte Personen mischen');const draft=controller.drafts.get('2');assert.equal(draft.fields[0].key,'players');
 await click('Alice');assert.ok(messages.at(-1).options.reply_markup.inline_keyboard.flat().some(b=>b.text==='✅ Alice'));await click('Bob');await click('Auswahl übernehmen');assert.equal(draft.fields[draft.step].key,'guestA');await click('Zurück');await click('Überspringen');assert.deepEqual(draft.values.sideA,[]);assert.deepEqual(draft.values.sideB,[]);await click('Zurück');await click('Alice');await click('Bob');await click('Auswahl übernehmen');
 await click('? Erklärung');assert.match(messages.at(-1).text,/keine dauerhaften Profile/);assert.equal(draft.fields[draft.step].key,'guestA');await click('? Erklärung schließen');
 await controller.onMessage({message_id:999,from:{id:2},chat:{id:2,type:'private'},text:'Besuch'});await click('Überspringen');await click('0,5 l');
 await controller.onMessage({message_id:1000,from:{id:2},chat:{id:2,type:'private'},text:'27.10.26'});await click('Turnierleitung / neutrale Betreuung');assert.match(messages.at(-1).text,/Seite A:/);assert.match(messages.at(-1).text,/Seite B:/);assert.match(messages.at(-1).text,/27.10.26/);await click('Speichern');
 const game=(await db.query('SELECT id,played_on FROM match_ops ORDER BY id DESC LIMIT 1')).rows[0],roster=(await getMatch(game.id)).roster;assert.equal((await import('../src/dates.js')).dateIso(game.played_on),'2026-10-27');assert.ok(!roster.some(r=>r.person_id===excluded.id));assert.equal(roster.filter(r=>r.person_id).length,2);assert.equal(roster.filter(r=>r.guest_name==='Besuch').length,1);
});
test('team encounter guests stay round-local and approval still advances the correct team',async()=>{
 const a=await setup(1,'team_add',{name:'Nord'},key()),b=await setup(1,'team_add',{name:'Süd'},key());await db.query('INSERT INTO games(home_team_id,away_team_id) VALUES($1,$2)',[a.id,b.id]);await syncGames();const id=(await db.query('SELECT id FROM match_ops')).rows[0].id;
 let m=await getMatch(id);await setup(1,'classic_guests',{id,version:m.version,guestA:['Besuch'],guestB:['Gast B']},key());
 await assert.rejects(()=>setup(1,'classic_guests',{id,version:m.version,guestA:[],guestB:[]},key()),/inzwischen/);m=await getMatch(id);assert.equal(m.roster.filter(r=>r.guest_name).length,2);assert.equal(Number((await db.query('SELECT count(*) FROM people')).rows[0].count),0);
 const field=await setup(1,'field_add',{name:'Platz'},key());await matchAction(1,id,'assign',{fieldId:field.id,helperId:'3'},key());await matchAction(3,id,'start',{},key());await assert.rejects(()=>setup(1,'classic_guests',{id,guestA:[],guestB:[]},key()),/vor Spielbeginn/);
 await matchAction(3,id,'report',{side:'A'},key());await matchAction(2,id,'approve',{},key());assert.equal((await db.query('SELECT winner_team_id FROM games')).rows[0].winner_team_id,a.id);
});
test('group binding is explicit, limited to leads and requires opt-in before approved updates',async()=>{
 const {inviteGroup,groupMessage,publishGroups}=await import('../src/groups.js');const sent=[],bot={sendMessage:async(chat,text)=>{sent.push({chat:String(chat),text});return{};},deleteMessage:async()=>{}};
 const m=(text,id=1)=>({message_id:++seq,chat:{id:-1001,type:'supergroup',title:'Verein'},from:{id},text});
 await groupMessage(bot,m('/statistik',9));assert.equal(sent.length,0);await assert.rejects(()=>inviteGroup(3,key()),/Turnierleitung/);
 const token=await inviteGroup(1,key());await assert.rejects(()=>groupMessage(bot,m('/ftb_verbinden local '+token,3)),/Turnierleitung/);await assert.rejects(()=>groupMessage(bot,m('/ftb_verbinden local '+token,2)),/ungültig/);
 assert.deepEqual(await groupMessage(bot,m('/ftb_verbinden local '+token)),{groupBound:true});assert.equal((await db.query('SELECT updates FROM telegram_groups')).rows[0].updates,false);
 sent.length=0;await publishGroups(bot,'Nicht aktiviert');assert.equal(sent.length,0);await assert.rejects(()=>groupMessage(bot,m('/updates an',9)),/Berechtigung/);await groupMessage(bot,m('/updates an',2));
 const f=await fixture();await matchAction(2,f.game.id,'report',{side:'A'},key());await groupMessage(bot,m('/statistik',9));assert.match(sent.at(-1).text,/Noch keine freigegebenen/);
 await matchAction(2,f.game.id,'approve',{},key());await publishGroups(bot,'✅ Ergebnis freigegeben',{statistics:true});assert.match(sent.at(-1).text,/Alice/);assert.ok(!sent.at(-1).text.includes('telegram_id'));
 await groupMessage(bot,m('/updates aus',1));sent.length=0;await publishGroups(bot,'Kein Update');assert.equal(sent.length,0);assert.deepEqual(await groupMessage(bot,m('/ftb_trennen',1)),{groupUnbound:true});assert.equal(Number((await db.query('SELECT count(*) FROM telegram_groups')).rows[0].count),0);
 const expired=await inviteGroup(1,key());await db.query("UPDATE group_invites SET expires_at=now()-interval '1 second'");await assert.rejects(()=>groupMessage(bot,m('/ftb_verbinden local '+expired)),/abgelaufen/);
});
test('group controller rejects administration and foreign bot mentions while linked players retain their names',async()=>{
 const sent=[],controller=createBotController({sendMessage:async(chat,text,options)=>{sent.push({text,options});return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}},{username:'FtbTestBot'});
 await controller.onMessage({message_id:1,chat:{id:-22,type:'group'},from:{id:1},text:'/seite'});await controller.onMessage({message_id:2,chat:{id:-22,type:'group'},from:{id:1},text:'/ftb_verbinden@OtherBot invalid'});assert.equal(sent.length,0);
 const f=await fixture();await controller.onMessage({message_id:3,chat:{id:3,type:'private'},from:{id:3,username:'MaxVerein',first_name:'Max'},text:'/start'});assert.equal((await actor(3)).display_name,'@MaxVerein');assert.match(sent.at(-1).text,/Alice/);assert.doesNotMatch(sent.at(-1).text,/@MaxVerein/);assert.equal((await getMatch(f.game.id)).roster.find(r=>r.person_id===f.alice.id).name,'Alice');
 const privateCallbacks=()=>({id:key(),data:'manage',from:{id:1,first_name:'Max'},message:{chat:{id:1,type:'private'}}});await controller.onCallback(privateCallbacks());const buttons=sent.at(-1).options.reply_markup.inline_keyboard.flat().map(b=>b.text);assert.ok(buttons.includes('🔔 Gruppen & Updates'));
});
test('gateway routes group commands only after an acknowledged instance binding',async()=>{
 const {createGateway}=await import('../src/gateway.js');let accepted=false;const forwarded=[],sent=[],instances=[{id:'one',name:'Eins',url:'http://one:3000',secret:'a'.repeat(48)},{id:'two',name:'Zwei',url:'http://two:3000',secret:'b'.repeat(48)}];
 const gateway=await createGateway({pool:db,instances,bot:{sendMessage:async(chat,text)=>{sent.push(text);},answerCallbackQuery:async()=>{}},request:async(url,options)=>{const payload=JSON.parse(options.body).payload;forwarded.push({url,payload});return {ok:true,json:async()=>({groupBound:accepted&&payload.text.startsWith('/ftb_verbinden'),groupUnbound:payload.text==='/ftb_trennen'})};}});
 const m=text=>({message_id:++seq,chat:{id:-909,type:'group'},from:{id:42},text});await gateway.onMessage(m('/verwaltung'));assert.equal(forwarded.length,0);
 await gateway.onMessage(m('/ftb_verbinden one '+'a'.repeat(36)));assert.equal((await db.query('SELECT * FROM gateway_groups WHERE chat_id=-909')).rowCount,0);accepted=true;await gateway.onMessage(m('/ftb_verbinden one '+'a'.repeat(36)));assert.equal((await db.query('SELECT instance_id FROM gateway_groups WHERE chat_id=-909')).rows[0].instance_id,'one');
 await gateway.onMessage(m('/statistik'));assert.match(forwarded.at(-1).url,/one/);await gateway.onMessage(m('/ftb_verbinden two '+'b'.repeat(36)));assert.match(sent.at(-1),/Zuerst/);await gateway.onMessage(m('/ftb_trennen'));assert.equal((await db.query('SELECT * FROM gateway_groups WHERE chat_id=-909')).rowCount,0);
});
test('date inputs are calendar-validated and chart data excludes pending and unqualified appearances',async()=>{
 const {parseDate,displayDate}=await import('../src/dates.js'),{statisticsCharts}=await import('../src/charts.js');assert.equal(parseDate('27.10.26'),'2026-10-27');assert.equal(displayDate('2026-10-27'),'27.10.26');assert.throws(()=>parseDate('31.02.26'),/Datum/);
 assert.equal(statisticsCharts({rows:[{name:'Ungewertet',qualified:false,played:1,win_rate:1}]}),'');const chart=statisticsCharts({rows:[{name:'Max <Gast>',qualified:true,played:3,win_rate:2/3}]});assert.match(chart,/66.7/);assert.match(chart,/Max &lt;Gast&gt;/);assert.ok(!chart.includes('Max <Gast>'));
});

import {today,saveGame,dayInfo,inviteTeam,joinTeam,fixDay} from '../src/matchday.js';
import {parseValues} from '../src/day-menu.js';
import {qualificationPlan} from '../src/tournament.js';
test('Standard capture, live scores without a field, corrections and historical dates',async()=>{
 const {alice,bob,game}=await fixture();await matchAction(1,game.id,'cancel',{reason:'Test'},key());const date=await today();
 const config={a:[alice.id],b:[bob.id],date,profile:'standard'};
 const {id}=await saveGame(3,config,key());const m=await getMatch(id);
 assert.equal(m.profile,'standard');assert.equal(m.field_id,null);
 await metricAction(3,id,m.roster[0].id,'received','add',key());
 await metricAction(3,id,m.roster[0].id,'hits','add',key());
 await matchAction(3,id,'report',{side:'A',version:m.version},key());
 const done=await getMatch(id);assert.equal(done.status,'finished');
 await fixDay(4,id,done.version,'B',key());
 await assert.rejects(()=>fixDay(3,id,done.version,'A',key()),/geändert/);
 await assert.rejects(()=>saveGame(3,{...config,profile:'simple'},key()),/Erfassung/);
 await saveGame(3,{...config,date:'2021-12-31',profile:'standard',winner:'A'},key());
 await saveGame(4,{...config,date:'2022-01-01',profile:'standard',winner:'B',values:parseValues('1 3 0 - 4','standard')},key());
 const r=(await turboStats(null,db,{year:'2022'})).rows.find(x=>x.id===alice.id);
 assert.equal(r.metrics.hits,3);assert.equal(r.metrics.received,0);assert.equal(r.metrics.distributed,null);
 assert.equal((await turboStats(null,db,{year:'2021'})).rows.find(x=>x.id===alice.id).wins,1);
 await assert.rejects(()=>saveGame(4,{...config,date:'2022-01-02',profile:'simple',winner:'B',values:{0:{hits:1}}},key()),/Erfassung/);
 assert.equal(await dayInfo('2022-01-02'),undefined);
});
test('Team link allows a member to start standard games, no hidden metrics or role escalation',async()=>{
 const {alice,bob,game}=await fixture();await matchAction(1,game.id,'cancel',{reason:'Test'},key());const {token}=await inviteTeam(1,true);
 await joinTeam({id:9,first_name:'Bea'},token);assert.equal((await actor(9)).role,'helper');
 await assert.rejects(()=>inviteTeam(9,true),/Administration/);
 await inviteTeam(1,false);await assert.rejects(()=>joinTeam({id:10},token),/ungültig/);
 const {id}=await saveGame(9,{a:[alice.id],b:[bob.id],date:await today(),profile:'standard'},key());
 await metricAction(9,id,0,'round','add',key());
 await matchAction(9,id,'report',{side:'B'},key());
 assert.equal((await getMatch(id)).status,'finished');
});
test('Last qualifying slot cannot be decided alphabetically',async()=>{
 for(const g of ['A','B','C']){
  const ids=[];for(let i=0;i<3;i++)ids.push((await db.query('INSERT INTO teams(name,group_name) VALUES($1,$2) RETURNING id',[g+i,g])).rows[0].id);
  for(const [a,b] of [[0,1],[0,2],[1,2]])await db.query("INSERT INTO games(group_name,phase,status,home_team_id,away_team_id,winner_team_id) VALUES($1,'group','finished',$2,$3,$2)",[g,ids[a],ids[b]]);
 }
 const {wildcard:w}=await qualificationPlan();assert.equal(w.count,1);assert.equal(w.candidates.length,3);
 const chosen=w.candidates[2].id;
 await setup(1,'wildcard',{signature:w.signature,ids:[chosen]},key());
 assert.equal((await qualificationPlan()).qualified.at(-1).id,chosen);
});

import {draftHistory,previewDraft,finishDraft} from '../src/history.js';
import {insights} from '../src/insights.js';
test('Historical balances and games only apply on explicit bot decision, once, without fabricated matches',async()=>{
 const {alice,bob}=await fixture();
 const data={games:[{date:'2020-04-04',a:[alice.id],b:[bob.id],winner:'A'}],balances:[{year:2019,person:alice.id,wins:21,losses:4}]};
 const {draft}=await draftHistory(1,data);
 const v=await previewDraft(1,draft);
 const stats=year=>turboStats(null,db,{year});
 assert.equal((await stats('2020')).rows.length,0);
 await assert.rejects(()=>finishDraft(3,draft,v.version,key()),/Administration/);
 await assert.rejects(()=>finishDraft(1,draft,'stale',key()),/geändert/);
 await finishDraft(1,draft,v.version,key());
 assert.equal((await stats('2019')).rows[0].played,25);
 assert.equal((await insights(alice.id,{year:'2019'})).games,0);
 assert.equal((await insights(alice.id,{year:'2020'})).against[0].wins,1);
 await assert.rejects(()=>finishDraft(1,draft,v.version,key()),/erledigt/);
 await assert.rejects(()=>saveGame(1,{date:'2019-01-02',a:[alice.id],b:[bob.id],winner:'A',profile:'standard'},key()),/Gesamtbilanz/);
});
test('Restricted public leaderboard never exposes history or exports',async()=>{
 const {configureSite}=await import('../src/site-control.js');
 const {alice,bob}=await fixture();
 await saveGame(3,{date:await today(),a:[alice.id],b:[bob.id],profile:'standard',winner:'A',values:{0:{hits:3}}},key());
 const detail=await insights(alice.id);
 assert.equal(detail.hits,3);assert.ok(!('attempts' in detail));
 await configureSite(1,{methods:['telegram'],sections:['ranking']},key());
 await loginServer(async base=>{
  const r=await fetch(base+'/statistik');assert.equal(r.status,200);const html=await r.text();
  assert.match(html,/Alice/);assert.doesNotMatch(html,/Trefferquote|Strafbiere|\/personen\/Alice/);
  for(const path of ['/statistik/gesamt.csv','/statistik/gesamt.pdf','/personen/Alice','/spielplan'])assert.equal((await fetch(base+path,{redirect:'manual'})).status,302);
  assert.equal((await fetch(base+'/api/live')).status,401);
 });
});
test('MCP validates audience and admin and returns only pseudonyms with read scope',async()=>{
 const {createMcpApp}=await import('../src/mcp.js');
 const {generateKeyPair,SignJWT}=await import('jose');
 const {publicKey,privateKey}=await generateKeyPair('ES256');
 const origin='https://mcp.example.org',issuer='https://auth.example.org';
 const {game}=await fixture();
 await matchAction(1,game.id,'report',{side:'A'},key());await matchAction(1,game.id,'approve',{},key());
 const app=createMcpApp({MCP_ORIGIN:origin,MCP_ISSUER:issuer,MCP_SUBJECT:'alice',MCP_ADMIN_ID:'1'},publicKey);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
 const req=async(aud,tool)=>{const token=await new SignJWT({scope:'stats:read'}).setProtectedHeader({alg:'ES256'}).setSubject('alice').setAudience(aud).setIssuedAt().setExpirationTime('5m').setIssuer(issuer).sign(privateKey);
 return fetch('http://127.0.0.1:'+server.address().port+'/mcp',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:tool,arguments:{}}})});};
 assert.equal((await req('wrong','players')).status,401);
 const r=await req(origin+'/mcp','standings');assert.equal(r.status,200);
 const result=await r.text();assert.match(result,/Spieler 1/);assert.doesNotMatch(result,/Alice|Bob|public_path/);
 const denied=await req(origin+'/mcp','prepare_history');assert.match(await denied.text(),/error|not found|isError/i);
 }finally{server.close();}
});
test('Team bot completes the day wizard, advances rounds and saves without a second approval',async()=>{
 const {game}=await fixture();await matchAction(1,game.id,'cancel',{reason:'Test'},key());
 let msg,seq=0;const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return {message_id:++seq};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const from={id:3},chat={id:3,type:'private'};
 const click=async label=>{const b=msg.options.reply_markup.inline_keyboard.flat().find(x=>matchesLabel(x.text,label));assert.ok(b,label+' fehlte: '+msg.text);await ctl.onCallback({id:key(),from,message:{chat,message_id:seq},data:b.callback_data});};
 await ctl.home(3,3);
 for(const label of ['▶ Jetzt spielen','Alice','Auswahl übernehmen','Überspringen','Bob','Auswahl übernehmen','Überspringen','0,33 l','Jetzt starten','Alice','Glanzparade','Glanzparade · 1','Rückgängig','Strafbiere erhalten +1','Runde weiter','Gewinner melden','Alice','Ergebnis speichern'])await click(label);
 assert.match(msg.text,/Sieger: Alice/);
 const m=(await db.query("SELECT * FROM match_ops WHERE status='finished'")).rows[0];assert.equal(m.current_round,2);
 assert.equal(m.beer_ml,330);
 assert.match(msg.text,/🧤/);
 const stats=await turboStats(null,db,{beerMl:330});
 assert.equal(stats.rows.find(p=>p.name==='Alice').metrics.parade,1);
 assert.equal((await turboStats(null,db,{beerMl:500})).rows.length,0);
});

test('Invited Turbo member signs in without a manual website account and loses access after revocation',async()=>{
 const {confirmWebLogin}=await import('../src/site-auth.js');
 await db.query("UPDATE event_control SET mode='turbo',site_methods='[\"telegram\"]' WHERE id=1");
 process.env.TELEGRAM_BOT_USERNAME='FtbTestBot';
 await loginServer(async base=>{
  const r=await fetch(base+'/login'),csrf=formToken(await r.text()),cookie=cookiePair(r);
  const post=(path,c,data)=>fetch(base+path,{method:'POST',headers:{cookie:c,origin:base},body:new URLSearchParams({csrf,...data})});
  const start=await post('/login/telegram',cookie,{});
  const token=/data-token="([\w-]+)"/.exec(await start.text())[1];
  await assert.rejects(()=>confirmWebLogin(token,55,true),/freigegeben/);
  const invite=await inviteTeam(1,true);
  await joinTeam({id:55,first_name:'Test'},invite.token);
  await confirmWebLogin(token,55,false);
  await confirmWebLogin(token,55,true);
  const finish=await post('/login/telegram/check',cookie+'; '+cookiePair(start),{token});
  assert.equal((await finish.json()).ready,true);
  const visit=()=>fetch(base+'/statistik',{redirect:'manual',headers:{cookie:cookiePair(finish)}});
  assert.equal((await visit()).status,200);
  await db.query("UPDATE staff SET role='revoked' WHERE telegram_id=55");
  assert.match((await visit()).headers.get('location'),/^\/login/);
 });
});
test('History import previews the day profile and assigns measured values to the named participant',async()=>{
 const {alice,bob}=await fixture();
 const game={date:'2020-03-01',a:[bob.id],b:[alice.id],winner:'B',measurements:[{person:alice.id,hits:3}]};
  assert.throws(()=>draftHistory(1,{games:[{...game,measurements:[{person:alice.id,misses:1}]}]}));
 const {draft}=await draftHistory(1,{games:[{...game,profile:'standard'}]});
 const v=await previewDraft(1,draft);
 assert.match(v.lines[0],/Standard/);assert.match(v.lines[0],/Treffer 3/);
 await finishDraft(1,draft,v.version,key());
 assert.equal((await dayInfo(game.date)).profile,'standard');
 assert.equal((await turboStats(null,db,{year:'2020'})).rows.find(r=>r.id===alice.id).metrics.hits,3);
});

test('Integrated OAuth: DCR, Telegram consent, bound browser, PKCE, refresh and revocation',async()=>{
 const {createMcpApp}=await import('../src/mcp.js');
 const {createHash}=await import('node:crypto');
 const {revokeMcp}=await import('../src/mcp-consent.js');
 await fixture();
 const origin='https://mcp.example.org',resource=origin+'/mcp',redirect='https://chatgpt.com/connector_platform_oauth_redirect';
 const app=createMcpApp({MCP_ORIGIN:origin,MCP_ADMIN_ID:'1',MCP_IMPORTS:'1',MCP_CONTENT:'1'},undefined,{getBotName:async()=> 'FtbSyntheticBot'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const call=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(body),redirect:'manual'});
 const register=async(uri,method='none')=>fetch(base+'/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:[uri],token_endpoint_auth_method:method,grant_types:['authorization_code','refresh_token'],response_types:['code']})});
 const rpc=token=>fetch(base+'/mcp',{method:'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
 try{
  const unauthorized=await rpc();assert.equal(unauthorized.status,401);assert.match(unauthorized.headers.get('www-authenticate'),/oauth-protected-resource/);
  const md=await fetch(base+'/.well-known/oauth-protected-resource/mcp').then(r=>r.json());
  const as=await fetch(base+'/.well-known/oauth-authorization-server').then(r=>r.json());
  assert.equal(md.resource,resource);assert.equal(md.authorization_servers[0],as.issuer);assert.equal(as.token_endpoint,origin+'/token');assert.deepEqual(as.code_challenge_methods_supported,['S256']);
  assert.equal((await register('https://evil.example/callback')).status,400);
  const reg=await register(redirect);assert.equal(reg.status,201);const client=(await reg.json()).client_id;
  const verifier='v'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
  const auth=await fetch(base+'/authorize?'+new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',resource,scope:'stats:read imports:draft content:write',state:'test-state'}),{redirect:'manual'});
  assert.equal(auth.status,200);const html=await auth.text();const token=/start=mcp_turbo_([\w-]{32})/.exec(html)[1];const cookie=cookiePair(auth);
  assert.match(auth.headers.get('set-cookie'),/Secure/);
  assert.equal(auth.headers.get('referrer-policy'),'strict-origin');
  for(const other of ['null','https://other.example',undefined]){
   const refused=await call('/oauth/complete',{token},{cookie,...(other?{origin:other}:{})});
   assert.equal(refused.status,403);
  }
  const complete=(c=cookie)=>call('/oauth/complete',{token},{cookie:c,origin});
  assert.equal((await complete('')).status,403);assert.match(await (await complete()).text(),/fehlt noch/);
  let msg;const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return {message_id:1};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
  const old=process.env.INSTANCE_ID;process.env.INSTANCE_ID='turbo';
  try {
   const start=id=>ctl.onMessage({from:{id},chat:{id,type:'private'},message_id:1,text:'/start mcp_turbo_'+token});
   await start(3);assert.match(msg.text,/nicht erlaubt/);
   await start(1);assert.match(msg.text,/Browser-Code/);const button=msg.options.reply_markup.inline_keyboard[0][0];assert.equal(button.text,'✅ MCP-Zugriff bestätigen');
   await ctl.onCallback({id:key(),from:{id:1},message:{chat:{id:1,type:'private'},message_id:1},data:button.callback_data});
   assert.match(msg.text,/bestätigt/);
  }finally{if(old===undefined)delete process.env.INSTANCE_ID;else process.env.INSTANCE_ID=old;}
  const done=await complete();assert.equal(done.status,303);const url=new URL(done.headers.get('location'));assert.equal(url.searchParams.get('state'),'test-state');const code=url.searchParams.get('code');assert.ok(code);
  assert.equal((await complete()).status,403);
  const grant={grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect,resource,client_id:client};
  assert.equal((await call('/token',{...grant,code_verifier:'x'.repeat(43)})).status,400);
  assert.equal((await call('/token',{...grant,resource:'https://other.example/mcp'})).status,400);
  assert.equal((await call('/token',{...grant,redirect_uri:'https://evil.example'})).status,400);
  const exchange=await call('/token',grant);assert.equal(exchange.status,200);const access=await exchange.json();assert.ok(access.access_token);assert.equal((await call('/token',grant)).status,400);
  const tools=await rpc(access.access_token);assert.equal(tools.status,200);const listing=await tools.text();for(const name of ['prepare_history','get_content','prepare_rules','set_awards'])assert.ok(listing.includes(name),name);
  const refresh={grant_type:'refresh_token',client_id:client,refresh_token:access.refresh_token,resource,scope:'stats:read'};
  const rotated=await call('/token',refresh);assert.equal(rotated.status,200);const next=await rotated.json();
  assert.equal((await rpc(access.access_token)).status,401);assert.equal((await call('/token',refresh)).status,400);
  const read=await rpc(next.access_token);assert.equal(read.status,200);assert.doesNotMatch(await read.text(),/prepare_history|set_awards|prepare_rules/);
  await revokeMcp(1);assert.equal((await rpc(next.access_token)).status,401);
 } finally {await new Promise(r=>server.close(r));}
});

test('Turbo roster list is available to members, skips duplicate names and validates the whole list',async()=>{
 const {addPlayers}=await import('../src/matchday.js');
 await db.query("UPDATE event_control SET mode='turbo' WHERE id=1");
 let msg,seq=0;const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return {message_id:++seq};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const from={id:3},chat={id:3,type:'private'};
 const click=async label=>{const b=msg.options.reply_markup.inline_keyboard.flat().find(x=>matchesLabel(x.text,label));assert.ok(b,label+' fehlte: '+msg.text);await ctl.onCallback({id:key(),from,message:{chat,message_id:seq},data:b.callback_data});};
 await ctl.home(3,3);await click('Spieler & Team');await click('Spieler hinzufügen');
 await ctl.onMessage({from,chat,message_id:99,text:'Max\nAnna, Robin\nmax'});
 assert.match(msg.text,/4 Namen/);
 assert.equal((await db.query('SELECT count(*)::int n FROM people')).rows[0].n,0);
 await click('Spieler speichern');assert.match(msg.text,/3 Spieler hinzugefügt, 1 bereits vorhanden/);
 assert.deepEqual((await db.query('SELECT name FROM people ORDER BY id')).rows.map(p=>p.name),['Max','Anna','Robin']);
 const again=await addPlayers(3,'Anna, Robin',key());assert.equal(again.people,0);
 await assert.rejects(()=>addPlayers(3,'Gültig\n'+'X'.repeat(101),key()),/gültigen Namen/);
 assert.equal((await db.query('SELECT count(*)::int n FROM people')).rows[0].n,3);
 await db.query("UPDATE staff SET role='revoked' WHERE telegram_id=3");
 await assert.rejects(()=>addPlayers(3,'Hugo',key()),/Berechtigung/);
 await db.query("UPDATE event_control SET mode='classic' WHERE id=1");
 await assert.rejects(()=>addPlayers(1,'Hugo',key()),/Turbo/);
});

test('Linked Telegram accounts never replace the player name in public matches, profiles, rankings or CSV',async()=>{
 const {alice,game}=await fixture();
 const {rememberTelegram}=await import('../src/groups.js');
 await rememberTelegram({id:3,username:'PrivateAccount'});
 assert.equal((await actor(3)).display_name,'@PrivateAccount');
 assert.equal((await getMatch(game.id)).roster.find(r=>r.person_id===alice.id).name,'Alice');
 await matchAction(1,game.id,'report',{side:'A'},key());await matchAction(1,game.id,'approve',{},key());
 await rememberTelegram({id:3,username:'ChangedAccount'});
 const stats=await turboStats(null,db,{year:'all'});
 assert.equal(stats.rows.find(r=>r.id===alice.id).name,'Alice');
 assert.match(statisticsCsv(stats),/Alice/);assert.doesNotMatch(statisticsCsv(stats),/PrivateAccount|ChangedAccount/);
 const path=(await db.query('SELECT public_path FROM people WHERE id=$1',[alice.id])).rows[0].public_path;
 await loginServer(async base=>{
  for(const url of ['/personen','/personen/'+path,'/statistik?year=all','/spiele/'+game.id,'/api/live']){
   const response=await fetch(base+url);assert.equal(response.status,200,url);
   const html=await response.text();assert.match(html,/Alice/,url);assert.doesNotMatch(html,/PrivateAccount|ChangedAccount/,url);
  }
 });
});

test('Telegram navigation prioritises daily play, keeps setup nested and offers back only when a previous step exists',async()=>{
 await db.query("UPDATE event_control SET mode='turbo' WHERE id=1");
 let msg;const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const q=data=>({id:key(),from:{id:1},message:{chat:{id:1,type:'private'}},data});
 const buttons=()=>msg.options.reply_markup.inline_keyboard.flat();
 const click=async label=>{const b=buttons().find(x=>matchesLabel(x.text,label));assert.ok(b,label);await ctl.onCallback(q(b.callback_data));};
 await ctl.home(1,1);
 assert.ok(buttons().some(b=>b.text==='▶ Jetzt spielen'));
 assert.ok(buttons().some(b=>b.text==='🏆 Jahresrangliste'));
 assert.ok(!buttons().some(b=>['day:invite','day:revoke','imports','page','tournament','day:person'].includes(b.callback_data)));
 await click('Spieler & Team');assert.ok(buttons().some(b=>b.text==='🔗 Teammitglied einladen'));
 await click('Spieler hinzufügen');assert.ok(!buttons().some(b=>b.callback_data.startsWith('form:back:')));
 await click('Abbrechen');assert.match(msg.text,/Spieler & Team/);
 await click('Spieler hinzufügen');await ctl.onMessage({from:{id:1},chat:{id:1,type:'private'},message_id:123,text:'Max'});
 await click('Zurück');assert.match(msg.text,/Schritt 1\/1/);assert.ok(!buttons().some(b=>b.callback_data.startsWith('form:back:')));
 await click('Abbrechen');await click('Übersicht');await click('Zugänge & Einstellungen');
 assert.ok(buttons().some(b=>b.text==='🌐 Website gestalten'));assert.ok(buttons().some(b=>b.text==='📥 Importentwürfe'));
 await click('Instanz & Website-Zugang');await click('Alle Website-Sitzungen widerrufen');
 assert.ok(!buttons().some(b=>b.callback_data.startsWith('form:back:')));
 await click('Verwerfen');assert.ok(!ctl.drafts.get('1'));
 assert.equal(buttonLabel('Hilfe','help'),'ℹ️ Hilfe');assert.equal(buttonLabel('Hilfe','form:pick:123:0'),'Hilfe');
 assert.equal(buttonLabel('✅ Alice','form:pick:123:0'),'✅ Alice');
});

test('Testdaten appear in both website modes, remain distinct from real records and disappear after clearing',async()=>{
 const {savePage}=await import('../src/page-settings.js');
 for(const mode of ['turbo','classic']){
  await db.query('UPDATE event_control SET mode=$1 WHERE id=1',[mode]);
  const rosterCount=Number((await db.query('SELECT count(*) n FROM people')).rows[0].n);
  const matchCount=Number((await db.query('SELECT count(*) n FROM match_ops')).rows[0].n);
  let msg;const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return{};},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
  const q=data=>({id:key(),from:{id:1},message:{chat:{id:1,type:'private'}},data});
  const click=async label=>{const b=msg.options.reply_markup.inline_keyboard.flat().find(x=>matchesLabel(x.text,label));assert.ok(b,label);await ctl.onCallback(q(b.callback_data));};
  await ctl.onCallback(q('demo'));await click('Testdaten erstellen');await click('Speichern');assert.match(msg.text,/Testdaten sichtbar/);
  await loginServer(async base=>{
   for(const path of ['/','/spielplan','/statistik',mode==='turbo'?'/personen':'/teams']){
    const res=await fetch(base+path);assert.equal(res.status,200);const html=await res.text();assert.match(html,/class="demo-preview"/,path);assert.match(html,/Test · (Alex|Nord)/,path);assert.doesNotMatch(html,/href="\/spiele\/demo-/);
   }
   assert.doesNotMatch(await (await fetch(base+'/api/live')).text(),/Test ·/);
   if(mode==='turbo')assert.doesNotMatch(await (await fetch(base+'/statistik/gesamt.csv')).text(),/Test ·/);
   await ctl.onCallback(q('demo'));await click('Testdaten löschen');await click('Speichern');assert.match(msg.text,/Testdaten entfernt/);
   assert.doesNotMatch(await (await fetch(base+'/')).text(),/class="demo-preview"/);
  });
  assert.equal(Number((await db.query('SELECT count(*) n FROM people')).rows[0].n),rosterCount);
  assert.equal(Number((await db.query('SELECT count(*) n FROM match_ops')).rows[0].n),matchCount);
 }
});

test('Telegram group control is opt in, scoped to the current group, and never grants role or draft ownership',async()=>{
 const {alice,bob,game}=await fixture();
 const sent=[],answered=[];let seq=0;
 const ctl=createBotController({sendMessage:async(chat,text,options)=>{sent.push({chat,text,options});return {message_id:++seq};},answerCallbackQuery:async(id,options)=>answered.push(options),deleteMessage:async()=>{}});
 const chat={id:-4001,type:'supergroup',title:'Vereinsgruppe'};
 const message=(id,text,c=chat)=>ctl.onMessage({from:{id},chat:c,message_id:++seq,text});
 const callback=(id,data,c=chat)=>ctl.onCallback({id:key(),from:{id},data,message:{chat:c,message_id:seq}});
 await db.query("INSERT INTO telegram_groups(chat_id,title,enabled_by) VALUES(-4001,'Verein',1)");
 await message(1,'/ftb');assert.equal(sent.length,0);
 await message(3,'/steuerung an');assert.equal((await db.query('SELECT control_enabled FROM telegram_groups')).rows[0].control_enabled,false);
 await message(1,'/steuerung an');assert.equal((await db.query('SELECT control_enabled FROM telegram_groups')).rows[0].control_enabled,true);
 await db.query("UPDATE settings SET title='Vereinsabend' WHERE id=1");
 await message(1,'/ftb');assert.match(sent.at(-1).text,/^\[Vereinsabend\]/);
 const options=sent.at(-1).options.reply_markup.inline_keyboard.flat();
 assert.ok(options.some(b=>b.callback_data==='day:live'));assert.ok(!options.some(b=>b.callback_data==='manage'));
 const before=sent.length;await message(99,'/ftb');assert.equal(sent.length,before);
 await callback(3,'manage');assert.equal(sent.length,before);assert.match(answered.at(-1).text,/Keine Berechtigung/);
 await callback(1,'day:live');
 const owner=ctl.drafts.get('-4001:1');assert.ok(owner);
 const pick=sent.at(-1).options.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith('form:pick:'));
 await callback(3,pick.callback_data);assert.equal(owner.step,0);assert.equal(ctl.drafts.has('-4001:3'),false);
 await callback(3,'day:live');assert.ok(ctl.drafts.get('-4001:3'));assert.notEqual(owner.nonce,ctl.drafts.get('-4001:3').nonce);
 await callback(1,pick.callback_data);assert.ok(owner.values.sideA.length);
 await message(1,'/abbrechen');assert.ok(!ctl.drafts.get('-4001:1'));assert.ok(ctl.drafts.get('-4001:3'));
 // Permissions come from FTB, not group membership or shared buttons.
 await matchAction(1,game.id,'report',{side:'A'},key());const m=await getMatch(game.id);
 await callback(3,`approve:${game.id}:${m.version}`);assert.equal((await getMatch(game.id)).status,'pending');
 await callback(2,`approve:${game.id}:${m.version}`);assert.equal((await getMatch(game.id)).status,'finished');
 await message(1,'/steuerung aus');const previous=sent.length;await callback(1,'day:live');assert.equal(sent.length,previous);
 // Another group does not inherit the binding.
 await message(1,'/ftb',{...chat,id:-4002});assert.equal(sent.length,previous);
 await db.query("UPDATE staff SET role='revoked' WHERE telegram_id=3");await message(1,'/steuerung an');await callback(3,'day:live');assert.ok(!ctl.drafts.get('-4001:3')||ctl.drafts.get('-4001:3').step===0);
});

test('Uploaded site PNG is also the favicon and empty logos return no icon',async()=>{
 const {savePage}=await import('../src/page-settings.js');
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
 await savePage(1,'logo',{value:'data:image/png;base64,'+png.toString('base64')},key());
 await loginServer(async base=>{
  const res=await fetch(base+'/favicon.ico');assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await res.arrayBuffer()),png);
  assert.match(await (await fetch(base+'/')).text(),/<link rel="icon" href="\/favicon.ico">/);
  await savePage(1,'logo',{value:null},key());assert.equal((await fetch(base+'/favicon.ico')).status,204);
 });
});

test('Compose group pins reserve separate chat IDs and reject copied callbacks across groups and private chats',async()=>{
 const {parseInstances,createGateway}=await import('../src/gateway.js');
 const instances=parseInstances(JSON.stringify([{id:'one',name:'Eins',url:'http://one:3000',secret:'a'.repeat(48),groupChatId:'-5551'},{id:'two',name:'Zwei',url:'http://two:3000',secret:'b'.repeat(48),groupChatId:'-5552'}]));
 assert.throws(()=>parseInstances(JSON.stringify([instances[0],{...instances[1],groupChatId:'-5551'}])),/Gruppen-ID/);
 let sent;const forwarded=[],bot={sendMessage:async(...a)=>{sent=a;return{};},answerCallbackQuery:async()=>{}};
 const gateway=await createGateway({bot,pool:db,instances,request:async(url,options)=>{forwarded.push({url,...JSON.parse(options.body)});return {ok:true,json:async()=>({})};}});
 const group={id:-5551,type:'supergroup'},other={id:-5552,type:'supergroup'};
 await gateway.onMessage({from:{id:3},chat:group,text:'/ftb',message_id:1});assert.match(forwarded.at(-1).url,/one/);
 await gateway.onMessage({from:{id:3},chat:other,text:'/ftb',message_id:1});assert.match(forwarded.at(-1).url,/two/);
 const server=gateway.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const res=await fetch('http://127.0.0.1:'+server.address().port+'/rpc/one',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+instances[0].secret},body:JSON.stringify({method:'sendMessage',args:[group.id,'[Seitentitel]\nSpiel',{reply_markup:{inline_keyboard:[[{text:'Spiel',callback_data:'match:12'}]]}}]})});assert.equal(res.status,200);
  const token=sent[2].reply_markup.inline_keyboard[0][0].callback_data;
  const click=(id,chat)=>gateway.onCallback({id:key(),from:{id},message:{chat},data:token});
  await click(3,group);assert.equal(forwarded.at(-1).payload.from.id,3);assert.equal(forwarded.at(-1).payload.data,'match:12');
  await click(4,group);assert.equal(forwarded.at(-1).payload.from.id,4);
  const count=forwarded.length;await click(4,other);await click(4,{id:4,type:'private'});assert.equal(forwarded.length,count);
 }finally{await new Promise(r=>server.close(r));}
 const {groupState}=await import('../src/groups.js');const old=process.env.TELEGRAM_GROUP_ID;process.env.TELEGRAM_GROUP_ID='-5551';
 try{assert.equal((await groupState(-5551)).control_enabled,true);assert.equal(await groupState(-5552),null);}finally{if(old===undefined)delete process.env.TELEGRAM_GROUP_ID;else process.env.TELEGRAM_GROUP_ID=old;}
});

test('Live game controls have two player columns, targeted nonnegative corrections, confirmed cancellation and recovery',async()=>{
 const {saveGame,today}=await import('../src/matchday.js');
 const f=await fixture();await matchAction(1,f.game.id,'cancel',{reason:'Test'},key());
 const {id}=await saveGame(3,{date:await today(),profile:'standard',a:[f.alice.id],b:[f.bob.id]},key());
 const m=await getMatch(id),sid=m.roster.find(r=>r.person_id===f.alice.id).id,other=m.roster.find(r=>r.person_id===f.bob.id).id;
 let msg,seq=0;const alerts=[],ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return{message_id:++seq};},answerCallbackQuery:async(id,o)=>alerts.push(o),deleteMessage:async()=>{}});
 const q=(data,id=3)=>({id:key(),from:{id},data,message:{chat:{id,type:'private'},message_id:seq}});
 const rows=()=>msg.options.reply_markup.inline_keyboard;
 const click=async label=>{const b=rows().flat().find(b=>matchesLabel(b.text,label));assert.ok(b,label);await ctl.onCallback(q(b.callback_data));};
 await ctl.onCallback(q('match:'+id));assert.deepEqual(rows()[0].map(b=>b.text),['Gruppe A','Gruppe B']);assert.deepEqual(rows()[1].map(b=>b.text),['Alice','Bob']);
 assert.ok(!rows().flat().some(b=>b.callback_data==='list:mine:0'));
 assert.ok(rows().some(r=>r.some(b=>matchesLabel(b.text,'Pausieren'))&&r.some(b=>matchesLabel(b.text,'Spiel abbrechen'))));
 assert.ok(rows().some(r=>r.some(b=>matchesLabel(b.text,'Problem melden'))&&r.some(b=>matchesLabel(b.text,'Gewinner melden'))));
 await click('Alice');assert.ok(rows().some(r=>r[0].text.includes('Alice')&&matchesLabel(r[1].text,'Leer melden')));
 await click('Treffer +1');await click('Strafbiere erhalten +1');
 await ctl.onCallback(q(`metric:${id}:${sid}:hits:minus`));
 let vals=await metricAction(3,id,other,'hits','add',key());assert.ok(vals);
 const {metricValues}=await import('../src/operations.js');
 vals=await metricValues(id);assert.equal(vals.find(v=>v.subject_id===sid&&v.metric==='hits').total,0);assert.equal(vals.find(v=>v.subject_id===sid&&v.metric==='received').total,1);
 await ctl.onCallback(q(`metric:${id}:${sid}:hits:minus`));assert.match(alerts.at(-1).text,/Kein positiver Wert/);
 await click('Leer melden');await click('Leer zurücknehmen');assert.ok(!(await metricValues(id)).some(v=>v.subject_id===sid&&v.metric==='empty_round'));
 await click('Runde weiter');assert.match(msg.text,/Alice/);assert.equal((await getMatch(id)).current_round,2);
 await click('Spiel abbrechen');assert.equal((await getMatch(id)).status,'live');assert.match(msg.text,/7 Tage/);
 await click('Zurück zum Spiel');assert.equal((await getMatch(id)).status,'live');
 await click('Spiel abbrechen');await click('Abbruch bestätigen');assert.equal((await getMatch(id)).status,'cancelled');
 assert.ok((await metricValues(id)).some(v=>v.subject_id===sid&&v.metric==='received'));
 assert.equal((await turboStats(null)).rows.length,0);
 await click('Spiel wiederherstellen');await click('Wiederherstellen bestätigen');assert.equal((await getMatch(id)).status,'paused');
 await click('Fortsetzen');assert.equal((await getMatch(id)).status,'live');
 await matchAction(3,id,'cancel',{},key());await db.query("UPDATE match_ops SET cancelled_at=now()-interval '8 days' WHERE id=$1",[id]);await assert.rejects(()=>matchAction(3,id,'recover',{},key()),/Frist/);
});

test('Personal pins survive navigation and controller restart; only participants and helpers receive them',async()=>{
 const f=await fixture(),sent=[],pinned=[],unpinned=[],deleted=[];let seq=0;
 const bot={sendMessage:async(chat,text,options)=>{const message_id=++seq;sent.push({chat:String(chat),text,options,message_id});return {message_id};},pinChatMessage:async(chat,id,options)=>{assert.equal(options.disable_notification,true);pinned.push({chat:String(chat),id});},unpinChatMessage:async(chat,options)=>unpinned.push({chat:String(chat),id:options.message_id}),deleteMessage:async(chat,id)=>deleted.push(id),answerCallbackQuery:async()=>{}};
 const ctl=createBotController(bot);await ctl.home(3,3);
 assert.deepEqual(pinned.map(p=>p.chat).sort(),['2','3','4']);assert.ok(!pinned.some(p=>p.chat==='1'));
 const shortcut=sent.find(x=>x.chat==='3'&&x.options.reply_markup.inline_keyboard[0][0].callback_data==='pinmatch:'+f.game.id);assert.ok(shortcut);
 const ctl2=createBotController(bot);await ctl2.home(3,3);assert.equal(pinned.length,3);assert.ok(!deleted.includes(shortcut.message_id));
 await ctl2.onCallback({id:key(),from:{id:3},data:'pinmatch:'+f.game.id,message:{chat:{id:3,type:'private'},message_id:shortcut.message_id}});
 assert.ok(!deleted.includes(shortcut.message_id));
 await matchAction(2,f.game.id,'cancel',{},key());await ctl2.refreshPins();assert.equal(unpinned.length,3);
 assert.equal((await db.query('SELECT count(*)::int n FROM bot_match_pins')).rows[0].n,0);
});

test('Recovery never overrides a conflicting game and other Turbo members cannot cancel someone else’s game',async()=>{
 const f=await fixture();await matchAction(1,f.game.id,'cancel',{},key());
 const {saveGame,today}=await import('../src/matchday.js');
 const {id}=await saveGame(3,{date:await today(),profile:'standard',a:[f.alice.id],b:[f.bob.id]},key());
 await db.query("INSERT INTO staff(telegram_id,display_name,role) VALUES(99,'Unbeteiligt','helper')");
 await assert.rejects(()=>matchAction(99,id,'cancel',{},key()),/Beteiligte/);
 await matchAction(3,id,'cancel',{},key());
 const another=await saveGame(4,{date:await today(),profile:'standard',a:[f.alice.id],b:[f.bob.id]},key());assert.ok(another.id);
 await assert.rejects(()=>matchAction(3,id,'recover',{},key()),/bereits/);
});

test('Pinned shortcut survives gateway callback expiry and is bound to the private chat and originating instance',async()=>{
 const {parseInstances,createGateway}=await import('../src/gateway.js');
 const instances=parseInstances(JSON.stringify([{id:'one',name:'Eins',url:'http://one:3000',secret:'a'.repeat(48)},{id:'two',name:'Zwei',url:'http://two:3000',secret:'b'.repeat(48)}]));
 const forwarded=[],calls=[];let sent;
 const bot={sendMessage:async(...a)=>{sent=a;return {message_id:7};},pinChatMessage:async(...a)=>{calls.push(a);return true;},unpinChatMessage:async(...a)=>{calls.push(a);return true;},answerCallbackQuery:async()=>{}};
 const gateway=await createGateway({bot,pool:db,instances,request:async(url,options)=>{forwarded.push({url,...JSON.parse(options.body)});return {ok:true,json:async()=>({})};}});
 const server=gateway.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const rpc=(method,args)=>fetch('http://127.0.0.1:'+server.address().port+'/rpc/one',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+instances[0].secret},body:JSON.stringify({method,args})});
  assert.equal((await rpc('sendMessage',[3,'Spiel',{reply_markup:{inline_keyboard:[[{text:'Öffnen',callback_data:'pinmatch:12'}]]}}])).status,200);
  const token=sent[2].reply_markup.inline_keyboard[0][0].callback_data;assert.ok(token.startsWith('p:one:12:'));assert.ok(Buffer.byteLength(token)<=64);
  assert.equal((await rpc('pinChatMessage',[3,7,{disable_notification:true}])).status,200);
  await db.query("UPDATE gateway_callbacks SET expires_at=now()-interval '2 days'");
  await gateway.onCallback({id:key(),from:{id:3},message:{chat:{id:3,type:'private'}},data:'select:two'});
  await gateway.onCallback({id:key(),from:{id:3},message:{chat:{id:3,type:'private'}},data:token});
  assert.match(forwarded.at(-1).url,/one/);assert.equal(forwarded.at(-1).payload.data,'pinmatch:12');
  const before=forwarded.length;for(const [id,chat,data] of [[4,{id:4,type:'private'},token],[3,{id:-1,type:'group'},token],[3,{id:3,type:'private'},token.slice(0,-1)+(token.endsWith('0')?'1':'0')]])await gateway.onCallback({id:key(),from:{id},message:{chat},data});
  assert.equal(forwarded.length,before);
  assert.equal((await rpc('unpinChatMessage',[3,{message_id:7}])).status,200);assert.equal(calls.length,2);
 }finally{await new Promise(r=>server.close(r));}
});

test('Private live and statistics preserve drafts, verify access and edit the same topic card',async()=>{
 await fixture();
 const sent=[],edits=[];
 let fail=false;
 const controller=createBotController({
  sendMessage:async(chat,text,opts)=>{sent.push({chat,text,opts});return {message_id:sent.length};},
  editMessageText:async(text,opts)=>{edits.push(opts);if(fail)throw Error('sensitive API failure');},
  deleteMessage:async()=>{}
 },{username:'FtbBot'});
 const draft={expires:Date.now()+60000,step:1};
 controller.drafts.set('1',draft);
 const run=(text,id=1,chat=id,thread=33)=>controller.onMessage({from:{id},chat:{id:chat,type:chat<0?'supergroup':'private'},message_thread_id:thread,text});
 await run('/live@OtherBot');assert.equal(sent.length,0);
 await run('/live@FtbBot');assert.match(sent[0].text,/Alice/);assert.equal(sent[0].opts.message_thread_id,33);
 await run('/live');assert.equal(sent.length,1);assert.equal(edits[0].message_id,1);
 await run('/live',1,1,55);assert.equal(sent[1].opts.message_thread_id,55);
 await run('/statistik@FtbBot');assert.match(sent.at(-1).text,/Jahresrangliste/);
 await run('/live',8);assert.match(sent.at(-1).text,/Berechtigung/);
 await run('/statistik',1,-21);assert.match(sent.at(-1).text,/nicht verbunden/);
 fail=true;await run('/live');assert.match(sent.at(-1).text,/Abruf fehlgeschlagen/);assert.doesNotMatch(sent.at(-1).text,/sensitive/);
 assert.equal(controller.drafts.get('1'),draft);assert.equal(draft.step,1);
});

test('Private topics override last selection without routing unknown topics to that selection',async()=>{
 const {createGateway}=await import('../src/gateway.js');
 const prev=process.env.FTB_TOPICS;process.env.FTB_TOPICS='1';
 try{
  const calls=[],sent=[];
  const gateway=await createGateway({pool:db,instances:['one','two'].map(id=>({id,name:id,url:'http://'+id})),bot:{
   sendMessage:async(c,t,opts)=>sent.push(opts),answerCallbackQuery:async()=>{}
  },request:async(url,o)=>{calls.push([url,JSON.parse(o.body).payload.text]);return {ok:true};}});
  const m={chat:{type:'private',id:727},from:{id:727},text:'/live@FtbBot'};
  await gateway.onMessage(m);
  const data=sent[0].reply_markup.inline_keyboard[0][0].callback_data;
  await gateway.onCallback({id:'select',from:m.from,message:{chat:m.chat},data});
  assert.deepEqual(calls[0],['http://one/internal/update','/live']);
  await db.query("INSERT INTO ftb_topics VALUES(727,'two',41,'Topic')");
  await gateway.onMessage({...m,message_thread_id:41});assert.match(calls.at(-1)[0],/two/);
  await gateway.onMessage({...m,message_thread_id:42});assert.equal(calls.length,2);
  await gateway.onMessage(m);assert.match(calls.at(-1)[0],/one/);
 }finally{if(prev===undefined)delete process.env.FTB_TOPICS;else process.env.FTB_TOPICS=prev;}
});

test('Date intervals, sessions, coverage, opponents and monthly gaps use the same finished games',async()=>{
 const {alice,bob}=await fixture();
 const {gameData,profile}=await import('../src/insights.js');
 const {months}=await import('../src/dashboard.js');
 const filter={from:'2020-01-01',to:'2020-03-31'};
 for(const [date,winner,values] of [['2020-01-01','A',{hits:3,received:0}],['2020-01-01','B',{hits:5}],['2020-03-31','A',{hits:1}],['2020-04-01','B',{hits:10}]]){
  await saveGame(1,{date,winner,a:[alice.id],b:[bob.id],profile:'standard',values:{0:values}},key());
 }
 const data=await turboStats(null,db,filter,true),games=gameData(data),x=profile(games,alice.id);
 assert.deepEqual(months(games,data.period).map(m=>m.value),[2,0,1]);
 assert.equal(x.games,3);assert.equal(x.hits,9);assert.equal(x.covered,3);assert.ok(!('attempts' in x));
 assert.equal(x.longest,null);assert.equal(x.against[0].wins,2);
 assert.equal(data.rows[0].metrics.received,0);assert.equal(data.rows[1].metrics.received,null);
 const s=(await dayInfo('2020-03-31')).session_id;
 assert.equal((await insights(alice.id,{...filter,s})).games,1);
 await assert.rejects(()=>turboStats(null,db,{from:filter.to,to:filter.from}),/Zeitraum/);
 await loginServer(async base=>{
  const params=new URLSearchParams({...filter,s});
  const html=await fetch(base+'/statistik?'+params).then(r=>r.text());
  assert.match(html,/Alice/);assert.ok(html.includes('s='+s+'&amp;year=all'));
  const detail=await fetch(base+'/personen/'+alice.id+'?'+params).then(r=>r.text());
  assert.doesNotMatch(detail,/Trefferquote|Fehlwürfe/);assert.doesNotMatch(detail.split("<h2>Spielhistorie</h2>").at(-1),/01\.01\.20/);
  const csv=await fetch(base+'/statistik/'+s+'.csv?'+params).then(r=>r.text());
  assert.match(csv,/"Alice";"1";"1";"0"/);
 });
});

import {codec,initInbox,acceptBatch,processOne,bindTarget} from '../src/inbox.js';
import {deliverOne,queuePrivate} from '../src/notifications.js';
import {splitText} from '../src/telegram-api.js';
test('durable Telegram batch survives duplicate delivery, restart and changed route',async()=>{
 await initInbox(db);
 const box=codec('synthetic'),c=await db.connect();
 const batch=Array.from({length:15},(_,i)=>({update_id:100+i,message:{chat:{id:1,type:'private'},from:{id:1},message_id:i+1,text:'sensitive'}}));
 try{
  await c.query('TRUNCATE tg_inbox,tg_cursor');
  assert.equal(await acceptBatch(c,'10',batch,box),115);
  await acceptBatch(c,'10',batch,box);
  const rows=(await c.query('SELECT payload FROM tg_inbox')).rows;
  assert.equal(rows.length,15);assert.ok(rows.every(x=>!x.payload.includes('sensitive')));
 }finally{c.release()}
 const seen=[];
 await processOne(db,'10',box,async()=>{await bindTarget('turbo');throw Error('rpc')});
 assert.equal(await processOne(db,'10',box,async()=>{}),false);
 await db.query('UPDATE tg_inbox SET due=now()');
 await processOne(db,'10',box,async()=>{await bindTarget('other');seen.push(-1)});
 const worker=async()=>{while(await processOne(db,'10',box,async(_,m)=>seen.push(m.message_id))){}};
 await Promise.all([worker(),worker()]);
 assert.deepEqual(seen,batch.slice(1).map(x=>x.message.message_id));
 assert.equal((await db.query('SELECT * FROM tg_inbox WHERE payload IS NOT NULL')).rowCount,0);
 const long='🙂'.repeat(4100);assert.equal(splitText(long).join(''),long);
});
test('outbox honours retries, delivery uncertainty and current preferences',async()=>{
 const send=async()=>queuePrivate(db,'approval','Test',['1']);
 for(const [code,state] of [[429,'pending'],[503,'pending'],[403,'failed'],[0,'unknown'],[200,'sent']]){
  await db.query('TRUNCATE tg_outbox');await send();
  await deliverOne({sendMessage:async()=>{if(code===200)return {message_id:7};throw {telegramStatus:code,retryAfter:9}}});
  assert.equal((await db.query('SELECT state FROM tg_outbox')).rows[0].state,state);
 }
 await send();await db.query('UPDATE staff SET notify_games=false');
 let called=false;await deliverOne({sendMessage:async()=>{called=true}});
 assert.equal(called,false);
});
test('private draft can resume after restart and an admin can check status',async()=>{
 await db.query("UPDATE event_control SET mode='turbo'");
 const from={id:1,first_name:'Test'},message={from,chat:{type:'private',id:1}},responses=[];
 const bot={sendMessage:async(c,text,opts)=>{responses.push({text,opts})},answerCallbackQuery:async()=>{}};
 let ctl=createBotController(bot);
 const click=data=>ctl.onCallback({id:key(),message,from,data});
 await click('day:person');
 await ctl.onMessage({...message,text:'Anna,Max'});
 ctl=createBotController(bot);
 await ctl.onMessage({...message,text:'/start'});
 assert.match(responses.at(-1).text,/Fortsetzen/);
 await click(responses.at(-1).opts.reply_markup.inline_keyboard[0][0].callback_data);
 assert.match(responses.at(-1).text,/Anna/);
 await click('abort');
 assert.equal((await db.query('SELECT * FROM bot_drafts')).rowCount,0);
 await click('alerts:starts:on');
 assert.equal((await actor(1)).notification_prefs.starts,true);
 await click('system');assert.match(responses.at(-1).text,/Systemstatus/);
});
test('admin demotion invalidates grants even after renewed promotion',async()=>{
 await db.query("INSERT INTO mcp_clients VALUES('demotion','{}') ON CONFLICT DO NOTHING");
 await db.query("INSERT INTO mcp_grants VALUES('testaccess','testrefresh','demotion',1,'https://test.example',ARRAY['stats:read'],now(),now())");
 await changeRole(1,2,'admin',key());
 await changeRole(2,1,'lead',key());
 await changeRole(2,1,'admin',key());
 assert.equal((await db.query("SELECT 1 FROM mcp_grants WHERE client_id='demotion'")).rowCount,0);
 assert.equal((await actor(1)).auth_epoch,2);
});
test('a transient metric failure returns to the worker and replay counts once',async()=>{
 const {game,alice}=await fixture(),match=await getMatch(game.id);
 const subject=match.roster.find(x=>x.person_id===alice.id);
 const bot=createBotController({answerCallbackQuery:async()=>{},sendMessage:async()=>{},editMessageText:async()=>{}});
 const q={id:key(),from:{id:3},message:{chat:{id:3,type:'private'},message_id:7},data:'metric:'+game.id+':'+subject.id+':hits:add'};
 const original=db.connect;
 db.connect=async function(...args){
  if(typeof args[0]==='function')return original.apply(db,args);
  throw Object.assign(Error('synthetic serialization failure'),{code:'40001'});
 };
 try{await assert.rejects(bot.onCallback(q),{code:'40001'})}finally{db.connect=original}
 await bot.onCallback(q);await bot.onCallback(q);
 assert.equal((await metricValues(game.id)).find(x=>x.metric==='hits').total,1);
});

import {seasonOf,seasonTable,ratings} from '../src/seasons.js';
import {playerPanel,leaderboard} from '../src/season-view.js';
import {thumbnail} from '../src/portraits.js';
test('season reconciles external games, cross-year totals, profiles and attendance without double counting',async()=>{
 const {alice,bob}=await fixture(),person=alice.id;
 const games=['2020-07-01','2021-01-10','2021-07-01'].map((date,i)=>({date,a:[person],opponent:'Guest club',event:'Cup',phase:'Finale',location:'Ort',tournament:true,final:true,reference:'cup'+i,winner:'A'}));
 const data={games,trainings:[{date:'2020-08-03',location:'Camp',event:'Training',people:[person,bob.id]}],
  profiles:[{person,number:8,role:'Läufer',position:'<Test>'}],
  seasons:[{person,season:2020,through:'2020-12-31',wins:3,losses:1,hitRate:31,rounds:2.5,penalties:1,bonus:1,seconds:4.78}]};
 const {draft}=await draftHistory(1,data),v=await previewDraft(1,draft);
 assert.equal(v.lines.length,6);assert.match(v.lines[0],/Guest club/);
 assert.equal((await seasonTable(2020)).length,0);
 await finishDraft(1,draft,v.version,key());
 const rows=await seasonTable(2020),r=rows.find(x=>x.id===person);
 assert.equal(r.wins,3);assert.equal(r.losses,1);assert.equal(r.recorded,1);
 assert.equal(r.training.length,1);assert.equal(r.cupWins,1);
 assert.equal(rows.find(x=>x.id===bob.id).played,0);
 assert.equal(r.attributes.Wurfgenauigkeit,76);
 assert.equal(r.attributes.Wurftechnik,59);
 assert.equal(r.attributes.Trinkgeschwindigkeit,95);
 assert.equal(r.attributes.Laufgeschwindigkeit,81);
 assert.equal(r.attributes.Flaschensicherheit,100);
 assert.equal(r.attributes.Erfahrung,62);
 assert.equal(ratings({}).Laufgeschwindigkeit,null);
 assert.equal(seasonOf('2021-06-30'),2021);
 assert.equal((await seasonTable(2021))[0].wins,2);
 assert.match(await playerPanel({id:person,name:'Alice'},2020),/&lt;Test&gt;/);
 assert.match(await leaderboard(2020),/Saison 2020/);
 await assert.rejects(()=>draftHistory(1,{games:[games[0]]}),/bereits/);
 await assert.rejects(()=>draftHistory(1,{games:[{...games[0],b:[bob.id]}]}),/Gegner/);
 assert.equal((await db.query("SELECT 1 FROM people WHERE name='Guest club'")).rowCount,0);
});
test('photo permission is bound to the current linked person and revision',async()=>{
 const {alice}=await fixture(),responses=[];
 const bot={sendMessage:async(c,text,opts)=>{responses.push({text,opts})},answerCallbackQuery:async()=>{}};
 const ctl=createBotController(bot);
 const click=(id,data)=>ctl.onCallback({id:key(),from:{id},message:{chat:{type:'private',id}},data});
 await click(2,'portrait:change');assert.equal(ctl.drafts.size,0);
 await click(3,'portrait:remove');
 const action=responses.at(-1).opts.reply_markup.inline_keyboard.flat().find(x=>x.callback_data.startsWith('form:save:'));
 await db.query('UPDATE staff SET person_id=NULL WHERE telegram_id=3');
 await click(3,action.callback_data);
 assert.equal((await db.query('SELECT * FROM player_profiles WHERE person_id=$1',[alice.id])).rowCount,0);
 await assert.rejects(()=>thumbnail('data:image/svg+xml;base64,AAAA'));
});
test('private JSON upload checks team assignment and leaves a pending preview only',async()=>{
 const {alice}=await fixture();
 const data={expectedPlayers:[{person:alice.id,name:'Alice'}],trainings:[{date:'2020-07-14',event:'Camp',location:'Ort',people:[alice.id]}]};
 const responses=[];
 const ctl=createBotController({downloadImage:async()=>Buffer.from(JSON.stringify(data)).toString('base64'),sendMessage:async(c,text)=>{responses.push(text)},answerCallbackQuery:async()=>{}});
 const message=(id,body)=>ctl.onMessage({from:{id},chat:{id,type:'private'},...body});
 await message(3,{text:'/importdatei'});assert.equal(ctl.drafts.size,0);
 await message(1,{text:'/importdatei'});
 await message(1,{document:{file_id:'synthetic',file_size:200}});
 assert.match(responses.at(-1),/Entwurf #/);
 assert.equal((await db.query('SELECT * FROM training_attendance')).rowCount,0);
 await assert.rejects(()=>draftHistory(1,{...data,expectedPlayers:[{person:alice.id,name:'Other'}]}),/Zuordnung/);
});

test('optional ranking hides placement and preserves stats, including season and exports',async()=>{
 const {alice,bob}=await fixture();
 const {siteConfig,configureSite}=await import('../src/site-control.js');
 const {groupStatistics}=await import('../src/groups.js');
 const {dashboard}=await import('../src/dashboard.js');
 await saveGame(1,{date:'2020-07-12',a:[alice.id],b:[bob.id],winner:'B',profile:'standard'},key());
 const cfg=await siteConfig();
 assert.equal(cfg.turbo_ranking,true);
 await assert.rejects(()=>configureSite(3,{ranking:false},key()),/Administrator/);
 const messages=[];
 const ctl=createBotController({sendMessage:async(c,text,opts)=>messages.push({text,opts}),answerCallbackQuery:async()=>{}});
 const click=data=>ctl.onCallback({id:key(),from:{id:1},message:{chat:{id:1,type:'private'}},data});
 await click('webconfig');
 const toggle=messages.at(-1).opts.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.startsWith('wc:ranking:'));
 await click(toggle.callback_data);
 assert.equal((await siteConfig()).turbo_ranking,false);
 const stats=await turboStats(null,db,{year:'2020'},true);
 assert.deepEqual(stats.rows.map(r=>r.name),['Alice','Bob']);
 assert.equal(stats.rows[1].win_rate,1);
 assert.ok(stats.rows.every(r=>!('place' in r)&&!('qualified' in r)));
 assert.equal((await seasonTable(2020))[0].name,'Alice');
 assert.doesNotMatch(statisticsCsv(stats),/Platz|Wertung|gewertet/);
 assert.ok((await statisticsPdf(stats)).length>500);
 assert.doesNotMatch(await groupStatistics({year:'2020'}),/Rangliste|ungewertet|Mindestspiele/);
 const html=dashboard(stats,{sort:'win_rate'},new URLSearchParams(),String);
 assert.doesNotMatch(html,/Platz|Rangliste|Ungewertet/);
 await configureSite(1,{ranking:true,minGames:1},key());
 const result=await turboStats(null,db,{year:'2020'});
 assert.equal(result.rows[0].name,'Bob');assert.equal(result.rows[0].place,1);
});

test('Empty team suggests a correctable result, rejects stale confirmation and shows medals',async()=>{
 const {saveGame,today}=await import('../src/matchday.js');
 const f=await fixture();await matchAction(1,f.game.id,'cancel',{reason:'Test'},key());
 const date=await today(),{id}=await saveGame(3,{date,profile:'standard',a:[f.alice.id],b:[f.bob.id]},key());
 const sid=(await getMatch(id)).roster[0].id;
 for(const metric of ['hits','round','hits','round','hits','distributed','distributed','empty_round'])await metricAction(3,id,sid,metric,'add',key());
 let msg;
 const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return{message_id:1}},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const click=data=>ctl.onCallback({id:key(),from:{id:3},data,message:{chat:{id:3,type:'private'},message_id:1}});
 const buttons=()=>msg.options.reply_markup.inline_keyboard.flat();
 await click('match:'+id);
 assert.match(buttons()[0].text,/Spiel beenden/);
 assert.ok(buttons().some(b=>b.text.includes('Leer · Alice')));
 await click(buttons()[0].callback_data);
 assert.match(msg.text,/KNECHTUNG/);
 assert.match(msg.text,/Gruppe A · Alice/);
 const stale=buttons()[0].callback_data;
 await metricAction(3,id,sid,'empty_round','clear',key());
 await click(stale);
 assert.equal((await getMatch(id)).status,'live');
 await click('metric:'+id+':'+sid+':empty_round:add');
 await click(buttons()[0].callback_data);
 await click(buttons()[0].callback_data);
 assert.equal((await getMatch(id)).winning_side,'A');
 const {app}=await import('../src/index.js'),server=app.listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 try{
  const get=path=>fetch('http://127.0.0.1:'+server.address().port+path).then(r=>r.text());
  const html=await get('/spiele/'+id);
  for(const name of ['Knechtung','Hattrick','Die Hand Gottes','Durststiller'])assert.ok(html.includes(name),name);
  assert.ok((await get('/statistik?day='+date)).includes('Heute'));
 }finally{server.close()}
});

test('Admin content edits are revision checked, rules require bot confirmation',async()=>{
 const {registerContent,contentMenu}=await import('../src/content.js');
 const methods={};
 registerContent((name,_,schema,fn)=>methods[name]=v=>fn(v),1);
 const r=await methods.get_content();
 const draft=await methods.prepare_rules({revision:r.revision,version:r.version,blocks:[{type:'heading',spans:[{text:'<Titel>',marks:['bold']}]}]});
 assert.notEqual((await methods.get_content()).rules,'<Titel>');
 await contentMenu({id:1,chat:1,a:await actor(1),key:key(),p:['content','save',draft.revision],send:()=>{},back:()=>[]});
 const updated=await methods.get_content();
 assert.match(updated.rules_html,/strong>&lt;Titel&gt;/);
 await assert.rejects(()=>methods.set_awards(r),/Veraltet/);
 await methods.set_awards(updated);
 await assert.rejects(()=>methods.set_awards({...updated,definitions:[{condition:'execute'}]}));
});

test('Team hits at empty include teammates and follow corrections, independently of round',async()=>{
 const f=await fixture();await matchAction(1,f.game.id,'cancel',{reason:'Test'},key());
 const {id}=await saveGame(3,{date:await today(),profile:'standard',a:[f.alice.id,'Gast'],b:[f.bob.id]},key());
 const [a,b,c]=(await getMatch(id)).roster;
 const hit=(person,action='add')=>metricAction(3,id,person.id,'hits',action,key());
 await hit(b);await hit(c);await hit(a);
 await metricAction(3,id,a.id,'empty_round','add',key());
 const empty=async()=> (await metricValues(id)).find(v=>v.metric==='empty_round').total;
 assert.equal(await empty(),2);
 await hit(b);assert.equal(await empty(),2);
 await hit(b,'minus');assert.equal(await empty(),2);
 await hit(a,'minus');assert.equal(await empty(),1);
});

test('End overview allows versioned stat fixes without reopening a game or changing its winner',async()=>{
 const f=await fixture();await matchAction(1,f.game.id,'cancel',{reason:'Test'},key());
 const {id}=await saveGame(3,{date:await today(),profile:'standard',beerMl:500,a:[f.alice.id],b:[f.bob.id]},key());
 const [alice,bob]=(await getMatch(id)).roster;
 let msg;
 const ctl=createBotController({sendMessage:async(c,text,options)=>{msg={text,options};return{message_id:1}},answerCallbackQuery:async()=>{},deleteMessage:async()=>{}});
 const click=data=>ctl.onCallback({id:key(),from:{id:3},data,message:{chat:{id:3,type:'private'},message_id:1}});
 const buttons=()=>msg.options.reply_markup.inline_keyboard.flat();
 const tap=async prefix=>{const b=buttons().find(x=>x.callback_data.startsWith(prefix));assert.ok(b,prefix+' missing '+msg.text);await click(b.callback_data)};
 await click('winner:'+id);await tap('report_preview:');
 assert.match(msg.text,/Team A[\s\S]*Alice[\s\S]*Team B[\s\S]*Bob/);
 await tap('report:');
 const done=await getMatch(id);
 await tap('review:');await tap('review:'+id+':'+alice.id);
 const action='adjust:'+id+':'+alice.id+':';
 await tap(action+'hits:add');
 assert.match(msg.text,/Treffer: 1/);
 await assert.rejects(()=>metricAction(3,id,alice.id,'hits','add',key(),done.version),/geändert/);
 await assert.rejects(()=>metricAction(3,id,alice.id,'hits','add',key()),/nicht verändert/);
 await tap(action+'received:add');await tap(action+'distributed:add');await tap(action+'received:minus');
 await tap('match:');
 assert.match(msg.text,/Alice.*🎯1/);
 const stats=await turboStats(null,db,{beerMl:500});
 assert.equal(stats.rows.find(p=>p.name==='Alice').metrics.distributed,1);
 assert.equal(stats.rows.find(p=>p.name==='Alice').metrics.received,0);
 const updated=await getMatch(id);
 assert.equal(updated.status,'finished');assert.equal(updated.winning_side,done.winning_side);
 assert.equal(updated.current_round,done.current_round);
 await assert.rejects(()=>metricAction(3,id,bob.id,'round','add',key(),updated.version),/Ungültige/);
 await assert.rejects(()=>metricAction(3,f.game.id,alice.id,'hits','add',key(),1),/Berechtigung/);
});

test('Group /live persists a single card for parallel matches, even after restart',async()=>{
 const {liveCard}=await import('../src/live.js');
 const {publishGroups}=await import('../src/groups.js');
 const f=await fixture(),m=await getMatch(f.game.id);
 await db.query("INSERT INTO telegram_groups(chat_id,title,enabled_by,updates) VALUES(-88,'Team',1,true)");
 const sent=[],edits=[];
 const bot={
  sendMessage:async(chat,text,opts)=>{sent.push({chat,text,opts});return {message_id:sent.length};},
  editMessageText:async(text,opts)=>{edits.push({text,opts});}
 };
 const ctl=createBotController(bot);
 const run=(text,id=1)=>ctl.onMessage({from:{id},chat:{id:-88,type:'supergroup'},message_thread_id:77,text});
 await Promise.all([run('/live'),run('/live')]);
 assert.equal(sent.length,1);assert.match(sent[0].text,/Alice gegen Bob/);
 await publishGroups(bot,'Start');
 assert.equal(sent.length,1);
 await metricAction(3,m.id,m.roster.find(x=>x.side==='A').id,'hits','add',key());
 const other=await createTurbo(2,{sessionId:f.session.id,sideA:[{guestName:'Gast A'}],sideB:[{guestName:'Gast B'}]},key());
 await db.query("UPDATE match_ops SET status='live' WHERE id=$1",[other.id]);
 const restart={...bot};
 await liveCard(restart,'Bot',-88);
 assert.equal(edits.at(-1).opts.message_id,1);
 assert.match(edits.at(-1).text,/Treffer 1 : 0/);
 assert.match(edits.at(-1).text,/Gast A gegen Gast B/);
 const n=edits.length;
 await liveCard(restart,'Bot',-88);
 assert.equal(edits.length,n);
 await db.query("UPDATE match_ops SET status='cancelled'");
 await assert.rejects(liveCard({...bot,editMessageText:async()=>{throw Error('timeout')}},'Bot',-88));
 assert.equal(sent.length,1);
 await liveCard({...bot,editMessageText:async()=>({missing:true})},'Bot',-88);
 assert.equal(sent.length,2);assert.equal(sent[1].opts.message_thread_id,77);
 assert.match(sent[1].text,/kein Spiel/);
 await run('/live aus');
 assert.match(edits.at(-1).text,/beendet/);
 assert.equal(edits.at(-1).opts.message_id,2);
 await liveCard(restart,'Bot',-88);assert.equal(edits.length,n+1);
});
test('Compose-only live card never authorizes a removed group',async()=>{
 const {groupState}=await import('../src/groups.js');
 const prev=process.env.TELEGRAM_GROUP_ID;
 try{
  process.env.TELEGRAM_GROUP_ID='-66';
  const ctl=createBotController({sendMessage:async()=>({message_id:9})});
  await ctl.onMessage({from:{id:3},chat:{id:-66,type:'group'},text:'/live'});
  assert.equal((await groupState(-66)).live_active,true);
  delete process.env.TELEGRAM_GROUP_ID;
  assert.equal(await groupState(-66),null);
 }finally{if(prev)process.env.TELEGRAM_GROUP_ID=prev;else delete process.env.TELEGRAM_GROUP_ID;}
});
test('Live listener coalesces scoring events into one group edit',async()=>{
 const {listenLive}=await import('../src/live.js');
 const f=await fixture(),m=await getMatch(f.game.id);
 await db.query("INSERT INTO telegram_groups(chat_id,title,enabled_by) VALUES(-88,'Team',1)");
 const sent=[],edits=[];
 const bot={
  sendMessage:async(chat,text)=>{sent.push(text);return {message_id:42};},
  editMessageText:async(text,opts)=>{edits.push({text,opts});}
 };
 await createBotController(bot).onMessage({from:{id:3},chat:{id:-88,type:'group'},text:'/live'});
 const close=listenLive(bot,'Bot');
 try{
  const subject=m.roster.find(x=>x.side==='A').id;
  await metricAction(3,m.id,subject,'hits','add',key());
  await metricAction(3,m.id,subject,'hits','add',key());
  for(let n=0;n<60&&!edits.length;n++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(sent.length,1);assert.equal(edits.length,1);
  assert.equal(edits[0].opts.message_id,42);assert.match(edits[0].text,/Treffer 2 : 0/);
 }finally{close();}
});
