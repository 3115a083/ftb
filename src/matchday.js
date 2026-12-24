import {queueGame} from './notifications.js';
import { randomBytes, createHash } from "node:crypto";
import { db } from "./db.js";
import { transact } from "./transactions.js";
import { requireThat, cleanName } from "./rules.js";
import { parseDate, displayDate } from "./dates.js";
import { parseTurboPlayers, importEntries } from "./imports.js";
import { assignPath } from "./catalog.js";
import { getMatch, checkTeams } from "./operations.js";
export const levels = {
  simple: "Einfach",
  standard: "Standard",
  advanced: "Erweitert",
};
export const metricsFor = (profile) =>
  profile === "simple"
    ? []
    : [
        "hits",
        "received",
        "distributed",
        "empty_round",
        ...(profile === "advanced" ? ["misses"] : []),
      ];
const hash = (t) => createHash("sha256").update(t).digest("hex");
export async function today(c = db) {
  const { mode, timezone } = (
    await c.query("SELECT mode,timezone FROM event_control WHERE id=1")
  ).rows[0];
  requireThat(mode === "turbo", "Nur in Turbo verfügbar.");
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(
    new Date(),
  );
}
export async function dayInfo(date, c = db) {
  return (
    await c.query("SELECT * FROM turbo_days WHERE played_on=$1", [
      parseDate(date),
    ])
  ).rows[0];
}
export async function ensureDay(c, date, profile) {
  requireThat(Object.hasOwn(levels, profile), "Erfassung fehlt.");
  requireThat(
    parseDate(date) <= (await today(c)) && date >= "2000-01-01",
    "Nur bisherige Spieltage ab 2000.",
  );
  const existing = await dayInfo(date, c);
  if (existing) {
    requireThat(
      existing.profile === profile,
      "Für dieses Datum wurde schon eine andere Erfassung gewählt. Bitte erneut öffnen.",
    );
    return existing.session_id;
  }
  const s = (
    await c.query(
      "INSERT INTO turbo_sessions(name,metrics,tiebreakers) VALUES($1,$2,'[]') RETURNING id",
      [
        "Spieltag " + displayDate(date) + " · " + levels[profile],
        JSON.stringify(metricsFor(profile)),
      ],
    )
  ).rows[0];
  await c.query("INSERT INTO turbo_days VALUES($1,$2,$3)", [
    date,
    s.id,
    profile,
  ]);
  return s.id;
}
export async function addPlayer(id, name, key) {
  return transact(id, "turbo_person", key, async (c) => {
    await today(c);
    name = cleanName(name);
    requireThat(
      !(
        await c.query("SELECT id FROM people WHERE lower(name)=lower($1)", [
          name,
        ])
      ).rowCount,
      "Name schon vorhanden.",
    );
    const p = (
      await c.query("INSERT INTO people(name) VALUES($1) RETURNING id", [name])
    ).rows[0];
    await assignPath(c, "person", p.id);
    return p;
  });
}
export async function addPlayers(id, text, key) {
  return transact(id, "turbo_players", key, async (c) => {
    await today(c);
    return importEntries(c, "people", parseTurboPlayers(text), {globalPeople:true});
  });
}
export async function recordGame(c, id, v) {
  const date = parseDate(v.date),
    session = await ensureDay(c, date, v.profile);
  requireThat(
    !v.winner || ["A", "B"].includes(v.winner),
    "Ungültige Siegerseite.",
  );
  requireThat(
    v.winner || date === (await today(c)),
    "Für frühere Spieltage bitte nachtragen.",
  );
  const members = [...v.a, ...v.b];
  requireThat(
    v.a.length && v.b.length && members.length <= 40,
    "Beide Seiten brauchen Spieler. Maximal 40.",
  );
  const ids = members.filter(Number.isInteger);
  requireThat(
    new Set(ids).size === ids.length &&
      (
        await c.query(
          "SELECT id FROM people WHERE active AND id=ANY($1::int[])",
          [ids],
        )
      ).rowCount === ids.length,
    "Person doppelt oder nicht aktiv.",
  );
  requireThat(
    !(
      await c.query(
        "SELECT 1 FROM annual_balances WHERE year=$1 AND person_id=ANY($2::int[])",
        [date.slice(0, 4), ids],
      )
    ).rowCount,
    "Für dieses Jahr wurde bereits eine Gesamtbilanz importiert.",
  );
  const m = (
    await c.query(
      `INSERT INTO match_ops(session_id,played_on,status,helper_id,winning_side,recorded_later,started_at,reporter_id,approved_by)
 VALUES($1,$2,CASE WHEN $3::text IS NULL THEN 'live' ELSE 'finished' END,$4,$3,$3 IS NOT NULL,CASE WHEN $3 IS NULL THEN now() END,CASE WHEN $3 IS NOT NULL THEN $4::bigint END,CASE WHEN $3 IS NOT NULL THEN $4::bigint END) RETURNING id`,
      [session, date, v.winner || null, String(id)],
    )
  ).rows[0];
  if(v.info)await c.query("UPDATE match_ops SET event_info=$1 WHERE id=$2",[JSON.stringify(v.info),m.id]);
  const roster = [];
  for (const side of ["A", "B"])
    for (const person of v[side.toLowerCase()]) {
      const player = Number.isInteger(person);
      requireThat(player || typeof person === "string", "Ungültiger Gast.");
      roster.push(
        (
          await c.query(
            "INSERT INTO match_roster(match_id,side,person_id,guest_name) VALUES($1,$2,$3,$4) RETURNING id",
            [
              m.id,
              side,
              player ? person : null,
              player ? null : cleanName(person),
            ],
          )
        ).rows[0].id,
      );
    }
  if (!v.winner) await checkTeams(c, await getMatch(m.id, c));
  for (const [index, values] of Object.entries(v.values || {})) {
    requireThat(v.winner && roster[index], "Unbekannte Person.");
    for (const [metric, amount] of Object.entries(values)) {
      requireThat(
        metricsFor(v.profile).includes(metric) &&
          Number.isInteger(amount) &&
          amount >= (metric === "empty_round" ? 1 : 0) &&
          amount <= 10000,
        "Ungültiger Messwert.",
      );
      await c.query(
        "INSERT INTO metric_events(match_id,subject_id,metric,amount,actor_id) VALUES($1,$2,$3,$4,$5)",
        [m.id, roster[index], metric, amount, String(id)],
      );
    }
  }
  if(!v.winner)await queueGame(c,await getMatch(m.id,c),'start');
  return { id: m.id, audit: { matchId: m.id, profile: v.profile, date } };
}
export const saveGame = (id, v, key) =>
  transact(id, "matchday", key, (c) => recordGame(c, id, v));
