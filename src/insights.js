import { bars } from "./charts.js";
import { displayDate } from "./dates.js";
import { db } from "./db.js";
import { turboStats } from "./statistics.js";

export function gameData(stats) {
  const matches = new Map();
  for (const seat of stats.entries) {
    const game = matches.get(seat.match_id) || {
      id: seat.match_id,
      day: seat.day,
      players: [],
      unknown: seat.recorded_later || !seat.started_at,
      started: seat.started_at,
      rounds:
        !seat.recorded_later && seat.profile && seat.profile !== "simple"
          ? seat.current_round
          : null,
    };
    const metric = (k) => stats.values.get(seat.id + ":" + k);
    if (seat.person_id)
      game.players.push({
        id: seat.person_id,
        name: seat.name,
        side: seat.side,
        won: seat.side === seat.winning_side,
        hits: metric("hits"),
        misses: metric("misses"),
        received: metric("received"),
      });
    matches.set(game.id, game);
  }
  return [...matches.values()];
}
export async function insights(person, filter = {}) {
  const stats = await turboStats(null, db, filter, true);
  return profile(gameData(stats), person);
}
export function profile(matches, person) {
  const games = [];
  for (const m of matches) {
    const me = m.players.find((p) => p.id === person);
    if (!me) continue;
    games.push({
      ...me,
      played_on: m.day,
      started_at: m.started,
      recorded_later: m.unknown,
      others: m.players
        .filter((p) => p.id !== person)
        .map((p) => ({ ...p, same: p.side === me.side })),
    });
  }
  const withYou = new Map(),
    against = new Map(),
    days = new Map();
  let covered = 0,
    hits = 0,
    attempts = 0,
    run = 0,
    longest = 0;
  for (const game of games) {
    const day = days.get(game.played_on) || {
      played: 0,
      wins: 0,
      unknown: false,
      times: new Set(),
    };
    day.played++;
    day.wins += Number(game.won);
    day.unknown ||=
      game.recorded_later ||
      !game.started_at ||
      day.times.has(String(game.started_at));
    day.times.add(String(game.started_at));
    days.set(game.played_on, day);
    if (game.hits != null && game.misses != null) {
      covered++;
      hits += game.hits || 0;
      attempts += (game.hits || 0) + (game.misses || 0);
    }
    run = game.won ? run + 1 : 0;
    longest = Math.max(run, longest);
    for (const other of game.others || []) {
      const map = other.same ? withYou : against;
      const entry = map.get(other.id) || {
        id: other.id,
        name: other.name,
        wins: 0,
        played: 0,
      };
      entry.played++;
      entry.wins += Number(game.won);
      map.set(other.id, entry);
    }
  }
  const ordered = ![...days.values()].some(
    (d) => d.unknown && d.played > 1 && d.wins > 0 && d.wins < d.played,
  );
  const sorted = (m) =>
    [...m.values()].sort((a, b) => b.played - a.played || b.wins - a.wins);
  return {
    games: games.length,
    days: days.size,
    history: [...days]
      .slice(-12)
      .map(([date, d]) => ({ date, wins: d.wins, played: d.played })),
    form: ordered ? games.slice(-10).map((g) => (g.won ? "S" : "N")) : null,
    longest: ordered ? longest : null,
    run: ordered ? run : null,
    hits,
    attempts,
    covered,
    withYou: sorted(withYou),
    against: sorted(against),
  };
}
export function renderInsights(x, esc) {
  if (!x.games) return "";
  const comparison = (title, list) =>
    list.length
      ? `<details class="card comparisons"><summary>${title}</summary><table><thead><tr><th>Name</th><th>Siege / Spiele</th><th>Quote</th></tr></thead><tbody>${list.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.wins} / ${p.played}</td><td>${p.played < 3 ? "ab 3 Spielen" : Math.round((p.wins * 100) / p.played) + " %"}</td></tr>`).join("")}</tbody></table></details>`
      : "";
  return `<section class="card form-panel"><h3>Form und Aktivität</h3><p>${x.days} Spieltage · ${(x.games / x.days).toLocaleString("de-DE", { maximumFractionDigits: 1 })} Spiele pro Tag</p>${x.form ? `<div class="streak" aria-label="Letzte Spiele, neuestes rechts">${x.form.map((v) => `<span aria-label="${v === "S" ? "Sieg" : "Niederlage"}" class="${v === "S" ? "won" : "lost"}">${v}</span>`).join("")}</div><p>Siege in Folge · aktuell ${x.run} · Rekord ${x.longest}</p>` : "<p>Keine Serie verfügbar. Die Reihenfolge nachgetragener Spiele ist unbekannt.</p>"}
 ${x.attempts ? `<p><b>${((x.hits * 100) / x.attempts).toLocaleString("de-DE", { maximumFractionDigits: 1 })} % Trefferquote</b> · ${x.hits} von ${x.attempts} erfassten Würfen · ${x.covered} von ${x.games} Spielen vollständig erfasst</p>` : ""}</section>
 ${
   x.history.length > 1
     ? '<details class="card"><summary>Verlauf nach Spieltag</summary>' +
       bars(
         "Siegquote der letzten Spieltage",
         x.history.map((d) => ({
           label: displayDate(d.date) + " · " + d.wins + "/" + d.played,
           value: Math.round((d.wins * 100) / d.played),
         })),
         { percent: true },
       ) +
       "</details>"
     : ""
 }
 <div class="duels">${comparison("Gemeinsame Bilanz", x.withYou)}${comparison("Direkter Vergleich", x.against)}</div>`;
}
