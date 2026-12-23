import express from 'express';
import { randomBytes } from 'node:crypto';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidClientMetadataError, InvalidRequestError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import helmet from 'helmet';
import { db } from './db.js';
import { remoteBot } from './bot-transport.js';
import { randomToken, tokenHash, validToken, consentCode } from './mcp-consent.js';

const fresh = () => randomBytes(32).toString('base64url');
const safe = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cookieName = '__Host-ftb-mcp';
const cookie = (req) => /(?:^|;\s*)__Host-ftb-mcp=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
const adminCheck = `AND EXISTS(SELECT 1 FROM staff s WHERE s.telegram_id=admin_id AND s.role='admin')
  AND EXISTS(SELECT 1 FROM event_control WHERE mode='turbo')`;
// A no-referrer document submits HTML forms with Origin: null. Keep
// the exact origin check and never send the OAuth query in Referer.
const page = (res, body, status=200) => res.status(status).set({'Referrer-Policy':'strict-origin','Cache-Control':'no-store'}).type('html').send(`<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FTB · MCP-Zugang</title><style>body{font:1rem system-ui;max-width:36rem;margin:8vh auto;padding:1.2rem;color-scheme:light dark;background:#f5f5f5;color:#171717}main{background:#fff;border:1px solid #dedede;border-radius:12px;padding:1.5rem}@media(prefers-color-scheme:dark){body{background:#101010;color:#f5f5f5}main{background:#1b1b1b;border-color:#383838}}a,button{display:inline-block;padding:.8rem 1rem;margin:.5rem 0;border:0;border-radius:.5rem;background:#166534;color:white;font:inherit;text-decoration:none;cursor:pointer}code{font-size:1.2rem}p{line-height:1.6}</style></head><body><main><h1>FTB Turbo</h1>${body}</main></body></html>`);

