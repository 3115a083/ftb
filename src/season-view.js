import {seasonName,seasonOf,seasonTable} from './seasons.js';
import {today} from './matchday.js';
import {entityUrl} from './catalog.js';
import {displayDate} from './dates.js';
import {db} from './db.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const path=r=>entityUrl('person',r.public_path||r.id);
export const avatar=r=>r.has_photo?
 '<img class="portrait" loading="lazy" width="96" height="96" src="'+esc(path(r))+'?portrait=1" alt="">':
 '<span class="portrait" aria-hidden="true">'+esc(Array.from(r.name)[0])+'</span>';
export async function activeSeason(){return seasonOf(await today())}
async function select(year){
 const years=(await db.query(`SELECT DISTINCT extract(year FROM played_on)::int y FROM match_ops WHERE session_id IS NOT NULL AND status='finished'
 UNION SELECT season FROM season_snapshots UNION SELECT extract(year FROM played_on)::int FROM training_attendance`)).rows.map(x=>x.y);
 return `<form class="filters"><label>Saison<select name="saison">${[...new Set([year,await activeSeason(),...years])].sort((a,b)=>b-a).map(y=>`<option ${y===year?'selected':''}>${y}</option>`).join('')}</select></label><button>Öffnen</button></form>`;
}
const basis=r=>r.conflict?'Widerspruch, nur Einzelspiele':r.data?.through?'Bilanz bis '+displayDate(r.data.through)+' und spätere Spiele':'Einzelspiele';
export async function leaderboard(year,ranking=true){
 const rows=await seasonTable(year);
 return `<a href="/statistik">Zur Jahreswertung</a><h2>Saison ${seasonName(year)}</h2>
 ${await select(year)}<p class="muted">1. Januar bis 31. Dezember · ${ranking?'Sortiert nach Siegquote':'Alphabetisch sortiert'}. Training zählt nur als Teilnahme.</p>
 <section class="card scroll"><table><thead><tr><th>Spieler</th><th>Spiele</th><th>Siege</th><th>Niederlagen</th><th>Quote</th><th>Trainingstage</th><th>Grundlage</th></tr></thead>
 <tbody>${rows.map(r=>`<tr><td><a href="${esc(path(r))}?saison=${year}">${esc(r.name)}</a></td><td>${r.played}</td><td>${r.wins}</td><td>${r.losses}</td><td>${r.rate==null?'–':(r.rate*100).toFixed(1)+' %'}</td><td>${new Set(r.training.map(t=>t.played_on)).size}</td><td>${basis(r)}</td></tr>`).join('')}</tbody></table>
 ${rows.length?'':'Noch keine Einträge.'}</section>`;
}
export async function playerPanel(row,y){
 const year=y??await activeSeason();
 const info=(await db.query('SELECT details,portrait IS NOT NULL has_photo FROM player_profiles WHERE person_id=$1',[row.id])).rows[0];
 const d=info?.details||{},r=(await seasonTable(year)).find(x=>x.id===row.id);
 const s=r?.data;
 return `<section class="card player-season"><div class="player-id">${avatar({...row,has_photo:info?.has_photo})}
 <div><span class="eyebrow">Saison ${seasonName(year)}</span><h3>${[d.number!=null?'#'+d.number:'',d.position,d.role].filter(Boolean).map(esc).join(' · ')||esc(row.name)}</h3>
 <a href="/statistik?saison=${year}">Saisonwertung</a></div></div>${await select(year)}
 ${r?`<p><strong>${r.wins} Siege · ${r.losses} Niederlagen</strong> · ${basis(r)}</p>
 <p class="muted">${r.recorded} Einzelspiele erfasst · ${r.cupGames} Turnierspiele · ${r.cupWins} gewonnene Finals</p>
 ${s?`<p>Historische Bilanz · ${s.wins} Siege / ${s.losses} Niederlagen${s.through?' bis '+displayDate(s.through):' (nur Vergleich)'}</p>
 <p class="muted">Ø Runden ${s.rounds??'–'} · Bestzeit ${s.seconds??'–'} s · Strafbiere ${s.penalties??'–'} · Bonus ${s.bonus??'–'} · Turniere ${s.tournaments??'–'} · Titel ${s.titles??'–'}</p>`:''}
 <h3>Spielerwerte</h3><div class="attributes">${Object.entries(r.attributes).map(([k,v])=>`<div><span>${k}</span><strong>${v??'–'}</strong>${v==null?'':`<meter aria-label="${k}" min="0" max="${Math.max(100,v)}" value="${Math.max(0,v)}"></meter>`}</div>`).join('')}</div>
 <small>Aus Saisonwerten berechnet. Fehlende Angaben bleiben offen. Erfahrung berücksichtigt erfasste Turnierspiele und Titel.</small>
 ${r.training.length?`<details><summary>Training · ${r.training.length} Teilnahmen</summary><ul>${r.training.map(t=>`<li>${displayDate(t.played_on)} · ${esc(t.event)} · ${esc(t.location)}</li>`).join('')}</ul></details>`:''}`:'<p>Noch keine Saisonwerte.</p>'}</section><h3>Einzelspiele und Jahresbilanzen</h3>`;
}
