import {registerContent} from './content.js';
import {seasonTable} from './seasons.js';
// Optional stateless Turbo resource server. No endpoint can approve or apply drafts.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { pathToFileURL } from "node:url";
import { db } from "./db.js";
import { historyInput, draftHistory } from "./history.js";
import { turboStats } from "./statistics.js";
import { insights } from "./insights.js";
import { installTelegramOAuth } from "./mcp-oauth.js";
import { today } from "./matchday.js";
const output = (x) => ({
  content: [{ type: "text", text: JSON.stringify(x) }],
});
const https = (value) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.password ||
    url.username ||
    url.hash ||
    url.search
  )
    throw Error("HTTPS-URL erforderlich");
  return url;
};
export function createMcpApp(
  env,
  keys,
  oauthOptions,
) {
  const app = express(),
    external = env.MCP_AUTH_MODE === "external" || Boolean(keys),
    issuer = external ? env.MCP_ISSUER : new URL(env.MCP_ORIGIN).origin + "/",
    origin = https(env.MCP_ORIGIN).origin,
    resource = origin + "/mcp";
  https(issuer);
  if (!external && https(env.MCP_ORIGIN).pathname !== "/") throw Error("MCP_ORIGIN ohne Pfad angeben.");
  if ((external && !env.MCP_SUBJECT?.trim()) || !/^\d+$/.test(env.MCP_ADMIN_ID))
    throw Error("MCP-Zuordnung fehlt.");
  const scopes = [
      "stats:read",
      ...(env.MCP_IMPORTS === "1" ? ["imports:draft"] : []),
      ...(env.MCP_CONTENT === "1" ? ["content:write"] : []),
    ],
    pseudo = env.MCP_PSEUDONYMS !== "0";
  const metadata = origin + "/.well-known/oauth-protected-resource/mcp";
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY === "1" ? 1 : false);
  app.use(rateLimit({ windowMs: 60000, limit: 300 }));
  app.get("/readyz", async (req, res) => {
    await today();
    res.send("ok");
  });
  if (external) keys ??= createRemoteJWKSet(https(env.MCP_JWKS_URL));
  const provider = external ? null : installTelegramOAuth(app, env, origin, scopes, oauthOptions);
  app.get(
    [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ],
    (req, res) =>
      res.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: scopes,
      }),
  );
  app.post("/mcp", express.json({ limit: "96kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.headers.origin && ![origin, "https://chatgpt.com"].includes(req.headers.origin))
      return res.sendStatus(403);
    let claims;
    try {
      const token = /^Bearer (\S+)$/i.exec(
        req.headers.authorization || "",
      )?.[1];
      if (!token||token.length>8192) throw Error();
      if (provider) {
        const info = await provider.verifyAccessToken(token);
        claims = {sub: env.MCP_ADMIN_ID, scope: info.scopes.join(" ")};
      } else claims = (
        await jwtVerify(token, keys, {
          issuer,
          audience: resource,
          algorithms: ["RS256", "ES256"],
          requiredClaims: ["exp", "sub", "iat"],
          maxTokenAge: "1h",
        })
      ).payload;
    } catch {
      return res
        .set("WWW-Authenticate", 'Bearer resource_metadata="' + metadata + '"')
        .sendStatus(401);
    }
    const id = env.MCP_ADMIN_ID;
    if (claims.sub !== (external ? env.MCP_SUBJECT : env.MCP_ADMIN_ID)) return res.sendStatus(403);
    const permissions = scopes.filter((s) =>
      String(claims.scope || "")
        .split(" ")
        .includes(s),
    );
    if (!permissions.length) return res.sendStatus(403);
    const authorize = async () => {
      await today();
      return (
        (
          await db.query(
            "SELECT 1 FROM staff WHERE telegram_id=$1 AND role='admin'",
            [id],
          )
        ).rowCount > 0
      );
    };
    if (!(await authorize())) return res.sendStatus(403);
    const server = new McpServer({ name: "ftb-turbo", version: "0.5.0" });
    const register = (name, description, inputSchema, fn) =>
      server.registerTool(name, { description, inputSchema }, async (args) => {
        try {
          if (!(await authorize())) throw Error();
          return output(await fn(args));
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Aktion abgelehnt. Rechte, Datum, IDs und mögliche Überschneidungen prüfen.",
              },
            ],
          };
        }
      });
    const year = z
      .string()
      .regex(/^(all|20\d\d|21\d\d|2200)$/)
      .optional();
    const filters = {year,beerMl:z.union([z.literal(330),z.literal(500)]).optional(),day:z.iso.date().optional(),from:z.iso.date().optional(),to:z.iso.date().optional(),s:z.number().int().positive().optional()};
    const label = (p) => (pseudo ? "Spieler " + p.id : p.name);
    if (permissions.includes("stats:read")) {
      register(
        "players",
        "Aktive FTB-Personen für die Zuordnung",
        {},
        async () =>
          (
            await db.query(
              "SELECT id,name FROM people WHERE active ORDER BY id",
            )
          ).rows.map((p) => ({ id: p.id, name: label(p) })),
      );
      register("season","Kalenderjahr mit Bilanzabgleich und Trainingsanzahl",{year:z.number().int().min(2000).max(2199)},
        async({year})=>(await seasonTable(year)).map(r=>({id:r.id,name:label(r),wins:r.wins,losses:r.losses,recorded:r.recorded,
           training:r.training.length,conflict:r.conflict,through:r.data?.through,attributes:r.attributes})));
      register(
        "standings",
        "Jahreswertung nach Spieltag",
        filters,
        async (args) => {
          const stats = await turboStats(null, db, args);
          return stats.rows.map(({ public_path, ...r }) => ({
            ...r,
            name: label(r),
          }));
        },
      );
      register(
        "form",
        "Form und direkte Vergleiche",
        { person: z.number().int().positive(), ...filters },
        async ({ person, ...period }) => {
          const { history, ...x } = await insights(person, period);
          for (const p of [...x.withYou, ...x.against]) p.name = label(p);
          return x;
        },
      );
    }
    if (permissions.includes("content:write")) registerContent(register,id);
    if (permissions.includes("imports:draft"))
      register(
        "prepare_history",
        "Entwurf für Spiele (b oder opponent), Trainings, Profile und Kalenderjahresbilanzen. through nur für inklusive Stichtagsbilanzen setzen. Manuelle Übernahme nur im Telegram-Bot unter /importe.",
        historyInput,
        (args) => draftHistory(id, args),
      );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (req, res) => res.set("Allow", "POST").sendStatus(405));
  app.use((err, req, res, next) => {
    if (!res.headersSent) res.sendStatus(400);
  });
  return app;
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  await today();
  const server = createMcpApp(process.env).listen(3000, "0.0.0.0");
  process.on("SIGTERM", () => server.close(() => db.end()));
}
