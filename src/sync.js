import { db } from './db.js';
import { encrypt } from './crypto.js';
import { withClient, NeedsSignIn } from './mcp/client.js';
import { syncTickertape } from './mcp/tickertape.js';
import { syncGeneric, validateMapping } from './mcp/generic.js';

const running = new Map();

// Fetches fresh data for one connection and stores it encrypted. One sync per connection at a time.
export function syncConnection(conn) {
  if (running.has(conn.id)) return running.get(conn.id);
  const p = (async () => {
    try {
      let snapshot;
      if (conn.kind === 'tickertape') {
        snapshot = await withClient(conn, syncTickertape);
      } else {
        if (!conn.mapping) throw new Error('Choose which tool lists your holdings first.');
        const mapping = validateMapping(JSON.parse(conn.mapping));
        snapshot = await withClient(conn, (c) => syncGeneric(c, mapping));
      }
      db.prepare("UPDATE connections SET snapshot_enc = ?, synced_at = ?, status = 'connected', last_error = NULL WHERE id = ?")
        .run(encrypt(snapshot), snapshot.fetchedAt, conn.id);
      return { ok: true, warnings: snapshot.warnings || [] };
    } catch (e) {
      const needs = e instanceof NeedsSignIn;
      const msg = needs ? e.message : String(e?.message || e).slice(0, 300);
      db.prepare('UPDATE connections SET status = ?, last_error = ? WHERE id = ?')
        .run(needs ? 'needs_signin' : conn.status === 'pending' ? 'pending' : 'error', msg, conn.id);
      return { ok: false, error: msg, needsSignIn: needs };
    } finally {
      running.delete(conn.id);
    }
  })();
  running.set(conn.id, p);
  return p;
}
