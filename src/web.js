import {playerPanel,avatar,leaderboard,activeSeason} from './season-view.js';
import {dashboard} from './dashboard.js';
import {profile,gameData,renderInsights} from './insights.js';
import {demoPreview} from './demo-preview.js';
import { assetVersion } from './assets.js';
import { entityUrl, resolvePath } from './catalog.js';
import { displayDate, dateIso } from './dates.js';
import { statisticsCharts, bars } from './charts.js';
import { db } from './db.js';
import { standings } from './tournament.js';
import { METRICS, LABELS, BUSY } from './rules.js';
import { turboStats, statisticsCsv, periodFilter, matchPeriod } from './statistics.js';
import { tournamentPdf, rulesPdf, statisticsPdf } from './pdf.js';
import { textOn } from './colors.js';
import { csrf } from './site-auth.js';
export const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const color=(v,fallback)=>/^#[a-f0-9]{6}$/i.test(v)?v:fallback;
const format=v=>v==null?'–':Number(Number(v).toFixed(2));
const date=displayDate;
const validId=v=>/^\d{1,9}$/.test(String(v))&&Number(v)>0;
const href=r=>r.person_id?entityUrl('person',r.person_path||r.person_id):r.team_id?entityUrl('team',r.team_path||r.team_id):null;
function url(v){try{const x=new URL(v);return ['https:','http:'].includes(x.protocol)?esc(x.href):null;}catch{return null;}}
function image(v){return typeof v==='string'&&(/^data:image\/(jpeg|png);base64,[\w+/=]+$/.test(v)||url(v))?esc(v):'';}
function fav(kind,id,name){return `<button class="favorite secondary" type="button" data-favorite="${kind}:${id}" data-name="${esc(name)}" aria-label="${esc(name)} als Favorit merken" aria-pressed="false">☆</button>`;}
import {awards,dayAwards,catalog,standard} from './awards.js';
import {today} from './matchday.js';
function badges(list=[],defs=standard){
 return [...new Set(list)].map(k=>{
  const {icon,name,description,threshold}=defs.find(d=>d.id===k);
  const count=list.filter(x=>x===k).length;
  return `<button type="button" class="medal" data-help="${esc((threshold>1?threshold+' · ':'')+description)}" aria-label="${esc(name)}">${esc(icon)}${count>1?'<small>×'+count+'</small>':''}</button>`;
 }).join('');
}
function daily(stats,defs){
 const rows=dayAwards(stats.entries,defs);
 for(const r of stats.rows)r.badgeHtml=badges(rows.filter(x=>x.id===r.id).flatMap(x=>x.badges),defs);
}
function names(m,side){return m.roster.filter(r=>r.side===side).map(r=>m.is_demo?esc(r.name):href(r)?`<a href="${href(r)}">${esc(r.name)}</a>`:`<span>${esc(r.name)} <small>Gast</small></span>`).join(' + ');}
function matchCard(m,detail=false){
 const result=detail&&m.status==='finished'?awards(m,m.throws,m.defs):null;
 const provisional=!['finished','cancelled','planned','assigned'].includes(m.status);
 return `<article class="card match" data-match="${m.id}" data-participants="${m.roster.map(r=>r.person_id?'person:'+r.person_id:r.team_id?'team:'+r.team_id:'').filter(Boolean).join(' ')}"><div class="row"><span class="status ${m.status}">${esc(LABELS[m.status]||m.status)}</span>${m.field_name||!m.session_name?`<span class="muted">${esc(m.field_name||'Feld noch offen')}</span>`:''}</div><h3>${names(m,'A')} <small>gegen</small> ${names(m,'B')}</h3><p class="muted">${esc([m.event_info?.event,m.event_info?.phase,m.event_info?.location,m.event_info?.teamName].filter(Boolean).join(' · ')||m.round_label||m.group_name||m.session_name||'Begegnung')} · ${date(m.played_on)}${m.beer_ml===330?' · 0,33 l':m.beer_ml===500?' · 0,5 l':''}</p>${m.status==='finished'?`<p class="result">Gewonnen: ${names(m,m.winning_side)}</p>`:m.status==='pending'?'<p>Ergebnis wartet auf Freigabe. Das Feld bleibt belegt.</p>':''}${provisional?`<p class="live-label">Runde ${m.current_round} · Werte vorläufig</p>`:''}${result?.shutout?`<strong class="shutout">${esc(result.event.icon+' '+result.event.name)} · Gruppe ${m.winning_side==='A'?'B':'A'} ohne eigenen Treffer</strong>`:''}${detail||provisional?metricsHtml(m,result):''}${!detail&&!m.is_demo?`<a class="text-link" href="/spiele/${m.id}">Spiel ansehen →</a>`:''}</article>`;
}
function metricsHtml(m,result){
 const keys=m.metrics||[];if(!keys.length)return '';
 return `<div class="match-metrics">${m.roster.map(r=>`<details><summary>${esc(r.name)}${badges(result?.badges.get(r.id),m.defs)}${r.guest_name?' · Gast':''}</summary><dl>${keys.map(k=>`<div><dt>${esc(METRICS[k]?.label||k)}</dt><dd>${format(m.values?.[r.id]?.[k])}</dd></div>`).join('')}</dl></details>`).join('')}</div>`;
}
export async function publicMatches(mode,{period,sessionId,personId,teamId,id,offset=0,limit=200,status,field,search,activeOnly=false}={}){
 const args=[],where=["m.status<>'cancelled'",mode==='turbo'?'m.session_id IS NOT NULL':'m.game_id IS NOT NULL'];
 const add=(v,sql)=>{args.push(v);where.push(sql.replace('?',`$${args.length}`));};
 if(period)matchPeriod(period,sessionId,add);
 if(activeOnly)where.push("m.status IN ('assigned','live','paused','pending','correction')");
 if(id)add(id,'m.id=?');if(personId)add(personId,'EXISTS(SELECT 1 FROM match_roster r WHERE r.match_id=m.id AND r.person_id=?)');if(teamId)add(teamId,'EXISTS(SELECT 1 FROM match_roster r WHERE r.match_id=m.id AND r.team_id=?)');
 if(status&&Object.hasOwn(LABELS,status))add(status,'m.status=?');if(validId(field))add(Number(field),'m.field_id=?');
 if(search)add('%'+String(search).slice(0,100).replace(/[\\%_]/g,'\\$&')+'%',"EXISTS(SELECT 1 FROM match_roster r LEFT JOIN people p ON p.id=r.person_id LEFT JOIN teams t ON t.id=r.team_id WHERE r.match_id=m.id AND coalesce(p.name,t.name,r.guest_name) ILIKE ?)");
 args.push(limit,offset);
 const matches=(await db.query(`SELECT m.id,m.beer_ml,m.recorded_later,(SELECT profile FROM turbo_days WHERE session_id=m.session_id) AS profile,m.event_info - 'reference' AS event_info,m.status,m.field_id,m.current_round,m.played_on,m.started_at,m.ended_at,CASE WHEN m.status='finished' THEN m.winning_side END winning_side,f.name field_name,g.round_label,g.round_no,g.group_name,g.phase,s.name session_name,coalesce(s.metrics,e.metrics) metrics FROM match_ops m LEFT JOIN fields f ON f.id=m.field_id LEFT JOIN games g ON g.id=m.game_id LEFT JOIN turbo_sessions s ON s.id=m.session_id CROSS JOIN event_control e WHERE e.id=1 AND ${where.join(' AND ')} ORDER BY CASE WHEN m.status=ANY(ARRAY['live','paused','pending','correction','assigned']) THEN 0 WHEN m.status='planned' THEN 1 ELSE 2 END,m.id DESC LIMIT $${args.length-1} OFFSET $${args.length}`,args)).rows;
 if(!matches.length)return [];
 const ids=matches.map(m=>m.id),roster=(await db.query(`SELECT r.*,coalesce(p.name,t.name,r.guest_name) name,p.public_path person_path,t.public_path team_path FROM match_roster r LEFT JOIN people p ON p.id=r.person_id LEFT JOIN teams t ON t.id=r.team_id WHERE r.match_id=ANY($1::int[]) ORDER BY r.id`,[ids])).rows;
 const values=(await db.query("SELECT match_id,subject_id,metric,sum(amount)::float value FROM metric_events WHERE match_id=ANY($1::int[]) AND undone_by IS NULL AND metric NOT IN ('round','misses') GROUP BY match_id,subject_id,metric",[ids])).rows;
 const byMatch=new Map(),byValue=new Map();for(const r of roster){if(!byMatch.has(r.match_id))byMatch.set(r.match_id,[]);byMatch.get(r.match_id).push(r);}for(const v of values){if(!byValue.has(v.match_id))byValue.set(v.match_id,{});const target=byValue.get(v.match_id);target[v.subject_id]||={};target[v.subject_id][v.metric]=v.value;}
 return matches.map(m=>({...m,roster:byMatch.get(m.id)||[],values:['planned','assigned','cancelled'].includes(m.status)?{}:byValue.get(m.id)||{}}));
}
async function websiteStandings(options){const groups=await standings(options),paths=new Map((await db.query('SELECT id,public_path FROM teams')).rows.map(t=>[t.id,t.public_path]));return groups.map(g=>({...g,teams:g.teams.map(t=>({...t,public_path:paths.get(t.id)}))}));}
async function context(){const s=(await db.query('SELECT * FROM settings WHERE id=1')).rows[0];const sponsors=(await db.query('SELECT * FROM sponsors ORDER BY sort_order,id')).rows;return {s,sponsors};}
function demoSection(req,s,active){
 if(!s.demo_enabled||!['/','/spielplan','/statistik','/personen','/teams'].includes(req.path))return '';
 const ranked=req.site.mode!=='turbo'||req.site.turbo_ranking;
 const {matches,rows}=demoPreview(req.site.mode,req.site.timezone);
 if(!ranked)rows.sort((a,b)=>a.name.localeCompare(b.name,'de'));
 let content='';
 if(active==='live'||active==='schedule'){
  const sample=active==='live'?matches.filter(m=>['live','assigned','finished'].includes(m.status)).slice(-4):matches;
  content=`<div class="grid">${sample.map(m=>matchCard(m,true)).join('')}</div>`;
 }else if(active==='stats'){
  content=`<div class="card scroll"><table class="rank"><thead><tr>${ranked?'<th>Platz</th>':''}<th>Name</th><th>Spiele</th><th>Siege</th><th>Siegquote</th></tr></thead><tbody>${rows.map(r=>`<tr>${ranked?'<td>'+(r.place??'–')+'</td>':''}<td>${esc(r.name)}</td><td>${r.played}</td><td>${r.wins}</td><td>${(r.win_rate*100).toFixed(1)} %</td></tr>`).join('')}</tbody></table></div><div class="card">${statisticsCharts({rows})}</div>`;
 }else if(active==='teams'){
  content=`<div class="grid directory">${rows.map(r=>`<article class="card"><h3>${esc(r.name)}</h3><p>${r.played} Spiele · ${r.wins} Siege</p></article>`).join('')}</div>`;
 }
 return content?`<section class="demo-preview" aria-label="Testdaten"><div class="section-head"><div><h2>Testdaten</h2><p class="muted">Nur Beispiele. Kein Einfluss auf echte Spiele, Ranglisten und Downloads.</p></div><span class="status paused">Vorschau</span></div>${content}</section>`:'';
}
function shell(req,res,{s,sponsors},body,active='live'){
 const turbo=req.site.mode==='turbo',mode=turbo?'Turbo':'Teamturnier',links=[['live','/','Live'],['schedule','/spielplan','Spielplan'],['stats','/statistik','Statistik'],['teams',turbo?'/personen':'/teams',turbo?'Personen':'Teams'],['rules','/regelwerk','Regelwerk']];
 const sponsorsHtml=sponsors.map(x=>{const content=image(x.logo)?`<img src="${image(x.logo)}" alt="${esc(x.name)}" loading="lazy">`:esc(x.name);return url(x.url)?`<a href="${url(x.url)}" rel="noopener noreferrer" target="_blank">${content}</a>`:`<span>${content}</span>`;}).join('');
 return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(s.title)} · ${mode}</title><link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/assets/site.css?v=${assetVersion}"><script src="/assets/theme.js?v=${assetVersion}"></script><script src="/assets/site.js?v=${assetVersion}" defer></script></head><body class="${req.path==='/'&&req.query.display==='1'?'stadium':''}" data-mode="${req.site.mode}" style="--brand:${/^#[a-f0-9]{6}$/i.test(s.primary_color)?s.primary_color:'#15803d'};--brand-ink:${textOn(color(s.primary_color,'#15803d'))};--accent:${color(s.accent_color,'#ffffff')};--accent-ink:${textOn(color(s.accent_color,'#ffffff'))};--secondary:${color(s.secondary_color,'#111111')};--secondary-ink:${textOn(color(s.secondary_color,'#111111'))}">${s.ticker_enabled&&s.ticker?`<aside class="ticker">${esc(s.ticker)}</aside>`:''}<header><div class="wrap"><div class="brand"><a class="logo" href="/" aria-label="Startseite">${image(s.logo)?`<img src="${image(s.logo)}" alt="Veranstaltungslogo" width="64" height="64">`:'FTB'}</a><div class="brand-text">${turbo?'':`<span class="eyebrow">${mode}</span>`}<h1>${esc(s.title)}</h1>${s.description?`<p>${esc(s.description)}</p>`:''}</div><div class="header-actions"><button id="theme-toggle" class="secondary theme-toggle" type="button" aria-label="Darstellung: Automatisch" title="Darstellung: Automatisch">◐</button>${req.site.site_methods.length&&!req.siteSession?'<a class="button secondary" href="/login">Anmelden</a>':req.site.site_methods.length?`<form method="post" action="/logout"><input type="hidden" name="csrf" value="${csrf(req,res)}"><button type="submit" class="secondary">Abmelden</button></form>`:''}</div></div><nav class="nav" aria-label="Hauptnavigation">${links.map(([key,path,label])=>`<a href="${path}" ${key===active?'aria-current="page"':''}>${label}</a>`).join('')}</nav></div></header><main class="wrap">${demoSection(req,s,active)}${body}</main>${sponsors.length?`<footer class="wrap"><p class="muted">Wir danken unseren Sponsoren</p><div class="sponsors">${sponsorsHtml}</div></footer>`:''}</body></html>`;
}
function cards(matches,empty='Noch keine Spiele.'){return matches.length?matches.map(m=>matchCard(m)).join(''):`<p class="empty">${empty}</p>`;}
async function liveSections(mode){
 const matches=await publicMatches(mode,{activeOnly:true,limit:100}),fields=(await db.query('SELECT id,name,closed FROM fields ORDER BY id')).rows;
 const active=matches.filter(m=>BUSY.includes(m.status));
 const fieldsHtml=active.filter(m=>!m.field_id).map(m=>matchCard(m)).join('')+fields.map(f=>{const m=active.find(m=>m.field_id===f.id);return `<section class="field"><div class="section-head"><h3>${esc(f.name)}</h3><span class="status ${f.closed?'paused':m?'':'free'}">${f.closed?'Geschlossen':m?'Belegt':'Frei'}</span></div>${m?matchCard(m):`<div class="card empty">${f.closed?'Aktuell nicht verfügbar':'Wartet auf die nächste bestätigte Begegnung.'}</div>`}</section>`;}).join('')||'<p class="empty">Die Turnierleitung richtet die Spielfelder noch ein.</p>';
 const recent=await publicMatches(mode,{status:'finished',limit:6});
 return {fieldsHtml,nextHtml:cards(matches.filter(m=>m.status==='assigned'),'Noch keine weiteren Spiele bestätigt.'),recentHtml:cards(recent,'Noch keine Ergebnisse freigegeben.'),favoritesHtml:cards(active),updated:new Date().toISOString()};
}
function groupTable(g){return `<section class="card"><h3>Gruppe ${esc(g.group)}</h3><div class="scroll"><table><thead><tr><th>Platz</th><th>Team</th><th>Spiele</th><th>Siege</th><th>Niederlagen</th></tr></thead><tbody>${g.teams.map(t=>`<tr><td>${t.disqualified?'DQ':t.place+'.'}</td><td><a href="${entityUrl('team',t.public_path||t.id)}">${esc(t.name)}</a></td><td>${t.played}</td><td>${t.wins}</td><td>${t.losses}</td></tr>`).join('')}</tbody></table></div></section>`;}
function pager(path,q,page,more){const params=new URLSearchParams(q);params.delete('page');const link=p=>{params.set('page',p);return path+'?'+esc(params.toString());};return `<nav class="pagination" aria-label="Weitere Einträge">${page?`<a class="button secondary" href="${link(page-1)}">← Vorherige</a>`:''}${more?`<a class="button secondary" href="${link(page+1)}">Weitere →</a>`:''}</nav>`;}
const pageNo=q=>/^\d{1,6}$/.test(String(q.page||''))?Math.min(Number(q.page),10000):0;
export function installWebsite(app){
 app.get('/api/live',async(req,res)=>res.json(await liveSections(req.site.mode)));
 app.get('/',async(req,res)=>{const ctx=await context(),live=await liveSections(req.site.mode);let winner='';if(req.site.mode==='classic'&&ctx.s.tournament_finished&&ctx.s.winner_team_id){const w=(await db.query('SELECT name FROM teams WHERE id=$1',[ctx.s.winner_team_id])).rows[0];winner=`<div class="winner"><span>Turniersieger</span><h2>${esc(w?.name)}</h2><a class="button" href="/turnier.pdf">Turnier-PDF</a></div>`;}
 res.send(shell(req,res,ctx,`${winner}<div class="section-head"><div><span class="eyebrow">Jetzt auf den Feldern</span> <a class="muted" href="${req.query.display==='1'?'/':'/?display=1'}">${req.query.display==='1'?'Zurück':'Stadionansicht'}</a><h2>Spielbetrieb</h2></div><span class="muted" id="live-state" role="status">Live · wird automatisch aktualisiert</span></div><section id="my-games" hidden><h2>Meine Spiele</h2><p class="muted">Laufende und bestätigte Spiele deiner Favoriten.</p><div class="grid" id="favorite-matches">${live.favoritesHtml}</div></section><section class="card" id="favorite-hint"><h3>Deine Spiele schneller finden</h3><p>Merke dir Teams oder Personen mit dem Stern. Deine Auswahl bleibt auf diesem Gerät.</p><a href="${req.site.mode==='turbo'?'/personen':'/teams'}">Favoriten auswählen →</a></section><div class="fields" id="live-fields">${live.fieldsHtml}</div><section><h2>Als Nächstes bestätigt</h2><div class="grid" id="live-next">${live.nextHtml}</div></section><section><h2>Zuletzt freigegeben</h2><div class="grid" id="live-results">${live.recentHtml}</div></section>`));});
 app.get('/spielplan',async(req,res)=>{const ctx=await context(),fields=(await db.query('SELECT id,name FROM fields ORDER BY name')).rows,page=pageNo(req.query),matches=await publicMatches(req.site.mode,{offset:page*50,limit:51,status:req.query.status,field:req.query.field,search:req.query.q});
 const form=`<form class="filters" method="get"><label>Suchen<input name="q" value="${esc(String(req.query.q||'').slice(0,100))}" placeholder="Team oder Person"></label><label>Spielfeld<select name="field"><option value="">Alle Felder</option>${fields.map(f=>`<option value="${f.id}" ${String(req.query.field)===String(f.id)?'selected':''}>${esc(f.name)}</option>`).join('')}</select></label><label>Status<select name="status"><option value="">Alle Spiele</option>${Object.entries(LABELS).filter(([v])=>v!=='cancelled').map(([v,l])=>`<option value="${v}" ${req.query.status===v?'selected':''}>${esc(l)}</option>`).join('')}</select></label><button>Filtern</button></form>`;
 const tables=req.site.mode==='classic'?[...await websiteStandings(),...await websiteStandings({demo:true})]:[];
 const rounds=new Map();for(const m of matches.slice(0,50)){const k=m.phase==='knockout'?(m.round_label||'K.-o.-Phase'):m.session_name||m.group_name&&'Gruppe '+m.group_name||'Gruppenphase';if(!rounds.has(k))rounds.set(k,[]);rounds.get(k).push(m);}
 res.send(shell(req,res,ctx,`<h2>Spielplan</h2>${form}${matches.length?[...rounds].map(([label,ms])=>`<section><h3>${esc(label)}</h3><div class="grid">${cards(ms)}</div></section>`).join(''):'<p class="empty">Keine passenden Spiele.</p>'}${pager('/spielplan',req.query,page,matches.length>50)}${tables.length?`<h2>Gruppentabellen</h2><div class="numbers"><div><strong>${real.length}</strong><span>Gruppen</span></div><div><strong>${real.flatMap(g=>g.teams).length}</strong><span>Teams</span></div><div><strong>${real.flatMap(g=>g.teams).reduce((n,t)=>n+t.wins,0)}</strong><span>Gewertete Gruppenspiele</span></div></div><div class="grid">${tables.map(groupTable).join('')}</div>`:''}`,'schedule'));});
 for(const type of ['teams','personen'])app.get('/'+type,async(req,res)=>{const turbo=type==='personen';const ctx=await context(),rows=(await db.query(turbo?"SELECT p.id,p.name,p.public_path,x.portrait IS NOT NULL has_photo FROM people p LEFT JOIN player_profiles x ON x.person_id=p.id ORDER BY p.name,p.id":'SELECT id,name,public_path,logo,group_name,disqualified,is_demo FROM teams ORDER BY name,id')).rows;
 res.send(shell(req,res,ctx,`<h2>${turbo?'Personen':'Teams'}</h2><label class="search-label">Schnell finden<input id="directory-search" type="search" placeholder="Name eingeben"></label><div class="grid directory">${rows.map(r=>`<article class="card${turbo&&!req.publicOnly&&req.site.mode==='turbo'?' player-entry':''}" data-search="${esc(r.name.toLowerCase())}">${turbo&&!req.publicOnly&&req.site.mode==='turbo'?avatar(r):''}<div class="row"><h3><a href="${entityUrl(turbo?'person':'team',r.public_path||r.id)}">${esc(r.name)}</a></h3>${fav(turbo?'person':'team',r.id,r.name)}</div>${r.logo&&image(r.logo)?`<img class="team-logo" src="${image(r.logo)}" alt="">`:''}${r.group_name?`<p class="muted">Gruppe ${esc(r.group_name)}</p>`:''}${r.disqualified?'<p>Disqualifiziert</p>':''}${r.is_demo?'<p class="muted">Testdaten</p>':''}<a href="${entityUrl(turbo?'person':'team',r.public_path||r.id)}">Statistiken und Spielhistorie →</a></article>`).join('')||'<p class="empty">Noch keine Einträge.</p>'}</div>`,'teams'));});
 for(const type of ['teams','personen'])app.get(type==='personen'?['/personen/:slug','/personen/:team/:slug']:'/teams/:slug',async(req,res)=>{
 const person=type==='personen',path=[req.params.team,req.params.slug].filter(Boolean).join('/'),row=await resolvePath(db,person?'person':'team',path);if(!row)return res.sendStatus(404);const id=row.id,canonical=entityUrl(person?'person':'team',row.public_path||id);if(path!==(row.public_path||String(id)))return res.redirect(301,canonical+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):''));


 if(req.query.portrait){
  if(!person||req.publicOnly||req.site.mode!=='turbo')return res.sendStatus(404);
  const photo=(await db.query('SELECT portrait FROM player_profiles WHERE person_id=$1',[id])).rows[0]?.portrait;
  if(!photo)return res.sendStatus(404);
  return res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}).type('image/jpeg').send(photo);
 }
 const season=req.query.saison==null?undefined:Number(req.query.saison);
 if(season!=null&&(!Number.isInteger(season)||season<2000||season>2199))return res.sendStatus(400);
 const panel=person&&!req.publicOnly&&req.site.mode==='turbo'?await playerPanel(row,season):'';
 const filter=req.publicOnly?{year:'all'}:{...req.query,year:req.query.year||season||'all'};
 const data=person?await turboStats(null,db,filter,!req.publicOnly):null;
 if(data&&!req.publicOnly)daily(data,await catalog());
 const ctx=await context(),page=pageNo(req.query),matches=req.publicOnly?[]:await publicMatches(person?'turbo':'classic',{period:data?.period,sessionId:data?.session.id,[person?'personId':'teamId']:id,offset:page*50,limit:51});
 let stats;if(person){stats=data.rows.find(r=>r.id===id);}else{const counts=(await db.query("SELECT count(*)::int played,count(*) FILTER(WHERE winning_side=r.side)::int wins FROM match_ops m JOIN match_roster r ON r.match_id=m.id WHERE r.team_id=$1 AND m.status='finished'",[id])).rows[0];const totals=(await db.query(`SELECT metric,CASE WHEN metric='empty_round' THEN avg(value) ELSE sum(value) END::float value FROM (SELECT e.metric,r.match_id,sum(e.amount)::float value FROM metric_events e JOIN match_roster r ON r.id=e.subject_id JOIN match_ops m ON m.id=r.match_id WHERE r.team_id=$1 AND m.status='finished' AND e.undone_by IS NULL AND e.metric NOT IN ('round','misses') GROUP BY e.metric,r.match_id) v GROUP BY metric`,[id])).rows;
 stats={...counts,losses:counts.played-counts.wins,win_rate:counts.played?counts.wins/counts.played:null,metrics:Object.fromEntries(totals.map(v=>[v.metric,v.value]))};}
 const members=person?[]:(await db.query("SELECT p.id,p.public_path,p.name FROM people p WHERE p.team_id=$1 ORDER BY name",[id])).rows;
 const metrics=stats?`<dl>${Object.keys(METRICS).map(k=>`<div><dt>${esc(METRICS[k].label)}</dt><dd>${format(stats.metrics[k])}${person&&!req.publicOnly&&stats.measured[k]?'<small> '+stats.measured[k]+' von '+stats.played+' Spielen'+(k==='received'?' · '+format(stats.metrics[k]/stats.measured[k])+' pro erfasstem Spiel':'')+'</small>':''}</dd></div>`).join('')}</dl>`:'';
 res.send(shell(req,res,ctx,`<div class="section-head"><h2>${esc(row.name)}${stats?.badgeHtml||''}</h2>${fav(person?'person':'team',id,row.name)}</div>${panel}<p class="muted">Nur freigegebene Spiele in der Gesamtstatistik. ${person?'Zeitraum: '+esc(data.session.name)+(stats?.historical?' · inkl. Altbilanz':''):''}</p><div class="numbers"><div><strong>${stats?.played||0}</strong><span>Spiele</span></div><div><strong>${stats?.wins||0}</strong><span>Siege</span></div><div><strong>${stats?.losses||0}</strong><span>Niederlagen</span></div><div><strong>${stats?.win_rate==null?'–':(100*stats.win_rate).toFixed(1)+'%'}</strong><span>Siegquote</span></div></div>${person&&!req.publicOnly?'<p><a href="/statistik?'+esc(new URLSearchParams({s:data.session.id||'gesamt',year:data.period.year,day:data.period.day,from:data.period.from,to:data.period.to,view:'ranking'}).toString())+'">'+(data.ranking?'Zur Rangliste</a> · Platz '+(stats?.place??'ungewertet'):'Zur Statistik</a>')+'</p>'+renderInsights(profile(gameData(data),id),esc):''}${metrics?`<section class="card"><h3>${person?'Persönliche Metriken':'Team-Metriken'}</h3>${metrics}</section>`:''}${members.length?`<section class="card"><h3>Spielerinnen und Spieler</h3>${members.map(p=>`<a class="member-link" href="${entityUrl('person',p.public_path||p.id)}">${esc(p.name)}</a>`).join('')}</section>`:''}${req.publicOnly?'':`<h2>Spielhistorie</h2><p class="muted">Mitspieler, Gegner und Ergebnisse. Laufende Spiele sind als vorläufig gekennzeichnet.</p><div class="grid">${cards(matches.slice(0,50))}</div>${pager(canonical,req.query,page,matches.length>50)}`}`,'teams'));
 });
 app.get('/spiele/:id',async(req,res)=>{if(!validId(req.params.id))return res.sendStatus(404);const m=(await publicMatches(req.site.mode,{id:Number(req.params.id)}))[0];if(!m)return res.sendStatus(404);m.defs=await catalog();if(m.status==='finished'&&m.metrics?.includes('hits'))m.throws=(await db.query("SELECT subject_id,metric,amount,round_no FROM metric_events WHERE match_id=$1 AND undone_by IS NULL ORDER BY id",[m.id])).rows;
 res.send(shell(req,res,await context(),`<a class="text-link" href="/spielplan">← Zum Spielplan</a><h2>Spiel #${m.id}</h2>${matchCard(m,true)}`,'schedule'));});
 app.get('/regelwerk',async(req,res)=>{const ctx=await context();res.send(shell(req,res,ctx,`<h2>Regelwerk</h2><section class="card rules">${ctx.s.rules_html?ctx.s.rules_html.replace(/href="([^"]*)"/gi,(_,v)=>`href="${url(v)||'#'}" rel="noopener noreferrer" target="_blank"`):esc(ctx.s.rules||'Das Regelwerk wird noch veröffentlicht.').replaceAll('\n','<br>')}</section><details class="download-menu"><summary aria-label="Regelwerk herunterladen" title="Regelwerk herunterladen">⋮</summary><div><a href="/regelwerk.pdf">Regelwerk als PDF herunterladen</a></div></details>`,'rules'));});
 app.get('/regelwerk.pdf',async(req,res)=>res.type('pdf').attachment('regelwerk.pdf').send(await rulesPdf()));
 app.get('/turnier.pdf',async(req,res)=>{if(req.site.mode==='turbo')return res.status(404).send('Turbo hat kein Finalspiel. Statistiken findest du unter /statistik.');const s=(await context()).s;if(!s.tournament_finished||!s.winner_team_id)return res.status(404).send('Der Turnierbericht steht nach Feststellung des Siegers bereit.');res.type('pdf').attachment('turnier.pdf').send(await tournamentPdf());});
 for(const ext of ['csv','pdf'])app.get('/statistik/:id.'+ext,async(req,res)=>{
 const id=req.params.id;if(id!=='gesamt'&&!validId(id))return res.sendStatus(404);const stats=await turboStats(id==='gesamt'?null:Number(id),db,{...req.query,s:id});res.attachment('turbo-statistik.'+ext);res.type(ext==='csv'?'text/csv; charset=utf-8':'pdf').send(ext==='csv'?statisticsCsv(stats):await statisticsPdf(stats));
 });
 app.get('/statistik',async(req,res)=>{
 const ctx=await context();if(req.site.mode!=='turbo'){const real=await websiteStandings(),demo=await websiteStandings({demo:true}),chart=bars('Siege im Teamvergleich',real.flatMap(g=>g.teams).filter(t=>t.played).sort((a,b)=>b.wins-a.wins).map(t=>({label:t.name,value:t.wins})),{description:'Freigegebene Gruppenspiele. Unterschiedliche Spielzahlen stehen in der Tabelle.'});return res.send(shell(req,res,ctx,`<h2>Gruppentabellen</h2><div class="numbers"><div><strong>${real.length}</strong><span>Gruppen</span></div><div><strong>${real.flatMap(g=>g.teams).length}</strong><span>Teams</span></div><div><strong>${real.flatMap(g=>g.teams).reduce((n,t)=>n+t.wins,0)}</strong><span>Gewertete Gruppenspiele</span></div></div><div class="grid">${[...real,...demo].map(groupTable).join('')||'<p>Noch keine Gruppen.</p>'}</div>${chart?`<details class="card chart-panel"><summary>Diagramme anzeigen</summary>${chart}</details>`:''}`,'stats'));}
 if(!req.publicOnly&&req.query.saison!=null){
  const y=Number(req.query.saison);
  if(!Number.isInteger(y)||y<2000||y>2199)return res.sendStatus(400);
  return res.send(shell(req,res,ctx,await leaderboard(y,req.site.turbo_ranking),'stats'));
 }
 const sessions=(await db.query('SELECT id,name FROM turbo_sessions ORDER BY id DESC')).rows,selected=req.publicOnly?'gesamt':String(req.query.s||'gesamt');if(selected!=='gesamt'&&(!validId(selected)||!sessions.some(s=>String(s.id)===selected)))return res.sendStatus(404);
 const stats=await turboStats(selected==='gesamt'?null:Number(selected),db,req.publicOnly?{}:req.query,!req.publicOnly),period=stats.period;
 if(req.publicOnly){
  const ranked=stats.ranking;
  const body=stats.rows.map(r=>`<tr>${ranked?'<td>'+(r.place??'–')+'</td>':''}<td>${esc(r.name)}</td><td>${(r.win_rate*100).toFixed(1)} %</td><td>${r.played}</td></tr>`).join('');
  return res.send(shell(req,res,ctx,`<h2>${esc(stats.session.name)}</h2><section class="card"><table class="rank"><thead><tr>${ranked?'<th>Platz</th>':''}<th>Name</th><th>Siegquote</th><th>Spiele</th></tr></thead><tbody>${body}</tbody></table></section>`,'stats'));
 }
 const days=(await db.query("SELECT DISTINCT played_on FROM match_ops WHERE session_id IS NOT NULL AND status='finished' ORDER BY played_on DESC")).rows.map(r=>dateIso(r.played_on));
 const years=[...new Set([...(period.year==='all'?[]:[period.year]),...(await db.query('SELECT DISTINCT year FROM annual_balances')).rows.map(x=>String(x.year)),periodFilter({},req.site.timezone).year,...days.map(d=>d.slice(0,4))])].sort().reverse();
 const params=new URLSearchParams({s:selected,year:period.year,day:period.day,from:period.from,to:period.to});if(period.beerMl)params.set('beerMl',String(period.beerMl));
 const currentDay=await today(),last=days.find(d=>d<currentDay);
 daily(stats,await catalog());
 const controls=`<details class="period-picker"><summary>Spieltag oder Zeitraum wählen</summary><nav class="date-shortcuts" aria-label="Spieltag wählen"><a href="/statistik?day=${currentDay}">Heute</a>${last?`<a href="/statistik?day=${last}">Letzter Spieltag · ${displayDate(last)}</a>`:''}<a href="/statistik?year=all">Alle Spiele</a><a href="/statistik?saison=${await activeSeason()}">Saisonwertung</a></nav><form class="filters" method="get"><label>Wertung<select name="s"><option value="gesamt">Alle Spiele</option>${sessions.map(s=>`<option value="${s.id}" ${selected===String(s.id)?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label><label>Jahr<select name="year">${years.map(y=>`<option value="${y}" ${period.year===y?'selected':''}>${y}</option>`).join('')}<option value="all" ${period.year==='all'?'selected':''}>Alle Jahre</option></select></label><label>Spieltag<select name="day"><option value="">Alle Spieltage</option>${days.map(d=>`<option value="${d}" ${period.day===d?'selected':''}>${displayDate(d)}</option>`).join('')}</select></label><label>Biergröße<select name="beerMl"><option value="">Alle Größen</option><option value="330" ${period.beerMl===330?'selected':''}>0,33 l</option><option value="500" ${period.beerMl===500?'selected':''}>0,5 l</option></select></label><label>Von<input type="date" name="from" value="${period.from}"></label><label>Bis<input type="date" name="to" value="${period.to}"></label><input type="hidden" name="view" value="${esc(req.query.view||'overview')}"><button>Anzeigen</button><a href="/statistik">Zurücksetzen</a></form></details>`;
 res.send(shell(req,res,ctx,`<div class="section-head"><div><span class="eyebrow">Freigegebene Ergebnisse</span><h2>Statistik</h2></div><details class="download-menu"><summary aria-label="Statistik herunterladen" title="Statistik herunterladen">⋮</summary><div><a href="/statistik/${selected}.pdf?${params}">PDF herunterladen</a><a href="/statistik/${selected}.csv?${params}">CSV herunterladen</a></div></details></div><h3>${esc(stats.session.name)}</h3>${controls}${stats.ranking?`<details class="help"><summary aria-label="Wertung erklären">? Wertung verstehen</summary><p class="muted">Mindestspielzahl: ${stats.session.min_games} im gewählten Zeitraum. Siegquote zuerst, dann ${stats.session.tiebreakers.map(k=>esc(METRICS[k].label)).join(', ')}. Teamtreffer bis leer zeigt den Durchschnitt; fehlende Werte bleiben offen.</p></details>`:''}${dashboard(stats,req.query,params,esc)}`,'stats'));
 });
}
