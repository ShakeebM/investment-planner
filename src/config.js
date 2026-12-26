// Settings come from environment variables. Only APP_URL and APP_SECRET matter in production.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

const port = Number(env.PORT || 8780);
const appUrl = (env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, '');
const production = env.NODE_ENV === 'production';
const dataDir = path.resolve(env.DATA_DIR || path.join(ROOT, 'var'));

// APP_SECRET encrypts stored sign-in tokens and holdings snapshots. Losing it means every
// connection has to be signed in again; leaking it exposes those tokens.
function loadSecret() {
  if (env.APP_SECRET) {
    if (env.APP_SECRET.length < 32) throw new Error('APP_SECRET must be at least 32 characters.');
    return env.APP_SECRET;
  }
  if (production) throw new Error('APP_SECRET is required when NODE_ENV=production.');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('base64url'), { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

export const config = {
  root: ROOT,
  port,
  host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'),
  appUrl,
  secureCookies: appUrl.startsWith('https://'),
  production,
  dataDir,
  dbFile: env.DB_FILE || path.join(dataDir, 'app.db'),
  secret: loadSecret(),
  // Lets MCP servers on this machine or the local network be added. Never set it on a public server:
  // it would let any user make the server call internal addresses.
  allowPrivateMcp: env.ALLOW_PRIVATE_MCP === '1',
  // Signing up can be closed once the people who should use the app have accounts.
  signupOpen: env.SIGNUP_OPEN !== '0',
  trustProxy: env.TRUST_PROXY === '1',
  // Sign-ups allowed per IP address per hour.
  signupsPerHour: Number(env.SIGNUPS_PER_HOUR || 5),
  tickertapeUrl: env.TICKERTAPE_MCP_URL || 'https://mcp.tickertape.in/mcp',
  // Read-only access. "trade" is never requested.
  tickertapeScope: 'market_data portfolio',
};