export const fixDay = (id, mid, version, side, key) =>
  transact(id, "matchday_fix", key, async (c) => {
    await today(c);
    const m = await getMatch(mid, c);
    requireThat(
      m.profile &&
        m.status === "finished" &&
        m.version === version &&
        ["A", "B"].includes(side),
      "Spiel inzwischen geändert.",
    );
    await c.query(
      "UPDATE match_ops SET winning_side=$1,version=version+1 WHERE id=$2",
      [side, mid],
    );
    await queueGame(c,await getMatch(mid,c),'fix');
    return { audit: { mid, before: m.winning_side, side } };
  });
export const inviteTeam = (id, issue) =>
  transact(id, "team_invitation", null, async (c, a) => {
    await today(c);
    requireThat(a.role === "admin", "Nur Administration.");
    await c.query("DELETE FROM team_invites");
    if (!issue) return {};
    const token = randomBytes(24).toString("base64url");
    await c.query(
      "INSERT INTO team_invites VALUES($1,now()+interval '24 hours',$2)",
      [hash(token), String(id)],
    );
    return { token };
  });
export const joinTeam = (user, token) =>
  transact(
    user.id,
    "join_team",
    null,
    async (c, a) => {
      await today(c);
      requireThat(
        (
          await c.query(
            "SELECT 1 FROM team_invites i JOIN staff s ON i.created_by=s.telegram_id WHERE s.role='admin' AND token_hash=$1 AND expires_at>now()",
            [hash(token)],
          )
        ).rowCount,
        "Einladung ungültig oder abgelaufen.",
      );
      requireThat(a?.role !== "revoked", "Zugang gesperrt.");
      if (!a)
        await c.query(
          "INSERT INTO staff(telegram_id,display_name,role) VALUES($1,$2,'helper')",
          [String(user.id), cleanName(user.first_name || "Mitglied")],
        );
      return {};
    },
    { anonymous: true },
  );
