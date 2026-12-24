import { gameData, profile } from "./insights.js";
import { statisticsCharts } from "./charts.js";
import { displayDate } from "./dates.js";
import { entityUrl } from "./catalog.js";
import { METRICS } from "./rules.js";

const sections = {
  overview: "Übersicht",
  ranking: "Rangliste",
  people: "Personen",
  pairs: "Duelle",
  records: "Rekorde",
};
const pct = (a, b) =>
  b
    ? ((a * 100) / b).toLocaleString("de-DE", { maximumFractionDigits: 1 }) +
      " %"
    : "–";
const num = (v) =>
  v == null ? "–" : v.toLocaleString("de-DE", { maximumFractionDigits: 2 });
const countBy = (games, key) => {
  const counts = new Map();
  for (const g of games) counts.set(key(g), (counts.get(key(g)) || 0) + 1);
  return counts;
};
export function months(games, period) {
  const counts = countBy(games, (g) => g.day.slice(0, 7));
  const first = period.start || games[0]?.day,
    last = period.end || games.at(-1)?.day;
  if (!first || !last) return [];
  const date = new Date(last.slice(0, 7) + "-01T00:00:00Z"),
    rows = [];
  while (rows.length < 12) {
    const key = date.toISOString().slice(0, 7);
    if (key < first.slice(0, 7)) break;
    rows.unshift({
      label: key.slice(5) + "." + key.slice(0, 4),
      value: counts.get(key) || 0,
    });
    date.setUTCMonth(date.getUTCMonth() - 1);
  }
  return rows;
}
function overview(games, stats) {
  const players = games.flatMap((g) => g.players),
    recorded = players.filter((p) => p.received != null);
  const numbers = [
    [games.length, "Spiele"],
    [new Set(players.map((p) => p.id)).size, "Aktive Spieler"],
    [new Set(games.map((g) => g.day)).size, "Spieltage"],
  ];
  if (recorded.length)
    numbers.push([
      recorded.reduce((n, p) => n + p.received, 0),
      "Strafbiere erhalten",
    ]);
  const series = months(games, stats.period),
    max = Math.max(1, ...series.map((m) => m.value));
  const chart = series.length
    ? `<h3>Spiele pro Monat</h3><div class="activity">${series.map((m) => `<div><strong>${m.value}</strong><span style="height:${Math.round((72 * m.value) / max)}px"></span><small>${m.label.slice(0, 2)}<br>${m.label.slice(-2)}</small></div>`).join("")}</div><small>Monat / Jahr · bis zu zwölf Monate</small>`
    : "";
  return (
    '<div class="numbers">' +
    numbers
      .map(
        ([n, title]) => `<div><strong>${n}</strong><span>${title}</span></div>`,
      )
      .join("") +
    '</div><p class="muted">Nur Einzelspiele. Gäste zählen separat. ' +
    (recorded.length
      ? "Strafbiere bei " +
        recorded.length +
        " von " +
        players.length +
        " persönlichen Einsätzen erfasst."
      : "") +
    "</p>" +
    (chart ? '<section class="card">' + chart + "</section>" : "")
  );
}
function indexPlayers(games) {
  const index = new Map();
  for (const g of games)
    for (const p of g.players) {
      if (!index.has(p.id)) index.set(p.id, []);
      index.get(p.id).push(g);
    }
  return index;
}
function records(games, stats, esc) {
  const min = Math.max(3, stats.session.min_games),
    index = indexPlayers(games);
  const players = stats.rows
    .filter((p) => index.has(p.id))
    .map((p) => ({ ...p, ...profile(index.get(p.id), p.id) }));
  const qualified = players.filter((p) => p.games >= min);
  const cards = [];
  function best(title, items, value, show) {
    let top = -Infinity,
      winners = [];
    for (const item of items) {
      const n = value(item);
      if (!Number.isFinite(n) || n < top) continue;
      if (n > top) {
        top = n;
        winners = [];
      }
      winners.push(show(item));
    }
    if (winners.length)
      cards.push(
        `<article class="card"><h4>${title}</h4>${winners.map((w) => "<p>" + esc(w) + "</p>").join("")}</article>`,
      );
  }
  best(
    "Meiste Spiele",
    qualified,
    (p) => p.games,
    (p) => p.name + " · " + p.games,
  );
  best(
    "Beste Trefferquote",
    qualified.filter((p) => p.covered >= min && p.attempts >= 10),
    (p) => p.hits / p.attempts,
    (p) =>
      p.name +
      " · " +
      pct(p.hits, p.attempts) +
      " (" +
      p.hits +
      "/" +
      p.attempts +
      " Würfe, " +
      p.covered +
      "/" +
      p.games +
      " Spiele)",
  );
  best(
    "Längste Siegesserie",
    qualified.filter((p) => p.longest > 0),
    (p) => p.longest,
    (p) => p.name + " · " + p.longest,
  );
  best(
    "Meiste Strafbiere erhalten",
    qualified.filter((p) => p.measured.received >= min),
    (p) => p.metrics.received,
    (p) =>
      p.name +
      " · " +
      p.metrics.received +
      " in " +
      p.measured.received +
      "/" +
      p.games +
      " Spielen",
  );
  const duos = players.flatMap((p) =>
    p.withYou
      .filter((o) => p.id < o.id && o.played >= min)
      .map((o) => ({ ...o, name: p.name + " & " + o.name })),
  );
  best(
    "Erfolgreichstes Duo",
    duos,
    (p) => p.wins / p.played,
    (p) =>
      p.name +
      " · " +
      pct(p.wins, p.played) +
      " (" +
      p.wins +
      "/" +
      p.played +
      ")",
  );
  const rounds = games.filter((g) => g.rounds != null);
  if (rounds.length >= min)
    best(
      "Wenigste Runden bis zum Sieg",
      rounds,
      (g) => -g.rounds,
      (g) =>
        "Spiel #" +
        g.id +
        " · " +
        displayDate(g.day) +
        " · " +
        g.rounds +
        " Runden",
    );
  best(
    "Aktivster Spieltag",
    [...countBy(games, (g) => g.day)],
    (x) => x[1],
    (x) => displayDate(x[0]) + " · " + x[1] + " Spiele",
  );
  const annual =
    stats.period.year !== "all" &&
    !stats.session.id &&
    !stats.period.day &&
    !stats.period.from &&
    !stats.period.to;
  return (
    (annual
      ? `<h3>Jahresrückblick ${stats.period.year}</h3>${overview(games, stats)}`
      : "") +
    `<h3>Rekorde</h3><p class="muted">Ab ${min} Einzelspielen pro Person, Duo oder Rundenvergleich. Trefferquote zusätzlich ab zehn Würfen. Keine Altbilanzen oder geschätzten Serien.</p><div class="grid">${cards.join("") || "Noch keine freigegebenen Spiele."}</div>`
  );
}
function pairs(games, stats, q, link, esc) {
  const index = indexPlayers(games),
    people = stats.rows
      .filter((p) => index.has(p.id))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  const start = /^\d{1,5}$/.test(q.page) ? Number(q.page) * 12 : 0;
  const col = /^\d{1,5}$/.test(q.col) ? Number(q.col) * 8 : 0;
  const rows = people
      .slice(start, start + 12)
      .map((p) => ({ ...p, ...profile(index.get(p.id), p.id) })),
    cols = people.slice(col, col + 8);
  const nav = (label, key, n, size) =>
    people.length <= size
      ? ""
      : `<p>${label} ${n + 1} bis ${Math.min(n + size, people.length)} von ${people.length} · ${n ? link("Zurück", { [key]: n / size - 1 }) : ""} ${n + size < people.length ? link("Weiter", { [key]: n / size + 1 }) : ""}</p>`;
  return (
    "<p>Aus Sicht der Zeile. Siege / Spiele und Siegquote ab drei Begegnungen. Ein Strich bedeutet keine Begegnung.</p>" +
    nav("Zeilen", "page", start, 12) +
    nav("Spalten", "col", col, 8) +
    ["against", "withYou"]
      .map((k) => {
        const title = k === "against" ? "Gegner" : "Mitspieler",
          list = [];
        const body = rows
          .map((p) => {
            const values = new Map(p[k].map((o) => [o.id, o]));
            return (
              '<tr><th scope="row">' +
              esc(p.name) +
              "</th>" +
              cols
                .map((o) => {
                  const v = values.get(o.id);
                  if (!v) return "<td>–</td>";
                  const label =
                    v.wins +
                    " / " +
                    v.played +
                    (v.played >= 3 ? " · " + pct(v.wins, v.played) : "");
                  list.push(
                    "<tr><td>" +
                      esc(p.name) +
                      "</td><td>" +
                      esc(o.name) +
                      "</td><td>" +
                      label +
                      "</td></tr>",
                  );
                  return "<td>" + label + "</td>";
                })
                .join("") +
              "</tr>"
            );
          })
          .join("");
        return `<section class="card"><h3>${title}</h3><div class="scroll" tabindex="0" role="region" aria-label="${title}"><table class="matrix"><thead><tr><th>Person</th>${cols.map((p) => '<th scope="col">' + esc(p.name) + "</th>").join("")}</tr></thead><tbody>${body}</tbody></table></div><details><summary>Als Liste anzeigen</summary><table><thead><tr><th>Person</th><th>${title}</th><th>Bilanz</th></tr></thead><tbody>${list.join("")}</tbody></table></details>${list.length ? "" : "<p>Keine Begegnungen in dieser Auswahl.</p>"}</section>`;
      })
      .join("")
  );
}
export function dashboard(stats, q, params, esc) {
  const view = Object.hasOwn(sections, q.view) ? String(q.view) : "overview";
  const url = (opts = {}) =>
    "?" +
    esc(
      new URLSearchParams({
        ...Object.fromEntries(params),
        ...opts,
      }).toString(),
    );
  const ranked=stats.ranking!==false,heading=ranked?"Rangliste":"Spielstatistik";
  const nav =
    '<nav class="stat-nav" aria-label="Statistikbereiche">' +
    Object.entries(sections)
      .map(
        ([v, label]) =>
          `<a ${view === v ? 'aria-current="page"' : ""} href="${url({ view: v })}">${v==="ranking"?heading:label}</a>`,
      )
      .join("") +
    "</nav>";
  const search = String(q.q || "")
      .trim()
      .slice(0, 80),
    sort = String(q.sort || "place"),
    dir = q.dir === "asc" ? "asc" : "desc";
  const state = {
    view,
    q: search,
    ...(q.sort ? { sort, dir } : {}),
    page: Number(q.page) || 0,
    col: Number(q.col) || 0,
  };
  const link = (text, opts) =>
    `<a href="${url({ ...state, ...opts })}">${esc(text)}</a>`;
  const games = gameData(stats);
  if (view === "records") return nav + records(games, stats, esc);
  if (view === "pairs") return nav + pairs(games, stats, q, link, esc);
  const keys = stats.session.metrics;
  const cols = [
    ...(ranked?[["place","Platz"]]:[]),
    ["name", "Person"],
    ["win_rate", "Siegquote"],
    ["played", "Spiele"],
    ["wins", "Siege"],
    ["losses", "Niederlagen"],
    ...keys.map((k) => [k, METRICS[k].label]),
  ];
  const rows = stats.rows.filter((r) =>
    r.name.toLowerCase().includes(search.toLowerCase()),
  );
  if (view === "people")
    rows.sort((a, b) => a.name.localeCompare(b.name, "de"));
  else if (ranked && cols.some(([k]) => k === sort) && q.sort) {
    const value = (r) => (keys.includes(sort) ? r.metrics[sort] : r[sort]);
    rows.sort((a, b) => {
      const x = value(a),
        y = value(b);
      if (x == null || y == null) return Number(x == null) - Number(y == null);
      return (
        (dir === "asc" ? 1 : -1) *
        (sort === "name" ? x.localeCompare(y, "de") : x - y)
      );
    });
  }
  const start = /^\d{1,5}$/.test(q.page) ? Number(q.page) * 40 : 0;
  const form =
    '<form class="filters rank-search">' +
    [
      ...params,
      ["view", view],
      ...(q.sort
        ? [
            ["sort", sort],
            ["dir", dir],
          ]
        : []),
    ]
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
      .join("") +
    `<label>Person suchen<input name="q" type="search" maxlength="80" value="${esc(search)}"></label><button>Suchen</button></form>`;
  const visible = rows.slice(start, start + 40);
  const person = (r) =>
    `<a href="${entityUrl("person", r.public_path || r.id)}?${esc(params.toString())}">${esc(r.name)}</a>`;
  const pages =
    '<div class="pagination">' +
    (start ? link("Zurück", { page: start / 40 - 1 }) : "") +
    (start + 40 < rows.length ? link("Weiter", { page: start / 40 + 1 }) : "") +
    "</div>";
  if (view === "people")
    return (
      nav +
      form +
      '<div class="grid">' +
      (visible
        .map(
          (r) =>
            `<article class="card"><h3>${person(r)}</h3><p>${r.played} Spiele · ${pct(r.wins, r.played)} Siege ${r.historical ? "inkl. Altbilanz" : ""}</p></article>`,
        )
        .join("") || "Keine Personen gefunden.") +
      "</div>" +
      pages
    );
  const head = cols
    .map(([k, label]) => {
      if(!ranked)return `<th scope="col">${esc(label)}</th>`;
      const active = k === sort,
        asc = active ? (q.sort ? dir === "asc" : true) : false;
      return `<th scope="col" ${active ? 'aria-sort="' + (asc ? "ascending" : "descending") + '"' : ""}>${link(label + (active ? (asc ? " ↑" : " ↓") : ""), { sort: k, dir: active && asc ? "desc" : active || ["name", "place"].includes(k) ? "asc" : "desc", page: 0 })}</th>`;
    })
    .join("");
  const body = visible
    .map(
      (r) =>
        `<tr>${ranked?"<td>"+(r.place??"–")+"</td>":""}<th scope="row">${person(r)}${r.historical ? "<small>inkl. Altbilanz</small>" : ""}${!ranked||r.qualified ? "" : "<small>Ungewertet " + r.played + "/" + stats.session.min_games + "</small>"}</th><td>${pct(r.wins, r.played)}<meter aria-label="Siegquote" value="${r.wins}" max="${r.played || 1}"></meter></td><td>${r.played}</td><td>${r.wins}</td><td>${r.losses}</td>${keys.map((k) => "<td>" + num(r.metrics[k]) + (r.measured[k] ? "<small>n = " + r.measured[k] + "</small>" : "") + "</td>").join("")}</tr>`,
    )
    .join("");
  const charts = statisticsCharts(stats);
  const guest = stats.guests;
  return (
    nav +
    (view === "overview" ? overview(games, stats) : "") +
    `<section class="card"><h3>${heading}</h3>${form}<p class="muted">${ranked?'Die Platzierung bleibt beim Sortieren erhalten.':'Alphabetisch sortiert.'} n zeigt die erfassten Spiele.</p><div class="scroll" tabindex="0" role="region" aria-label="${heading}"><table class="stat-table"><thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="' + cols.length + '">Noch keine freigegebenen Spiele für diese Auswahl.</td></tr>'}</tbody></table></div>${pages}</section>${charts ? '<details class="card chart-panel"><summary>Diagramme anzeigen</summary>' + charts + "</details>" : ""}<section class="card"><h3>Gäste gemeinsam</h3><p>${guest.played} Gast-Einsätze · ${guest.wins} Siege · ${guest.losses} Niederlagen</p><dl>${keys.map((k) => "<div><dt>" + esc(METRICS[k].label) + "</dt><dd>" + num(guest.metrics[k]) + "</dd></div>").join("")}</dl></section>`
  );
}
