import { createHash, randomBytes } from 'node:crypto';
import { db } from './db.js';
import { requireThat } from './rules.js';

export const randomToken = () => randomBytes(24).toString('base64url');
export const tokenHash = value => createHash('sha256').update(String(value)).digest('hex');
export const validToken = value => typeof value === 'string' && /^[\w-]{32,64}$/.test(value);
export const consentCode = token => token.slice(-8).toUpperCase();

export async function mcpConsent(token, id, approve = false) {
  requireThat(validToken(token), 'Ungültige MCP-Anmeldung.');
  const params = [tokenHash(token), String(id)];
  const where = `token_hash=$1 AND admin_id=$2 AND expires_at>now() AND NOT approved
    AND EXISTS(SELECT 1 FROM staff WHERE telegram_id=$2 AND role='admin')
    AND EXISTS(SELECT 1 FROM event_control WHERE mode='turbo')`;
  const result = await db.query(approve
    ? 'UPDATE mcp_consent SET approved=true WHERE '+where+' RETURNING origin,redirect_uri,scopes'
    : 'SELECT origin,redirect_uri,scopes FROM mcp_consent WHERE '+where, params);
  requireThat(result.rowCount, 'MCP-Anmeldung abgelaufen, bereits bestätigt oder nicht erlaubt.');
  return {...result.rows[0], code:consentCode(token)};
}

export async function revokeMcp(id) {
  const result = await db.query(`WITH allowed AS (
    SELECT 1 FROM staff WHERE telegram_id=$1 AND role='admin'
    AND EXISTS(SELECT 1 FROM event_control WHERE mode='turbo')
  ), pending AS (DELETE FROM mcp_consent WHERE admin_id=$1 AND EXISTS(SELECT 1 FROM allowed)),
  codes AS (DELETE FROM mcp_codes WHERE admin_id=$1 AND EXISTS(SELECT 1 FROM allowed)),
  grants AS (DELETE FROM mcp_grants WHERE admin_id=$1 AND EXISTS(SELECT 1 FROM allowed))
  SELECT * FROM allowed`, [String(id)]);
  requireThat(result.rowCount, 'Nur Turbo-Administratoren.');
}
