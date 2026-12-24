import {
  today,
  dayInfo,
  levels,
  metricsFor,
  saveGame,
  addPlayers,
  inviteTeam,
  fixDay,
} from "./matchday.js";
import { parseTurboPlayers } from "./imports.js";
import { METRICS, requireThat } from "./rules.js";
import { db } from "./db.js";
import { parseDate, displayDate } from "./dates.js";
import { getMatch } from "./operations.js";

export function parseValues(text, profile) {
  const keys = metricsFor(profile),
    values = {};
  for (const line of text.trim().split(/\n/)) {
    const [i, ...nums] = line.trim().split(/\s+/);
    requireThat(
      /^[1-9]\d?$/.test(i) && nums.length === keys.length && !values[i - 1],
      "Eine Zeile pro Person, Nummer und Werte durch Leerzeichen trennen.",
    );
    const row = (values[i - 1] = {});
    nums.forEach((v, j) => {
      if (v === "-") return;
      requireThat(
        /^\d{1,4}$/.test(v) && (keys[j] !== "empty_round" || Number(v) > 0),
        "Zahl oder - eingeben.",
      );
      row[keys[j]] = Number(v);
    });
  }
  return values;
}
export async function dayMenu({
  chat,
  id,
  p,
  a,
  send,
  ask,
  button,
  back,
  username,
  key,
  peopleChoices,
  showMatch,
  guestList,
  mini=false,
}) {
  const now = await today(),
    action = p[1];
  if (action === "invite" || action === "revoke") {
    const issue = action === "invite";
    requireThat(!issue || username, "Bot-Name fehlt.");
    const { token } = await inviteTeam(id, issue);
    return send(
      chat,
      issue
        ? "Teambeitritt · 24 Stunden gültig. Vorherige Links sind ungültig. Nur im Team teilen.\nhttps://t.me/" +
            username +
            "?start=team_" +
            (process.env.INSTANCE_ID || "local") +
            "_" +
            token
        : "Einladung widerrufen.",
      [back("team_menu")],
    );
  }
  if (action === "person")
    return ask(chat, id, {
      resumeRoute: "day:person",
      title: "Spieler hinzufügen",
      cancelTo: "team_menu",
      fields: [{ key: "names", label: "Sende einen Namen oder eine Liste mit mehreren Namen.", hint: "Ein Name pro Zeile oder durch Kommas getrennt. Max\nAnna\nRobin", parse: value => {parseTurboPlayers(value);return value;} }],
      summary: v => {
        const rows=parseTurboPlayers(v.names);
        return rows.length+" Namen\n"+rows.slice(0,20).map(r=>r.name).join("\n")+(rows.length>20?"\n… und "+(rows.length-20)+" weitere.":"")+"\nBereits vorhandene Namen werden übersprungen.";
      },
      saveLabel: "Spieler speichern",
      submit: async (v, k) => {
        const result = await addPlayers(id, v.names, k);
        return send(chat, result.replayed ? "Liste wurde bereits gespeichert." : result.people+" Spieler hinzugefügt, "+result.skipped+" bereits vorhanden.", [
          [button("Weitere Spieler hinzufügen", "day:person")],
          back("team_menu"),
        ]);
      },
    });
  if (action === "correct") {
    const m = await getMatch(Number(p[2]));
    const side = m.winning_side === "A" ? "B" : "A";
    return ask(chat, id, {
      title: "Sieger korrigieren",
      cancelTo: "match:" + m.id,
      fields: [],
      summary: () =>
        "Neuer Sieger: " +
        m.roster
          .filter((x) => x.side === side)
          .map((x) => x.name)
          .join(", "),
      submit: async (v, k) => {
        await fixDay(id, m.id, m.version, side, k);
        return showMatch(chat, id, m.id);
      },
    });
  }
  if (action === "history") {
    const days = (
      await db.query(
        "SELECT played_on,profile,session_id FROM turbo_days ORDER BY played_on DESC LIMIT 20",
      )
    ).rows;
    return send(chat, "Letzte Spieltage", [
      ...days.map((d) => [
        button(
          displayDate(d.played_on) + " · " + levels[d.profile],
          "day:detail:" + d.session_id,
        ),
      ]),
      [button("Alle Spieltage", "sessions")],
      back(),
    ]);
  }
  if (action === "detail") {
    const matches = (
      await db.query(
        "SELECT id,status,winning_side,played_on FROM match_ops WHERE session_id=$1 ORDER BY id DESC LIMIT 40",
        [Number(p[2])],
      )
    ).rows;
    return send(chat, "Begegnungen", [
      ...matches.map((m) => [
        button(
          "#" +
            m.id +
            " · " +
            (m.winning_side ? "Sieger " + m.winning_side : m.status),
          "match:" + m.id,
        ),
      ]),
      [button("Statistik", "session:" + p[2])],
      back("day:history"),
    ]);
  }
  if (action === "past")
    return ask(chat, id, {
      title: "Spiel nachtragen",
      fields: [
        {
          key: "date",
          label: "Datum DD.MM.JJJJ · überspringen für heute",
          parse: parseDate,
          optional: true,
        },
      ],
      saveLabel: "Weiter",
      submit: (v) => choose(v.date || now, true),
    });
  if (action === "live") return choose(now, false);
  async function choose(date, past) {
    requireThat(date <= now && date >= "2000-01-01", "Kein zukünftiges Datum.");
    const d = await dayInfo(date);
    const rows = (d ? [d.profile] : Object.keys(levels)).map((level) => [
      button(
        levels[level],
        "day:play:" + date + ":" + level + ":" + (past ? "past" : "live"),
      ),
    ]);
    return send(
      chat,
      displayDate(date) +
        (d
          ? " · Erfassung für diesen Spieltag"
          : " · Erfassung für alle Runden wählen") +
        "\nEinfach · nur Ergebnis\nStandard · Treffer, Strafbiere, Runden\nErweitert · zusätzlich Fehlwürfe und Wurfquote",
      [...rows, back()],
    );
  }
  const old = action === "again" ? await getMatch(Number(p[2])) : null;
  if (old) requireThat(old.profile, "Kein Teamspiel.");
  const date = old?.played_on || parseDate(p[2]),
    profile = old?.profile || p[3],
    past = old ? old.recorded_later || date !== now : p[4] === "past";
  requireThat(Object.hasOwn(levels, profile), "Unbekannte Erfassung.");
  const people = await peopleChoices(),
    initial = {};
  const personName = (x) =>
    Number.isInteger(x)
      ? people.find((t) => t.value === x)?.label || "?"
      : x + " (Gast)";
  if (old)
    for (const side of ["A", "B"]) {
      const rows = old.roster.filter((x) => x.side === side);
      initial["side" + side] = rows
        .filter((x) => x.person_id)
        .map((x) => x.person_id);
      initial["guest" + side] = rows
        .filter((x) => x.guest_name)
        .map((x) => x.guest_name)
        .join(", ");
    }
  const group = (v, s) => [
    ...(v["side" + s] || []),
    ...guestList(v["guest" + s]),
  ];
  const names = (v) =>
    [...group(v, "A"), ...group(v, "B")]
      .map((x, i) => i + 1 + " " + personName(x))
      .join("\n");
  const keys = metricsFor(profile);
  const fields = old
    ? []
    : [
        ...(mini?[{
          key: "players", label: "Zufällig aufteilen oder für manuelle Auswahl überspringen", type: "multi", optional: true, choices: people,
        }]:[]),
        {
          key: "sideA",
          label: "Seite A",
          type: "multi",
          optional: true,
          choices: people,
        },
        {
          key: "sideB",
          label: "Seite B",
          type: "multi",
          optional: true,
          choices: (v) => people.filter((x) => !v.sideA?.includes(x.value)),
        },
        ...["A", "B"].map((s) => ({
          key: "guest" + s,
          label: "Gäste " + s + " · Namen mit Komma trennen",
          optional: true,
        })),
      ];
  if (past) {
    fields.push({
      key: "winner",
      label: "Wer hat gewonnen?",
      choices: (v) =>
        ["A", "B"].map((s) => ({
          label: s + " · " + group(v, s).map(personName).join(", "),
          value: s,
        })),
    });
    if (keys.length)
      fields.push({
        key: "values",
        label: "Optionale Statistik",
        dynamic: (v) =>
          names(v) +
          "\nPro Zeile: Nummer " +
          keys.map((k) => METRICS[k].label).join(" / ") +
          "\nMit Leerzeichen trennen. - bedeutet unbekannt. Beispiel: 1 3 0 1 4" +
          (profile === "advanced" ? " 2" : ""),
        optional: true,
        parse: (t) => parseValues(t, profile),
      });
  }
  return ask(chat, id, {
    resumeRoute: ["day","play",date,profile,past?"past":"live"].join(":"),
    title: displayDate(date) + " · " + levels[profile],
    fields,
    initial,
    saveLabel: past ? "Ergebnis speichern" : "Jetzt starten",
    summary: (v) =>
      ["A", "B"]
        .map((s) => s + ": " + group(v, s).map(personName).join(", "))
        .join("\n") +
      (past ? "\nSieger: " + v.winner : "") +
      Object.entries(v.values || {})
        .map(
          ([i, row]) =>
            "\n" +
            personName([...group(v, "A"), ...group(v, "B")][i]) +
            ": " +
            Object.entries(row)
              .map(([k, x]) => METRICS[k].label + " " + x)
              .join(", "),
        )
        .join(""),
    submit: async (v, k) => {
      const m = await saveGame(
        id,
        {
          date,
          profile,
          winner: v.winner,
          a: group(v, "A"),
          b: group(v, "B"),
          values: v.values,
        },
        k,
      );
      if (m.id) return showMatch(chat, id, m.id);
    },
  });
}
