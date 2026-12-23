import { db } from "./db.js";
import { telegramHeading, pinnedGroup } from "./groups.js";
import { getMatch } from "./operations.js";
import { events } from "./transactions.js";
export function appButton(username, id) {
  const name = process.env.MINI_APP_NAME;
  if (!/^\w{3,30}$/.test(name || "") || !/^\w+$/.test(username || ""))
    return [];
  return [
    [
      {
        text: "📱 " + (id ? "Spiel" : "App") + " öffnen",
        url:
          "https://t.me/" +
          username +
          "/" +
          name +
          (id ? "?startapp=game_" + id : ""),
      },
    ],
  ];
}
const cards = new WeakMap();
const lanes=new WeakMap();
export function liveCard(bot,username,chat,...args){
 if(!lanes.has(bot))lanes.set(bot,new Map());
 const queue=lanes.get(bot),key=String(chat);
 const work=(queue.get(key)||Promise.resolve()).catch(()=>{}).then(()=>renderCard(bot,username,chat,...args));
 queue.set(key,work);
 const release=()=>{if(queue.get(key)===work)queue.delete(key)};
 work.then(release,release);
 return work;
}
async function renderCard(
  bot,
  username,
  chat,
  manual = false,
  options = {},
) {
  if (!cards.has(bot)) cards.set(bot, new Map());
  const cache = cards.get(bot),
    key = String(chat) + ":" + (options.message_thread_id || 0);
  const group = (
    await db.query("SELECT * FROM telegram_groups WHERE chat_id=$1", [chat])
  ).rows[0];
  if (
    !manual &&
    (!group?.updates || (pinnedGroup() && String(chat) !== pinnedGroup()))
  )
    return;
  const matches = (
    await db.query(`WITH active AS (
  SELECT id,status,current_round FROM match_ops
  WHERE (session_id IS NOT NULL)=(SELECT mode='turbo' FROM event_control WHERE id=1)
  AND status IN ('live','paused','correction') ORDER BY id DESC LIMIT 6
 ), hits AS (
  SELECT e.subject_id,sum(e.amount)::int AS total FROM metric_events e JOIN active a ON a.id=e.match_id
  WHERE e.metric='hits' AND e.undone_by IS NULL GROUP BY e.subject_id
 )
 SELECT a.*,string_agg(coalesce(p.name,t.name,r.guest_name),', ' ORDER BY r.id) FILTER(WHERE r.side='A') AS left_side,
 string_agg(coalesce(p.name,t.name,r.guest_name),', ' ORDER BY r.id) FILTER(WHERE r.side='B') AS right_side,
 sum(h.total) FILTER(WHERE r.side='A') AS left_hits,sum(h.total) FILTER(WHERE r.side='B') AS right_hits
 FROM active a JOIN match_roster r ON a.id=r.match_id LEFT JOIN people p ON p.id=r.person_id
 LEFT JOIN teams t ON t.id=r.team_id LEFT JOIN hits h ON h.subject_id=r.id
 GROUP BY a.id,a.status,a.current_round ORDER BY a.id DESC`)
  ).rows;
  const lines = [],
    rows = [];
  for (const m of matches) {
    const id = m.id;
    const score =
      m.left_hits != null || m.right_hits != null
        ? "\nTreffer " + (m.left_hits ?? "–") + " : " + (m.right_hits ?? "–")
        : "";
    lines.push(
      (m.status === "live"
        ? "▶ Läuft"
        : m.status === "paused"
          ? "⏸ Pause"
          : "Korrektur") +
        " · #" +
        id +
        " · Runde " +
        m.current_round +
        "\n" +
        (m.left_side || "–").slice(0, 100) +
        " gegen " +
        (m.right_side || "–").slice(0, 100) +
        score,
    );
    for (const [b] of appButton(username, id))
      rows.push([{ ...b, text: "📱 Spiel #" + id + " öffnen" }]);
  }
  if (!rows.length) rows.push(...appButton(username));
  const text = await telegramHeading(
    lines.join("\n\n") || "Zurzeit läuft kein Spiel.",
  );
  const opts = rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
  const prior = group?.live_message
    ? { id: Number(group.live_message), body: group.live_body }
    : cache.get(key);
  const body = JSON.stringify([text, rows]);
  if (prior?.body === body && !manual) return;
  let id = prior?.id;
  if (id) {
    try {
      const result = await bot.editMessageText(text, {
        chat_id: chat,
        message_id: id,
        ...opts,
      });
      if (result?.missing) id = null;
    } catch (e) {
      const reason = e.response?.body?.description || "";
      if (/message is not modified/i.test(reason)) return;
      if (!/message to edit not found|message can.t be edited/i.test(reason))
        throw e;
      id = null;
    }
  }
  if (!id)
    id = (
      await bot.sendMessage(chat, text, {
        ...options,
        ...opts,
        disable_notification: true,
      })
    )?.message_id;
  if (!id) return;
  if (group)
    await db.query(
      "UPDATE telegram_groups SET live_message=$2, live_body=$3 WHERE chat_id=$1",
      [chat, id, body],
    );
  else {
    if (cache.size >= 1000) cache.delete(cache.keys().next().value);
    cache.set(key, { id, body });
  }
}
export function listenLive(bot, username) {
  let timer,
    dirty = false;
  const changed = new Set();
  events.on("match", (id) => {
    if (id) changed.add(id);
    if (timer) {
      dirty = true;
      return;
    }
    timer = setTimeout(async () => {
      try {
        const ids = [...changed];
        changed.clear();
        if (bot.updateCard && ids.length) {
          const { pinText, pinActive } = await import("./match-pins.js");
          for (const mid of ids) {
            const pins = (
              await db.query(
                "SELECT p.chat_id,p.message_id FROM bot_match_pins p JOIN staff s ON s.telegram_id=p.chat_id WHERE p.match_id=$1 AND p.live_widget AND s.role<>'revoked' AND s.notify_games",
                [mid],
              )
            ).rows;
            if (!pins.length) continue;
            const m = await getMatch(mid);
            if (!pinActive(m)) continue;
            const body = await pinText(m);
            await Promise.allSettled(
              pins.map((p) =>
                bot.updateCard(String(p.chat_id), Number(p.message_id), body),
              ),
            );
          }
        }
        for (const g of (
          await db.query("SELECT chat_id FROM telegram_groups WHERE updates")
        ).rows)
          await liveCard(bot, username, g.chat_id).catch(() =>
            console.warn("Live-Anzeige nicht erreichbar. /live erneut senden."),
          );
      } catch {
        console.warn("Live-Aktualisierung fehlgeschlagen.");
      } finally {
        timer = null;
        if (dirty) {
          dirty = false;
          events.emit("match");
        }
      }
    }, 1600);
    timer.unref();
  });
}
