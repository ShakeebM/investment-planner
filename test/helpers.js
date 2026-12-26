// Test setup: a throwaway database and a server on a random port.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.APP_URL = 'http://planner.test';
process.env.SIGNUPS_PER_HOUR = '1000';
process.env.ALLOW_PRIVATE_MCP = process.env.ALLOW_PRIVATE_MCP ?? '1';

export const ORIGIN = 'http://planner.test';

export async function startApp() {
  const { createApp } = await import('../src/server.js');
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

// A browser-like client that keeps its own session cookie.
export function agent(base) {
  let cookie = '';
  async function call(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { Origin: ORIGIN, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) {
      const [pair] = c.split(';');
      cookie = /=$/.test(pair) ? '' : pair;
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }
  return {
    get: (u, h) => call('GET', u, undefined, h),
    post: (u, b, h) => call('POST', u, b || {}, h),
    put: (u, b) => call('PUT', u, b || {}),
    patch: (u, b) => call('PATCH', u, b || {}),
    del: (u) => call('DELETE', u),
    get cookie() { return cookie; },
  };
}

export async function signup(base, email = `u${Math.random().toString(36).slice(2)}@example.com`) {
  const a = agent(base);
  const r = await a.post('/api/auth/signup', { email, password: 'correct horse battery' });
  if (r.status !== 201) throw new Error('signup failed: ' + r.text);
  return a;
}
