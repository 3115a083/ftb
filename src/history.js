import {seasonFields,title,inspectExtras,saveExtras} from './seasons.js';
import { createHash } from "node:crypto";
import { z } from "zod";
import { db } from "./db.js";
import { today, recordGame, levels, metricsFor } from "./matchday.js";
import { transact } from "./transactions.js";
import { requireThat, METRICS } from "./rules.js";
import { parseDate, displayDate } from "./dates.js";

const person = z.number().int().positive().max(2147483647);
const team = z.array(person).min(1).max(20);
const count = z.number().int().min(0).max(10000).optional();
const measurement = z.strictObject({
  person, parade: count, hits: count, received: count, distributed: count,
  empty_round: z.number().int().min(0).max(10000).optional(),
});
const game = z.strictObject({
  date: z.iso.date(),
  beerMl: z.union([z.literal(330),z.literal(500)]).optional(),
  profile: z.literal("standard").optional(),
  measurements: z.array(measurement).max(40).optional(),
  a: team,
  b: team.optional(),
  opponent:title.optional(), event:title.optional(),phase:title.optional(),location:title.optional(),
  teamName:title.optional(),tournament:z.boolean().optional(),final:z.boolean().optional(),
  reference:title.optional(),
  winner: z.enum(["A", "B"]),
});
const balance = z.strictObject({
  year: z.number().int().min(2000).max(2200),
  person,
  wins: z.number().int().min(0).max(100000),
  losses: z.number().int().min(0).max(100000),
});
export const historyInput = {
  ...seasonFields,
  expectedPlayers:z.array(z.strictObject({person,name:title})).max(100).optional(),
  games: z.array(game).max(100).default([]),
  balances: z.array(balance).max(100).default([]),
};
const schema = z.strictObject(historyInput);
const digest = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
async function inspect(c, data) {
  const now = await today(c),
    lines = [],
    seen = new Set(),
    years = new Set();
  const people = (await c.query("SELECT id,name FROM people WHERE active"))
    .rows;
  const names = new Map(people.map((x) => [x.id, x.name]));
  const name = (id) => {
    requireThat(names.has(id), "Spieler fehlt.");
    return names.get(id);
  };
  for(const entry of data.expectedPlayers||[])requireThat(name(entry.person)===entry.name,'Kader oder Zuordnung geändert.');
  const games = [], profiles = new Map();
  for (const raw of data.games) {
    requireThat(Boolean(raw.b)!==Boolean(raw.opponent)&&(!raw.final||raw.tournament),'Gegner oder Turnierangabe prüfen.');
    const {event,phase,location,teamName,tournament,final,reference}=raw;
    if(reference){
      requireThat(!seen.has('ref:'+reference)&&!(await c.query("SELECT 1 FROM match_ops WHERE event_info->>'reference'=$1 AND status<>'cancelled'",[reference])).rowCount,'Spiel bereits vorhanden.');
      seen.add('ref:'+reference);
    }
    const info=JSON.parse(JSON.stringify({event,phase,location,teamName,tournament,final,reference,external:!!raw.opponent}));
    const g = {
      info,
      ...raw,
      a: [...raw.a].sort((a, b) => a - b),
      b: [...(raw.b||[])].sort((a, b) => a - b),
    };
    const date = parseDate(g.date);
    requireThat(
      date <= now &&
        date >= "2000-01-01" &&
        new Set([...g.a, ...g.b]).size === g.a.length + g.b.length,
      "Datum oder Besetzung ungültig.",
    );
    for (const id of [...g.a, ...g.b]) years.add(date.slice(0, 4) + "/" + id);
    const existing = (
      await c.query(
        `SELECT m.id FROM match_ops m JOIN match_roster r ON m.id=r.match_id
  WHERE m.session_id IS NOT NULL AND m.played_on=$1 AND m.status<>'cancelled' GROUP BY m.id
  HAVING array_agg(r.person_id ORDER BY r.person_id)=$2::int[]`,
        [date, [...g.a, ...g.b].sort((a, b) => a - b)],
      )
    ).rows;
    const signature =
      date + ":" + [...g.a, ...g.b].sort((a, b) => a - b).join(",");
    const warning =
      existing.length || seen.has(signature)
        ? " · gleiche Besetzung prüfen"
        : "";
    seen.add(signature);
    lines.push(
      displayDate(date) +
        " · " +
        g.a.map(name).join(", ") +
        " / " +
        (raw.opponent||g.b.map(name).join(", ")) +
        " · Sieger " +
        g.winner +
        warning,
    );
    lines[lines.length-1]+=[event,location,phase,teamName,tournament?'Turnier':'',final?'Finale gewertet':'',reference].filter(Boolean).map(x=>' · '+x).join('');
    const day = (
      await c.query("SELECT profile FROM turbo_days WHERE played_on=$1", [date])
    ).rows[0];
    const profile = day?.profile || profiles.get(date) || g.profile || "standard";
    requireThat(!g.profile || g.profile === profile, "Erfassung am selben Spieltag muss übereinstimmen.");
    profiles.set(date, profile);
    lines[lines.length-1] += " · " + levels[profile]+(g.beerMl===330?" · 0,33 l":g.beerMl===500?" · 0,5 l":"");
    const values = {}, roster = [...g.a, ...g.b];
    for (const {person, ...metrics} of g.measurements || []) {
      const index = roster.indexOf(person), keys = Object.keys(metrics);
      requireThat(index >= 0 && !values[index] && keys.length &&
        keys.every(k => metricsFor(profile).includes(k)), "Messwerte passen nicht zu Person oder Profil.");
      values[index] = metrics;
      lines[lines.length-1] += "\n" + name(person) + " · " +
        keys.map(k => METRICS[k].label + " " + metrics[k]).join(", ");
    }
    requireThat(lines[lines.length-1].length < 3600, "Für die Vorschau zu viele Werte pro Spiel.");
    games.push({ ...g,b:raw.opponent?[raw.opponent]:g.b, profile, values });
  }
  for (const x of data.balances) {
    requireThat(
      x.year <= Number(now.slice(0, 4)) &&
        x.wins + x.losses > 0 &&
        !years.has(x.year + "/" + x.person),
      "Jahresbilanz überschneidet sich.",
    );
    years.add(x.year + "/" + x.person);
    const existing = await c.query(
      "SELECT 1 FROM match_roster r JOIN match_ops m ON r.match_id=m.id WHERE r.person_id=$1 AND m.session_id IS NOT NULL AND m.status<>'cancelled' AND extract(year FROM m.played_on)=$2",
      [x.person, x.year],
    );
    requireThat(!existing.rowCount, "Jahr enthält bereits Einzelspiele.");
    lines.push(
      x.year +
        " · " +
        name(x.person) +
        " · " +
        x.wins +
        " Siege / " +
        x.losses +
        " Niederlagen",
    );
  }
  for (const item of years) {
    const [year, id] = item.split("/");
    requireThat(
      !(
        await c.query(
          "SELECT 1 FROM annual_balances WHERE year=$1 AND person_id=$2",
          [year, id],
        )
      ).rowCount,
      "Jahresbilanz bereits vorhanden.",
    );
  }
  await inspectExtras(c,data,name,now,lines);
  requireThat(lines.length > 0 && lines.length <= 100, "1 bis 100 Einträge.");
  return { ...data,lines,games };
}
export function draftHistory(id, payload) {
  const data = schema.parse(payload);
  return transact(id, "history_draft", null, async (c, a) => {
    requireThat(a.role === "admin", "Nur Administration.");
    const preview = await inspect(c, data),
      fingerprint = digest(data);
    const result = await c.query(
      `INSERT INTO import_drafts(actor_id,payload,fingerprint) VALUES($1,$2,$3)
  ON CONFLICT(actor_id,fingerprint) DO UPDATE SET expires_at=now()+interval '24 hours',state='pending',payload=EXCLUDED.payload
  WHERE import_drafts.state='discarded' OR (import_drafts.state='pending' AND import_drafts.expires_at<now()) RETURNING id`,
      [String(id), JSON.stringify(data), fingerprint],
    );
    requireThat(result.rowCount, "Diesen Import gibt es bereits.");
    return { draft: result.rows[0].id, entries: preview.lines.length };
  });
}
export async function previewDraft(id, batch, c = db) {
  const row = (
    await c.query(
      "SELECT payload FROM import_drafts WHERE id=$1 AND actor_id=$2 AND state='pending' AND expires_at>now()",
      [batch, String(id)],
    )
  ).rows[0];
  requireThat(row, "Import abgelaufen oder erledigt.");
  const preview = await inspect(c, row.payload);
  return { ...preview, version: digest(preview).slice(0, 24) };
}
export function finishDraft(id, batch, version, key) {
  return transact(id, "history_decision", key, async (c, a) => {
    requireThat(a.role === "admin", "Nur Administration.");
    const ids = [];
    if (version) {
      const v = await previewDraft(id, batch, c);
      requireThat(
        v.version === version,
        "Daten geändert. Import erneut prüfen.",
      );
      await saveExtras(c,v);
      for (const g of v.games) ids.push((await recordGame(c, id, g)).id);
      for (const b of v.balances)
        await c.query("INSERT INTO annual_balances VALUES($1,$2,$3,$4,$5)", [
          b.year,
          b.person,
          b.wins,
          b.losses,
          batch,
        ]);
    }
    const status = version ? "applied" : "discarded";
    const updated = await c.query(
      "UPDATE import_drafts SET state=$1 WHERE id=$2 AND actor_id=$3 AND state='pending'",
      [status, batch, String(id)],
    );
    requireThat(updated.rowCount, "Bereits erledigt.");
    return { audit: { batch, status, ids } };
  });
}
export async function importMenu({ id, chat, p, a, send, button, back, key }) {
  requireThat(a.role === "admin", "Nur Administration.");
  if (p[1] === "save" || p[1] === "discard") {
    requireThat(p[1] !== "save" || p[3], "Vorschau fehlt.");
    await finishDraft(id, Number(p[2]), p[1] === "save" ? p[3] : null, key);
    return send(
      chat,
      p[1] === "save" ? "Import gespeichert." : "Entwurf verworfen.",
      [back()],
    );
  }
  if (!p[1]) {
    const drafts = (
      await db.query(
        "SELECT id FROM import_drafts WHERE actor_id=$1 AND state='pending' AND expires_at>now() ORDER BY id DESC LIMIT 25",
        [String(id)],
      )
    ).rows;
    return send(
      chat,
      drafts.length ? "Importentwürfe" : "Keine offenen Importe.",
      [
        ...drafts.map((x) => [
          button("Import #" + x.id, "imports:view:" + x.id + ":0"),
        ]),
        back(),
      ],
    );
  }
  const batch = Number(p[2]),
    page = Number(p[3]),
    discard = [button("Verwerfen", "imports:discard:" + batch)];
  let v;
  try {
    v = await previewDraft(id, batch);
  } catch {
    return send(
      chat,
      "Entwurf ist nicht mehr gültig. Daten und Überschneidungen prüfen.",
      [discard, back()],
    );
  }
  const pages = [];
  let chunk = "";
  for (const line of v.lines) {
    requireThat(line.length < 3600, "Zu viele Namen für die Vorschau.");
    if (chunk.length + line.length > 3600) {
      pages.push(chunk);
      chunk = "";
    }
    chunk += line + "\n";
  }
  pages.push(chunk);
  if (page && p[4] !== v.version)
    return send(chat, "Daten geändert. Erneut prüfen.", [back("imports")]);
  requireThat(pages[page], "Seite fehlt.");
  return send(
    chat,
    "Import #" +
      batch +
      " · " +
      (page + 1) +
      "/" +
      pages.length +
      " · " +
      v.lines.length +
      " Einträge\n" +
      pages[page],
    [
      [
        page + 1 < pages.length
          ? button(
              "Weiter",
              "imports:view:" + batch + ":" + (page + 1) + ":" + v.version,
            )
          : button(
              "Geprüfte Einträge übernehmen",
              "imports:save:" + batch + ":" + v.version,
            ),
      ],
      discard,
      back("imports"),
    ],
  );
}
