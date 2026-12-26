import express from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { newId, decrypt } from '../crypto.js';
import { bad, notFound, field, HttpError, limiter } from '../http.js';
import { checkUrl, UrlRejected } from '../netguard.js';
import {
  getConnection, startOAuth, finishOAuth, connectionForState, saveBearer, withClient, NeedsSignIn,
} from '../mcp/client.js';
import { ToolRefused, listTools, runTool, guessMapping, applyMapping, validateMapping, findLists } from '../mcp/generic.js';
import { syncConnection } from '../sync.js';

export const connectionsRouter = express.Router();
const MAX_CONNECTIONS = 20;
const remoteLimit = limiter({ max: 60, windowMs: 10 * 60_000 });

const view = (c) => ({
  id: c.id, kind: c.kind, name: c.name, url: c.url, authType: c.auth_type, status: c.status,
  syncedAt: c.synced_at, error: c.last_error, createdAt: c.created_at,
  mapping: c.mapping ? JSON.parse(c.mapping) : null,
  warnings: snapshotWarnings(c),
});
function snapshotWarnings(c) {
  try { return decrypt(c.snapshot_enc)?.warnings || []; } catch { return []; }
}

function own(req) {
  const c = getConnection(req.user.id, req.params.id);
  if (!c) throw notFound('Connection not found.');
  return c;
}
function throttle(req) {
  if (!remoteLimit(req.user.id)) throw new HttpError(429, 'Too many requests to connected servers. Wait a few minutes.');
}
// Turns errors from someone else's server into a short message for the user.
function remoteError(e) {
  if (e instanceof HttpError) return e;
  // 409, not 401: the user is logged in here; it is the connected server that refused.
  if (e instanceof NeedsSignIn) return new HttpError(409, 'The server refused the sign-in or token. ' + e.message);
  if (e instanceof UrlRejected || e instanceof ToolRefused) return bad(e.message);
  return new HttpError(502, 'The server said: ' + String(e?.message || e).slice(0, 300));
}

connectionsRouter.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY created_at').all(req.user.id);
  res.json({ connections: rows.map(view) });
});

