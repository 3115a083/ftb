import { telegramError } from "./telegram-api.js";
import { db } from "./db.js";
import { telegramHeading, groupState } from "./groups.js";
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
  request,
) {
  if (!cards.has(bot)) cards.set(bot, new Map());
  const cache = cards.get(bot),
    key = String(chat) + ":" + (options.message_thread_id || 0);
  let group = Number(chat)<0 ? await groupState(chat) : null;
  if (request && !group) return;
  if (request?.stop && !group.live_active) return;
  if (group?.pinned && request) {
    await db.query(
      `INSERT INTO telegram_groups(chat_id,title,enabled_by,control_enabled,compose_only)
       VALUES($1,$2,$3,true,true) ON CONFLICT(chat_id) DO NOTHING`,
      [chat, String(request.title || "Gruppe").slice(0,100), request.user],
    );
    group = await groupState(chat);
  }
  if (!manual && !group?.live_active) return;
  if (group?.live_thread) options = {message_thread_id:Number(group.live_thread)};
  if (request?.stop) {
    await db.query("UPDATE telegram_groups SET live_active=false,live_body=NULL WHERE chat_id=$1 AND binding_id=$2",[chat,group.binding_id]);
  }
  const matches = request?.stop ? [] : (
    await db.query(`WITH active AS (
  SELECT id,status,current_round FROM match_ops
  WHERE (session_id IS NOT NULL)=(SELECT mode='turbo' FROM event_control WHERE id=1)
  AND status IN ('live','paused','correction') ORDER BY id DESC
 ), hits AS (
  SELECT e.subject_id,sum(e.amount) FILTER(WHERE e.metric='hits')::int AS total,
  bool_or(e.metric='empty_round') AS empty, sum(e.amount) FILTER(WHERE e.metric='received') AS penalties,
  sum(e.amount) FILTER(WHERE e.metric='parade') AS saves FROM metric_events e JOIN active a ON a.id=e.match_id
  WHERE e.undone_by IS NULL GROUP BY e.subject_id
 )
 SELECT a.*,string_agg(coalesce(p.name,t.name,r.guest_name) || CASE WHEN h.empty THEN ' ✓ leer' ELSE '' END,', ' ORDER BY r.id) FILTER(WHERE r.side='A') AS left_side,
 string_agg(coalesce(p.name,t.name,r.guest_name) || CASE WHEN h.empty THEN ' ✓ leer' ELSE '' END,', ' ORDER BY r.id) FILTER(WHERE r.side='B') AS right_side,
 sum(h.total) FILTER(WHERE r.side='A') AS left_hits,sum(h.total) FILTER(WHERE r.side='B') AS right_hits,
 sum(h.penalties) FILTER(WHERE r.side='A') AS pa,sum(h.penalties) FILTER(WHERE r.side='B') AS pb,
 sum(h.saves) FILTER(WHERE r.side='A') AS sa,sum(h.saves) FILTER(WHERE r.side='B') AS sb
 FROM active a JOIN match_roster r ON a.id=r.match_id LEFT JOIN people p ON p.id=r.person_id
 LEFT JOIN teams t ON t.id=r.team_id LEFT JOIN hits h ON h.subject_id=r.id
 GROUP BY a.id,a.status,a.current_round ORDER BY a.id DESC`)
  ).rows;
  const lines = [],
    rows = [];
  for (const m of matches) {
    const id = m.id;
    const compact = matches.length > 12;
    const label = m.status === "live" ? "▶ Läuft" : m.status === "paused" ? "⏸ Pause" : "Korrektur";
    const side = value => {
      const limit = compact ? 22 : 100;
      return (value || "–").length > limit ? value.slice(0,limit-1).replace(/[\uD800-\uDBFF]$/, "")+"…" : value || "–";
    };
    const line = [
      label+" · #"+id+" · Runde "+m.current_round,
      side(m.left_side)+" gegen "+side(m.right_side),
      "Treffer "+(m.left_hits ?? 0)+" : "+(m.right_hits ?? 0),
      (m.pa || m.pb) && "Strafbiere erhalten "+(m.pa ?? 0)+" : "+(m.pb ?? 0),
      (m.sa || m.sb) && "Glanzparaden "+(m.sa ?? 0)+" : "+(m.sb ?? 0),
    ].filter(Boolean).join("\n");
    if (lines.join("\n\n").length + line.length > 3750) {
      lines.push("Weitere Spiele: "+(matches.length-lines.length));
      break;
    }
    lines.push(line);
    if (!compact) for (const [b] of appButton(username, id))
      rows.push([{ ...b, text: "📱 Spiel #" + id + " öffnen" }]);
  }
  if (!rows.length && !request?.stop) rows.push(...appButton(username));
  const text = await telegramHeading(request?.stop ? "Live-Anzeige beendet." :
    lines.join("\n\n") || "Zurzeit läuft kein Spiel.");
  const opts = { reply_markup: { inline_keyboard: rows } };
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
      if (/message to edit not found/i.test(reason)) id = null;
      else if (!/message is not modified/i.test(reason)) throw e;
    }
  }
  if (request?.stop) return;
  if (!id)
    id = (
      await bot.sendMessage(chat, text, {
        ...options,
        ...opts,
        disable_notification: true,
      })
    )?.message_id;
  if (!id) return;
  if (group?.binding_id)
    await db.query(
      "UPDATE telegram_groups SET live_message=$2, live_body=$3,live_active=true,live_thread=$4 WHERE chat_id=$1 AND binding_id=$5",
      [chat, id, body, options.message_thread_id || null, group.binding_id],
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
  const retries = new Map();
  async function update(chat, attempt = 0) {
    clearTimeout(retries.get(chat));
    retries.delete(chat);
    try {
      await liveCard(bot, username, chat);
    } catch (error) {
      const {telegramStatus,retryAfter} = telegramError(error);
      if (attempt < 3 && (!telegramStatus || telegramStatus === 429 || telegramStatus >= 500)) {
        const delay = Math.max(retryAfter, 5 * 3 ** attempt);
        retries.set(chat, setTimeout(() => update(chat, attempt + 1), delay * 1000).unref());
      } else console.warn("Live-Anzeige nicht erreichbar. /live erneut senden.");
    }
  }
  const refresh = (id) => {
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
          await db.query("SELECT chat_id FROM telegram_groups WHERE live_active")
        ).rows)
          await update(g.chat_id);
      } catch {
        console.warn("Live-Aktualisierung fehlgeschlagen.");
      } finally {
        timer = null;
        if (dirty) {
          dirty = false;
          refresh();
        }
      }
    }, 1600);
    timer.unref();
  };
  events.on("match", refresh);
  refresh();
  return () => {
    events.off("match",refresh);
    clearTimeout(timer);
    for (const handle of retries.values()) clearTimeout(handle);
  };
}