export function installTelegramOAuth(app, env, origin, scopes, {getBotName = async () => (await remoteBot().getMe()).username} = {}) {
  const resource=origin+'/mcp', admin=String(env.MCP_ADMIN_ID);
  const allowlist=(env.MCP_REDIRECT_URIS||'').split(',').map(x=>x.trim()).filter(Boolean);
  function allowedRedirect(value) {
    try {
      const u=new URL(value);
      if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search) return false;
      if(allowlist.length) return allowlist.includes(value);
      return u.origin==='https://chatgpt.com' && (u.pathname==='/connector_platform_oauth_redirect'||/^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname));
    } catch { return false; }
  }
  const checkResource = url => { if(url && url.href!==resource) throw new InvalidTargetError('Falsche MCP-Ressource.'); };
  const pickScopes = (requested, permitted=scopes) => {
    const selected=[...new Set(requested?.length ? requested : permitted)];
    if(!selected.length||selected.some(s=>!permitted.includes(s))) throw new InvalidScopeError('Scope nicht freigegeben.');
    return selected;
  };
  const liveScopes = values => values.filter(s=>scopes.includes(s));
  const clientStore = {
    async getClient(id) {
      const row=(await db.query('SELECT metadata FROM mcp_clients WHERE id=$1',[id])).rows[0];
      if(row && row.metadata.redirect_uris.every(allowedRedirect)) return row.metadata;
      return undefined;
    },
    async registerClient(client) {
      if(!client.redirect_uris.length||!client.redirect_uris.every(allowedRedirect) ||
         !['none','client_secret_post',undefined].includes(client.token_endpoint_auth_method) ||
         client.grant_types?.some(g=>!['authorization_code','refresh_token'].includes(g)) ||
         client.response_types?.some(r=>r!=='code')) throw new InvalidClientMetadataError('Client oder Redirect nicht erlaubt.');
      // Do not store arbitrary untrusted client metadata.
      const saved={client_id:client.client_id,client_id_issued_at:client.client_id_issued_at,
        redirect_uris:client.redirect_uris,token_endpoint_auth_method:client.token_endpoint_auth_method||'client_secret_post',
        grant_types:['authorization_code','refresh_token'],response_types:['code'],
        ...(client.client_secret?{client_secret:client.client_secret,client_secret_expires_at:client.client_secret_expires_at}:{})};
      await db.query('INSERT INTO mcp_clients VALUES($1,$2)',[saved.client_id,JSON.stringify(saved)]);
      return saved;
    }
  };
  const provider = {
    clientsStore:clientStore,
    async authorize(client, params, res) {
      checkResource(params.resource);
      const selected=pickScopes(params.scopes?.length?params.scopes:['stats:read']);
      if(!allowedRedirect(params.redirectUri)||!/^[-_A-Za-z0-9]{43}$/.test(params.codeChallenge)||String(params.state||'').length>1024) throw new InvalidRequestError('Ungültige OAuth-Anfrage.');
      const username=await getBotName();
      if(!/^[A-Za-z0-9_]{5,32}$/.test(username||'')) throw Error('Telegram nicht erreichbar');
      const token=randomToken(), binding=fresh();
      await db.query('DELETE FROM mcp_consent WHERE expires_at<now()');
      await db.query('DELETE FROM mcp_codes WHERE expires_at<now()');
      await db.query('DELETE FROM mcp_grants WHERE refresh_expires_at<now()');
      const insert=await db.query(`INSERT INTO mcp_consent(token_hash,binding_hash,client_id,admin_id,origin,redirect_uri,scopes,challenge,state,expires_at)
        SELECT $1,$2,$3,telegram_id,$5,$6,$7,$8,$9,now()+interval '5 minutes'
        FROM staff WHERE telegram_id=$4 AND role='admin' AND EXISTS(SELECT 1 FROM event_control WHERE mode='turbo')`,
        [tokenHash(token),tokenHash(binding),client.client_id,admin,origin,params.redirectUri,selected,params.codeChallenge,params.state||null]);
      if(!insert.rowCount) throw new InvalidRequestError('MCP-Administrator fehlt.');
      res.cookie(cookieName,binding,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:300000});
      page(res,`<h2>Zugriff für ChatGPT bestätigen</h2><p>Rückgabe an <strong>${safe(new URL(params.redirectUri).hostname)}</strong></p><p>Erlaubte Rechte: ${safe(selected.join(', '))}</p><p>Vergleiche diesen Code mit dem Telegram-Dialog: <code>${consentCode(token)}</code></p><a href="https://t.me/${username}?start=mcp_turbo_${token}" target="_blank" rel="noopener noreferrer">Telegram öffnen</a><p>Bestätige die Anfrage im privaten Bot und klicke anschließend hier.</p><form method="post" action="/oauth/complete"><input type="hidden" name="token" value="${token}"><button>Weiter zu ChatGPT</button></form>`);
    },
    async challengeForAuthorizationCode(client, code) {
      if(!validToken(code)) throw new InvalidGrantError();
      const row=(await db.query(`SELECT challenge FROM mcp_codes WHERE code_hash=$1 AND client_id=$2 AND admin_id=$3 AND origin=$4 AND expires_at>now() ${adminCheck}`,[tokenHash(code),client.client_id,admin,origin])).rows[0];
      if(!row) throw new InvalidGrantError();
      return row.challenge;
    },
    async exchangeAuthorizationCode(client, code, verifier, redirect, target) {
      checkResource(target);
      if(!validToken(code)||!redirect||!allowedRedirect(redirect)) throw new InvalidGrantError();
      const access=fresh(), refresh=fresh();
      // The SDK validates PKCE before this method. Atomic consumption prevents replay.
      const issued=await db.query(`WITH consumed AS (
        DELETE FROM mcp_codes WHERE code_hash=$1 AND client_id=$2 AND admin_id=$3 AND origin=$4 AND redirect_uri=$5 AND expires_at>now() ${adminCheck}
        RETURNING client_id,admin_id,origin,scopes
      ) INSERT INTO mcp_grants SELECT $6,$7,client_id,admin_id,origin,scopes,now()+interval '15 minutes',now()+interval '30 days' FROM consumed RETURNING scopes`,
      [tokenHash(code),client.client_id,admin,origin,redirect,tokenHash(access),tokenHash(refresh)]);
      if(!issued.rowCount) throw new InvalidGrantError();
      return tokens(access,refresh,liveScopes(issued.rows[0].scopes));
    },
    async exchangeRefreshToken(client, old, requested, target) {
      checkResource(target);
      if(!validToken(old)) throw new InvalidGrantError();
      const args=[tokenHash(old),client.client_id,admin,origin];
      const where=`refresh_hash=$1 AND client_id=$2 AND admin_id=$3 AND origin=$4 AND refresh_expires_at>now() ${adminCheck}`;
      const row=(await db.query('SELECT scopes FROM mcp_grants WHERE '+where,args)).rows[0];
      if(!row) throw new InvalidGrantError();
      const selected=pickScopes(requested,liveScopes(row.scopes)), access=fresh(),refresh=fresh();
      const updated=await db.query(`UPDATE mcp_grants SET access_hash=$5,refresh_hash=$6,scopes=$7,access_expires_at=now()+interval '15 minutes' WHERE ${where}`,[...args,tokenHash(access),tokenHash(refresh),selected]);
      if(!updated.rowCount) throw new InvalidGrantError();
      return tokens(access,refresh,selected);
    },
    async verifyAccessToken(token) {
      if(!validToken(token)) throw new InvalidTokenError();
      const row=(await db.query(`SELECT client_id,scopes,access_expires_at FROM mcp_grants WHERE access_hash=$1 AND admin_id=$2 AND origin=$3 AND access_expires_at>now() ${adminCheck}`,[tokenHash(token),admin,origin])).rows[0];
      if(!row||!(await clientStore.getClient(row.client_id))) throw new InvalidTokenError();
      const permitted=liveScopes(row.scopes);
      if(!permitted.length) throw new InvalidTokenError();
      return {token,clientId:row.client_id,scopes:permitted,expiresAt:Math.floor(new Date(row.access_expires_at).getTime()/1000),resource:new URL(resource)};
    },
    async revokeToken(client, request) {
      if(validToken(request.token)) await db.query('DELETE FROM mcp_grants WHERE client_id=$1 AND (access_hash=$2 OR refresh_hash=$2)',[client.client_id,tokenHash(request.token)]);
    }
  };
  function tokens(access,refresh,selected){return {access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:900,scope:selected.join(' ')};}
  app.use(helmet({referrerPolicy:{policy:'no-referrer'},contentSecurityPolicy:{directives:{styleSrc:["'self'","'unsafe-inline'"],formAction:["'self'","https://chatgpt.com",...allowlist.map(x=>new URL(x).origin)],frameAncestors:["'none'"]}}}));
  app.post('/oauth/complete', express.urlencoded({extended:false,limit:'4kb'}), async(req,res)=>{
    res.set('Cache-Control','no-store');
    const token=req.body?.token, binding=cookie(req);
    if(req.headers.origin!==origin)return page(res,'<p>Browser-Herkunft nicht bestätigt. Bitte den ursprünglichen Anmeldetab verwenden.</p>',403);
    if(!binding)return page(res,'<p>Anmelde-Cookie fehlt oder ist abgelaufen. Bitte im selben Browser neu starten und innerhalb von fünf Minuten bestätigen.</p>',403);
    if(!validToken(token))return page(res,'<p>Ungültige Anfrage. Anmeldung in ChatGPT neu starten.</p>',403);
    const code=fresh(), args=[tokenHash(token),tokenHash(binding),admin,origin];
    const row=(await db.query(`SELECT redirect_uri,state,approved FROM mcp_consent WHERE token_hash=$1 AND binding_hash=$2 AND admin_id=$3 AND origin=$4 AND expires_at>now() ${adminCheck}`,args)).rows[0];
    if(!row||!allowedRedirect(row.redirect_uri)) return page(res,'<p>Anmeldung abgelaufen oder nicht erlaubt.</p>',403);
    if(!row.approved) return page(res,`<p>Bestätigung in Telegram fehlt noch.</p><form method="post"><input type="hidden" name="token" value="${safe(token)}"><button>Erneut prüfen</button></form>`);
    const created=await db.query(`WITH consumed AS (
      DELETE FROM mcp_consent WHERE token_hash=$1 AND binding_hash=$2 AND admin_id=$3 AND origin=$4 AND approved AND expires_at>now() ${adminCheck}
      RETURNING client_id,admin_id,origin,redirect_uri,scopes,challenge
    ) INSERT INTO mcp_codes SELECT $5,client_id,admin_id,origin,redirect_uri,scopes,challenge,now()+interval '90 seconds' FROM consumed RETURNING code_hash`,[...args,tokenHash(code)]);
    if(!created.rowCount) return page(res,'<p>Anmeldung bereits abgeschlossen.</p>',403);
    res.clearCookie(cookieName,{httpOnly:true,secure:true,sameSite:'lax',path:'/'});
    const redirect=new URL(row.redirect_uri);
    redirect.searchParams.set('code',code);
    if(row.state) redirect.searchParams.set('state',row.state);
    return res.redirect(303,redirect.href);
  });
  app.use(['/authorize','/token','/register','/revoke'],(req,res,next)=>{res.set('Cache-Control','no-store');next()});
  app.use(mcpAuthRouter({provider,issuerUrl:new URL(origin),resourceServerUrl:new URL(resource),scopesSupported:scopes,resourceName:'FTB Turbo',clientRegistrationOptions:{clientSecretExpirySeconds:0}}));
  return provider;
}
