// Connects to one user's MCP server (Tickertape or any other) with that user's own credentials.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { db } from '../db.js';
import { config } from '../config.js';
import { encrypt, decrypt, randomToken, sha256 } from '../crypto.js';
import { safeFetch } from '../netguard.js';

export const REDIRECT_PATH = '/oauth/callback';
const redirectUrl = () => config.appUrl + REDIRECT_PATH;

export class NeedsSignIn extends Error {
  constructor(message = 'This connection needs to be signed in again.') { super(message); }
}

export function getConnection(userId, id) {
  return db.prepare('SELECT * FROM connections WHERE id = ? AND user_id = ?').get(id, userId);
}

function readSecret(conn) { return decrypt(conn.secret_enc) || {}; }

function writeSecret(id, patch) {
  const row = db.prepare('SELECT secret_enc FROM connections WHERE id = ?').get(id);
  const next = { ...(decrypt(row?.secret_enc) || {}), ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  db.prepare('UPDATE connections SET secret_enc = ? WHERE id = ?').run(encrypt(next), id);
  return next;
}

export function scopeFor(conn) { return conn.kind === 'tickertape' ? config.tickertapeScope : undefined; }

// Stores everything the OAuth flow needs in the connection's encrypted secret.
// interactive: false (background sync) turns "please sign in again" into NeedsSignIn instead of a redirect.
class StoredProvider {
  constructor(conn, { interactive }) {
    this.conn = conn; this.interactive = interactive; this.authorizationUrl = null;
  }
  get redirectUrl() { return redirectUrl(); }
  get clientMetadata() {
    return {
      client_name: 'Investment Planner',
      redirect_uris: [redirectUrl()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(scopeFor(this.conn) ? { scope: scopeFor(this.conn) } : {}),
    };
  }
  async state() {
    const s = randomToken(24);
    db.prepare('UPDATE connections SET oauth_state_hash = ? WHERE id = ?').run(sha256(s), this.conn.id);
    return s;
  }
  clientInformation() { return readSecret(this.reload()).client; }
  saveClientInformation(client) { writeSecret(this.conn.id, { client }); }
  tokens() { return readSecret(this.reload()).tokens; }
  saveTokens(tokens) { writeSecret(this.conn.id, { tokens, tokensSavedAt: Date.now() }); }
  saveCodeVerifier(v) { writeSecret(this.conn.id, { verifier: v }); }
  codeVerifier() {
    const v = readSecret(this.reload()).verifier;
    if (!v) throw new Error('Sign-in expired. Start connecting again.');
    return v;
  }
  saveDiscoveryState(d) { writeSecret(this.conn.id, { discovery: d }); }
  discoveryState() { return readSecret(this.reload()).discovery; }
  invalidateCredentials(scope) {
    const patch = {};
    if (scope === 'all' || scope === 'client') patch.client = undefined;
    if (scope === 'all' || scope === 'tokens') patch.tokens = undefined;
    if (scope === 'all' || scope === 'verifier') patch.verifier = undefined;
    if (scope === 'all' || scope === 'discovery') patch.discovery = undefined;
    writeSecret(this.conn.id, patch);
  }
  redirectToAuthorization(url) {
    if (!this.interactive) throw new NeedsSignIn();
    this.authorizationUrl = url;
  }
  reload() { return db.prepare('SELECT * FROM connections WHERE id = ?').get(this.conn.id) || this.conn; }
}

// Step 1 of OAuth: returns the URL to send the user to, or null when already signed in.
export async function startOAuth(conn) {
  const provider = new StoredProvider(conn, { interactive: true });
  const result = await auth(provider, { serverUrl: conn.url, scope: scopeFor(conn), fetchFn: safeFetch });
  if (result === 'AUTHORIZED') return null;
  if (!provider.authorizationUrl) throw new Error('The server did not offer a sign-in page.');
  return provider.authorizationUrl.toString();
}

// Step 2 of OAuth: the provider sent the user back with ?code&state.
export function connectionForState(userId, state) {
  if (!state) return null;
  return db.prepare('SELECT * FROM connections WHERE oauth_state_hash = ? AND user_id = ?').get(sha256(String(state)), userId);
}

export async function finishOAuth(conn, code) {
  const provider = new StoredProvider(conn, { interactive: false });
  const result = await auth(provider, { serverUrl: conn.url, authorizationCode: code, scope: scopeFor(conn), fetchFn: safeFetch });
  writeSecret(conn.id, { verifier: undefined });
  db.prepare("UPDATE connections SET oauth_state_hash = NULL, status = 'connected', last_error = NULL WHERE id = ?").run(conn.id);
  return result;
}

export function saveBearer(id, token) { writeSecret(id, { bearer: token || undefined }); }

// Opens an MCP session, runs fn(client), and always closes it.
export async function withClient(conn, fn) {
  const opts = { fetch: safeFetch };
  if (conn.auth_type === 'oauth') opts.authProvider = new StoredProvider(conn, { interactive: false });
  if (conn.auth_type === 'bearer') {
    const { bearer } = readSecret(conn);
    if (bearer) opts.requestInit = { headers: { Authorization: 'Bearer ' + bearer } };
  }
  const transport = new StreamableHTTPClientTransport(new URL(conn.url), opts);
  const client = new Client({ name: 'investment-planner', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    return await fn(client);
  } catch (e) {
    if (e instanceof UnauthorizedError || /\b401\b|unauthori[sz]ed/i.test(e?.message || '')) throw new NeedsSignIn();
    throw e;
  } finally {
    await client.close().catch(() => {});
  }
}

// The JSON a tool returned: structuredContent if given, else its text blocks parsed as JSON.
export function payloadOf(result) {
  if (result?.isError) {
    const msg = (result.content || []).map((c) => c.text).filter(Boolean).join(' ').slice(0, 300);
    throw new Error(msg || 'The tool reported an error.');
  }
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const texts = (result?.content || []).filter((c) => c.type === 'text').map((c) => c.text);
  const parsed = texts.map((t) => { try { return JSON.parse(t); } catch { return t; } });
  return parsed.length === 1 ? parsed[0] : parsed;
}

export async function callJson(client, name, args = {}) {
  return payloadOf(await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 }));
}
