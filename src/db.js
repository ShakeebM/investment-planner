import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
try { fs.chmodSync(config.dbFile, 0o600); } catch {}

// Each entry runs once, in order. Append new ones; never edit a shipped one.
const MIGRATIONS = [
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     pass_hash TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE TABLE sessions (
     id_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at INTEGER NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX sessions_user ON sessions(user_id);

   -- A data source signed in by one user: Tickertape or any other MCP server.
   -- secret_enc holds tokens, client registration and PKCE state, encrypted.
   CREATE TABLE connections (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('tickertape', 'mcp')),
     name TEXT NOT NULL,
     url TEXT NOT NULL,
     auth_type TEXT NOT NULL CHECK (auth_type IN ('oauth', 'bearer', 'none')),
     status TEXT NOT NULL DEFAULT 'pending',
     secret_enc TEXT,
     oauth_state_hash TEXT,
     mapping TEXT,
     snapshot_enc TEXT,
     synced_at TEXT,
     last_error TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX connections_user ON connections(user_id);
   CREATE UNIQUE INDEX connections_state ON connections(oauth_state_hash) WHERE oauth_state_hash IS NOT NULL;

   -- Holdings typed in by hand or imported from a CSV file.
   CREATE TABLE holdings (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     source TEXT NOT NULL CHECK (source IN ('manual', 'csv')),
     import_id TEXT,
     name TEXT NOT NULL,
     ticker TEXT,
     kind TEXT NOT NULL DEFAULT 'equity',
     grp TEXT,
     qty REAL,
     avg_cost REAL,
     price REAL,
     invested REAL,
     value REAL NOT NULL,
     monthly REAL,
     as_of TEXT,
     in_goal INTEGER NOT NULL DEFAULT 1,
     notes TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX holdings_user ON holdings(user_id);

   CREATE TABLE imports (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     filename TEXT,
     row_count INTEGER NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );

   -- A savings target: reach target by target_date, putting in monthly (raised by step % each year).
   CREATE TABLE goals (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     target REAL NOT NULL,
     target_date TEXT NOT NULL,
     monthly REAL NOT NULL DEFAULT 0,
     step REAL NOT NULL DEFAULT 0,
     ret REAL NOT NULL DEFAULT 10,
     include_locked INTEGER NOT NULL DEFAULT 0,
     note TEXT,
     position INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX goals_user ON goals(user_id);

   -- The "Next steps" checklist.
   CREATE TABLE actions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     grp TEXT NOT NULL DEFAULT '',
     text TEXT NOT NULL,
     detail TEXT,
     done INTEGER NOT NULL DEFAULT 0,
     position INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   );
   CREATE INDEX actions_user ON actions(user_id);`,

  // Goals: inflation, money set aside from current holdings (NULL = whole portfolio), and the
  // "each month into" table (phases = column names, rows = [{name, amounts[]}]), both JSON.
  // Holdings: sector and company size, so they count in the dashboard's breakdowns.
  `ALTER TABLE goals ADD COLUMN infl REAL NOT NULL DEFAULT 0;
   ALTER TABLE goals ADD COLUMN set_aside REAL;
   ALTER TABLE goals ADD COLUMN phases TEXT;
   ALTER TABLE goals ADD COLUMN plan_rows TEXT;
   ALTER TABLE holdings ADD COLUMN sector TEXT;
   ALTER TABLE holdings ADD COLUMN cap TEXT;`,
];

db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
const current = db.prepare('SELECT v FROM schema_version').get()?.v ?? 0;
if (!current) db.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
for (let i = current; i < MIGRATIONS.length; i++) {
  db.exec('BEGIN');
  try {
    db.exec(MIGRATIONS[i]);
    db.prepare('UPDATE schema_version SET v = ?').run(i + 1);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
