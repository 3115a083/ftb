import { displayDate } from "./dates.js";
import { db } from "./db.js";
import { METRICS, rankPeople, csvCell, requireThat } from "./rules.js";
export function periodFilter(input = {}, timezone = "Europe/Berlin") {
  const current = Number(
    new Intl.DateTimeFormat("en", {
      year: "numeric",
      timeZone: timezone,
    }).format(new Date()),
  );
  const year = String(
    input.year || (input.from || input.to || input.day ? "all" : current),
  );
  requireThat(
    year === "all" ||
      (/^\d{4}$/.test(year) && Number(year) >= 2000 && Number(year) <= 2200),
    "Ungültiges Jahr.",
  );
  const day = String(input.day || ""),
    from = String(input.from || ""),
    to = String(input.to || "");
  for (const d of [day, from, to].filter(Boolean)) {
    requireThat(
      /^\d{4}-\d{2}-\d{2}$/.test(d) &&
        d >= "2000-01-01" &&
        d <= "2200-12-31" &&
        !isNaN(Date.parse(d)) &&
        new Date(d).toISOString().slice(0, 10) === d,
      "Ungültiger Spieltag.",
    );
    requireThat(
      year === "all" || d.startsWith(year + "-"),
      "Spieltag passt nicht zum Jahr.",
    );
  }
  requireThat(
    !(day && (from || to)) && (!from || !to || from <= to),
    "Ungültiger Zeitraum. Spieltag oder Zeitraum wählen.",
  );
  const start = day || from || (year === "all" ? null : year + "-01-01"),
    end = day || to || (year === "all" ? null : year + "-12-31");
  const label = day
    ? "Spieltag " + displayDate(day)
    : from || to
      ? [start && "ab " + displayDate(start), end && "bis " + displayDate(end)]
          .filter(Boolean)
          .join(" ")
      : year === "all"
        ? "Gesamter Zeitraum"
        : "Jahr " + year;
  const beerMl=String(input.beerMl??'');
  requireThat(['','330','500'].includes(beerMl),'Ungültige Biergröße.');
  return { year, day, from, to, start, end, ...(beerMl?{beerMl:Number(beerMl),label:label+' · '+(beerMl==='330'?'0,33 l':'0,5 l')}:{label}) };
}
export function sessionFilter(input) {
  if (input == null || input === "gesamt" || input === "") return null;
  requireThat(/^[1-9]\d{0,8}$/.test(String(input)), "Ungültige Sitzung.");
  return Number(input);
}
export function matchPeriod(period, sessionId, add) {
  if(period.beerMl)add(period.beerMl,"m.beer_ml=?");
  if (sessionId) add(sessionId, "m.session_id=?");
  if (period.start) add(period.start, "m.played_on>=?::date");
  if (period.end) add(period.end, "m.played_on<=?::date");
}
export async function turboStats(
  sessionId,
  c = db,
  filter = {},
  details = false,
) {
  sessionId = sessionFilter(sessionId ?? filter.s);
  const annual = sessionId == null,
    control = (await c.query("SELECT * FROM event_control WHERE id=1")).rows[0];
  const session = annual
    ? {
        id: null,
        name: control.turbo_ranking ? "Jahresrangliste" : "Jahresstatistik",
        min_games: control.turbo_min_games,
        metrics: Object.keys(METRICS),
        tiebreakers: control.turbo_tiebreakers,
      }
    : (await c.query("SELECT * FROM turbo_sessions WHERE id=$1", [sessionId]))
        .rows[0];
  requireThat(session, "Turbo-Sitzung nicht gefunden.");
  const period = periodFilter(filter, control.timezone),
    args = [],
    where = ["m.session_id IS NOT NULL", "m.status='finished'"];
  matchPeriod(period, sessionId, (v, sql) => {
    args.push(v);
    where.push(sql.replace("?", "$" + args.length));
  });
  const entries = (
    await c.query(
      `SELECT r.id,r.person_id,r.guest_name,r.side,m.id match_id,m.beer_ml,m.winning_side,m.played_on::text AS "day",m.recorded_later,m.started_at,m.current_round,d.profile,p.name,p.public_path FROM match_roster r JOIN match_ops m ON m.id=r.match_id LEFT JOIN people p ON p.id=r.person_id LEFT JOIN turbo_days d ON d.session_id=m.session_id WHERE ${where.join(" AND ")} ORDER BY m.played_on,m.started_at,m.id,r.id`,
      args,
    )
  ).rows;
  const events = (
    await c.query(
      `SELECT e.subject_id,e.metric,sum(e.amount)::float AS value FROM metric_events e JOIN match_ops m ON m.id=e.match_id WHERE ${where.join(" AND ")} AND e.undone_by IS NULL AND e.metric NOT IN ('round','misses') GROUP BY e.subject_id,e.metric`,
      args,
    )
  ).rows;
  const values = new Map(
    events.map((e) => [`${e.subject_id}:${e.metric}`, e.value]),
  );
  const persons = new Map(),
    guest = {
      name: "Gäste gemeinsam",
      played: 0,
      wins: 0,
      losses: 0,
      metrics: {},
      measured: {},
      is_guest: true,
    };
  for (const e of entries) {
    const row = e.person_id
      ? persons.get(e.person_id) || {
          id: e.person_id,
          name: e.name,
          public_path: e.public_path,
          played: 0,
          wins: 0,
          losses: 0,
          metrics: {},
          measured: {},
        }
      : guest;
    row.played++;
    if (e.side === e.winning_side) row.wins++;
    else row.losses++;
    for (const key of session.metrics) {
      const value = values.get(`${e.id}:${key}`);
      if (value !== undefined) {
        row.metrics[key] = (row.metrics[key] || 0) + value;
        row.measured[key] = (row.measured[key] || 0) + 1;
      }
    }
    if (e.person_id) persons.set(e.person_id, row);
  }
  if (annual && !period.beerMl && !period.day && !period.from && !period.to) {
    const legacy = await c.query(
      "SELECT p.id,p.name,p.public_path,b.wins,b.losses FROM annual_balances b JOIN people p ON p.id=b.person_id WHERE $1='all' OR b.year::text=$1",
      [period.year],
    );
    for (const x of legacy.rows) {
      const row = persons.get(x.id) || {
        id: x.id,
        name: x.name,
        public_path: x.public_path,
        played: 0,
        wins: 0,
        losses: 0,
        metrics: {},
        measured: {},
      };
      row.played += x.wins + x.losses;
      row.wins += x.wins;
      row.losses += x.losses;
      row.historical = true;
      persons.set(x.id, row);
    }
  }
  for (const row of [...persons.values(), guest])
    for (const key of session.metrics) {
      if (!row.measured[key]) row.metrics[key] = null;
      else if (key === "empty_round") row.metrics[key] /= row.measured[key];
    }
  return {
    ...(details ? { entries, values } : {}),
    session: { ...session, name: session.name + " · " + period.label },
    period,
    ranking:control.turbo_ranking,
    rows: !control.turbo_ranking ? [...persons.values()]
      .map(r=>({...r,win_rate:r.played?r.wins/r.played:null}))
      .sort((a,b)=>a.name.localeCompare(b.name,'de')||a.id-b.id) : rankPeople(
      [...persons.values()],
      session.min_games,
      session.tiebreakers,
    ),
    guests: guest,
  };
}
export function statisticsCsv(stats) {
  const keys = stats.session.metrics;
  const header = [
    "Platz",
    "Person",
    "Spiele / Gast-Einsätze",
    "Siege",
    "Niederlagen",
    "Siegquote",
    "Wertung",
    "Zeitraum",
    ...keys.flatMap((k) => [
      METRICS[k].label,
      k === "empty_round" ? "Erfasste Abschlüsse" : "Erfasste Spiele",
    ]),
  ];
  const rows = [...stats.rows, stats.guests].map((r) => [
    r.place ?? "",
    r.name,
    r.played,
    r.wins,
    r.losses,
    r.is_guest
      ? ""
      : r.win_rate == null
        ? ""
        : (r.win_rate * 100).toFixed(2) + "%",
    r.is_guest
      ? "Gäste, keine Ranglistenwertung"
      : (r.historical ? "inkl. Altbilanz · " : "") +
        (r.qualified
          ? "Gewertet"
          : `Noch nicht gewertet (${r.played}/${stats.session.min_games})`),
    stats.period?.label || "Gesamt",
    ...keys.flatMap((k) => [r.metrics[k] ?? "", r.measured[k] || 0]),
  ]);
  if(stats.ranking===false)for(const line of [header,...rows]){
    line.splice(6,1);
    line.shift();
  }
  return (
    "\ufeff" +
    [header, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n") +
    "\r\n"
  );
}