// Body: { kind: 'tickertape' } or { kind: 'mcp', name, url, authType: 'oauth'|'bearer'|'none', token? }
connectionsRouter.post('/', async (req, res) => {
  throttle(req);
  const count = db.prepare('SELECT COUNT(*) n FROM connections WHERE user_id = ?').get(req.user.id).n;
  if (count >= MAX_CONNECTIONS) throw bad(`You can have up to ${MAX_CONNECTIONS} connections.`);
  const kind = field.oneOf(req.body?.kind, 'Kind', ['tickertape', 'mcp'], 'mcp');
  let name, url, authType, token = null;
  if (kind === 'tickertape') {
    const existing = db.prepare("SELECT id, status FROM connections WHERE user_id = ? AND kind = 'tickertape'").get(req.user.id);
    if (existing) {
      throw bad(existing.status === 'connected'
        ? 'Tickertape is already connected. Remove it first to connect a different Tickertape account.'
        : 'Tickertape is already added: use "Sign in" on it to finish connecting.');
    }
    name = 'Tickertape'; url = config.tickertapeUrl; authType = 'oauth';
  } else {
    name = field.str(req.body?.name, 'Name', { max: 60, required: true });
    try { url = checkUrl(field.str(req.body?.url, 'Server URL', { max: 500, required: true })).toString(); }
    catch (e) { throw remoteError(e); }
    authType = field.oneOf(req.body?.authType, 'Sign-in method', ['oauth', 'bearer', 'none'], 'oauth');
    if (authType === 'bearer') token = field.str(req.body?.token, 'Token', { max: 4000, required: true });
  }
  const id = newId();
  db.prepare('INSERT INTO connections (id, user_id, kind, name, url, auth_type) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, req.user.id, kind, name, url, authType);
  if (token) saveBearer(id, token);
  const conn = getConnection(req.user.id, id);

  try {
    if (authType === 'oauth') {
      const authorizeUrl = await startOAuth(conn);
      if (authorizeUrl) return res.status(201).json({ connection: view(getConnection(req.user.id, id)), authorizeUrl });
    }
    // Token or no sign-in: check the server answers before keeping it.
    await withClient(conn, (c) => c.listTools());
    db.prepare("UPDATE connections SET status = 'connected', last_error = NULL WHERE id = ?").run(id);
  } catch (e) {
    db.prepare('DELETE FROM connections WHERE id = ?').run(id);
    throw remoteError(e);
  }
  if (kind === 'tickertape') await syncConnection(getConnection(req.user.id, id));
  res.status(201).json({ connection: view(getConnection(req.user.id, id)) });
});

// Starts sign-in again for a connection whose tokens expired or were revoked.
connectionsRouter.post('/:id/reconnect', async (req, res) => {
  throttle(req);
  const conn = own(req);
  if (conn.auth_type === 'bearer') {
    saveBearer(conn.id, field.str(req.body?.token, 'Token', { max: 4000, required: true }));
    db.prepare("UPDATE connections SET status = 'connected', last_error = NULL WHERE id = ?").run(conn.id);
    return res.json({ connection: view(own(req)) });
  }
  if (conn.auth_type !== 'oauth') throw bad('This connection has no sign-in.');
  try {
    const authorizeUrl = await startOAuth(conn);
    res.json({ connection: view(own(req)), authorizeUrl });
  } catch (e) { throw remoteError(e); }
});

connectionsRouter.post('/:id/sync', async (req, res) => {
  throttle(req);
  const result = await syncConnection(own(req));
  res.json({ ...result, connection: view(own(req)) });
});

connectionsRouter.patch('/:id', (req, res) => {
  const conn = own(req);
  const name = field.str(req.body?.name, 'Name', { max: 60, required: true });
  db.prepare('UPDATE connections SET name = ? WHERE id = ?').run(name, conn.id);
  res.json({ connection: view(own(req)) });
});

connectionsRouter.delete('/:id', (req, res) => {
  const conn = own(req);
  db.prepare('DELETE FROM connections WHERE id = ?').run(conn.id);
  res.json({ ok: true });
});

// ----- Setting up another MCP server: pick the tool that lists holdings -----

connectionsRouter.get('/:id/tools', async (req, res) => {
  throttle(req);
  const conn = own(req);
  if (conn.kind !== 'mcp') throw bad('Tickertape is set up automatically.');
  try { res.json({ tools: await withClient(conn, listTools) }); }
  catch (e) { throw remoteError(e); }
});

// Runs a tool once and shows what came back, with a suggested mapping. Nothing is saved.
connectionsRouter.post('/:id/preview', async (req, res) => {
  throttle(req);
  const conn = own(req);
  if (conn.kind !== 'mcp') throw bad('Tickertape is set up automatically.');
  const tool = field.str(req.body?.tool, 'Tool', { max: 200, required: true });
  const args = req.body?.args && typeof req.body.args === 'object' && !Array.isArray(req.body.args) ? req.body.args : {};
  let result;
  try { result = await withClient(conn, async (c) => runTool(c, await listTools(c), tool, args)); }
  catch (e) { throw remoteError(e); }
  const { mapping, lists } = guessMapping(result);
  let rows = [];
  let mappingError = null;
  const use = req.body?.mapping ? { ...mapping, ...req.body.mapping } : mapping;
  try { rows = applyMapping(result, use); } catch (e) { mappingError = e.message; }
  const raw = JSON.stringify(result, null, 2);
  res.json({
    suggested: { ...mapping, tool, args }, lists: lists.length ? lists : findLists(result),
    rows: rows.slice(0, 50), rowCount: rows.length, mappingError,
    raw: raw.length > 6000 ? raw.slice(0, 6000) + '\n…' : raw,
  });
});

connectionsRouter.put('/:id/mapping', async (req, res) => {
  const conn = own(req);
  if (conn.kind !== 'mcp') throw bad('Tickertape is set up automatically.');
  let mapping;
  try { mapping = validateMapping(req.body?.mapping); } catch (e) { throw bad(e.message); }
  db.prepare('UPDATE connections SET mapping = ? WHERE id = ?').run(JSON.stringify(mapping), conn.id);
  const result = await syncConnection(own(req));
  res.json({ ...result, connection: view(own(req)) });
});

// The sign-in page sends the browser back here: GET /oauth/callback?code=…&state=…
export async function oauthCallback(req, res) {
  const back = (q) => res.redirect(303, '/#/connections?' + new URLSearchParams(q));
  if (!req.user) return back({ error: 'Log in first, then connect again.' });
  const conn = connectionForState(req.user.id, req.query.state);
  if (!conn) return back({ error: 'That sign-in link has expired. Start connecting again.' });
  if (req.query.error) {
    db.prepare("UPDATE connections SET oauth_state_hash = NULL, last_error = ? WHERE id = ?")
      .run(String(req.query.error_description || req.query.error).slice(0, 200), conn.id);
    return back({ error: 'Sign-in was cancelled or refused.', id: conn.id });
  }
  try {
    await finishOAuth(conn, String(req.query.code || ''));
  } catch (e) {
    db.prepare('UPDATE connections SET oauth_state_hash = NULL, last_error = ? WHERE id = ?').run(String(e.message).slice(0, 300), conn.id);
    return back({ error: 'Sign-in failed: ' + String(e.message).slice(0, 160), id: conn.id });
  }
  const fresh = getConnection(req.user.id, conn.id);
  if (fresh.kind === 'tickertape') await syncConnection(fresh);
  back({ connected: conn.id });
}
