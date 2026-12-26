import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, agent, signup, ORIGIN } from './helpers.js';

const app = await startApp();
test.after(() => app.close());

test('sign up, log out, log in again', async () => {
  const a = agent(app.base);
  const email = 'someone@example.com';
  let r = await a.post('/api/auth/signup', { email, password: 'short' });
  assert.equal(r.status, 400);
  r = await a.post('/api/auth/signup', { email, password: 'a long enough password' });
  assert.equal(r.status, 201);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Lax/);
  r = await a.get('/api/auth/me');
  assert.equal(r.json.user.email, email);

  r = await a.post('/api/auth/signup', { email: 'SOMEONE@example.com', password: 'a long enough password' });
  assert.equal(r.status, 409, 'emails are unique regardless of case');

  await a.post('/api/auth/logout');
  r = await a.get('/api/portfolio');
  assert.equal(r.status, 401);

  r = await a.post('/api/auth/login', { email, password: 'wrong password!!' });
  assert.equal(r.status, 401);
  r = await a.post('/api/auth/login', { email: 'Someone@Example.com', password: 'a long enough password' });
  assert.equal(r.status, 200);
  r = await a.get('/api/portfolio');
  assert.equal(r.status, 200);
});

test('requests from another site are refused', async () => {
  const a = await signup(app.base);
  const r = await a.post('/api/holdings', { name: 'X', value: 1 }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('a new account has an empty portfolio', async () => {
  const a = await signup(app.base);
  const r = await a.get('/api/portfolio');
  assert.equal(r.json.totals.current, 0);
  assert.deepEqual(r.json.classes, []);
  assert.equal(r.json.tickertape, null);
});

test('holdings, goals and steps belong to their owner only', async () => {
  const alice = await signup(app.base);
  const bob = await signup(app.base);
  let r = await alice.post('/api/holdings', { name: 'Gold bond', kind: 'gold', qty: 13, price: 12819, avgCost: 8171.54 });
  assert.equal(r.status, 201);
  const hid = r.json.id;
  r = await alice.post('/api/goals', { name: '1 crore', target: 1e7, targetDate: '2030-12-31', monthly: 100000 });
  const gid = r.json.id;
  r = await alice.post('/api/actions', { text: 'Start SIP' });
  const aid = r.json.id;

  r = await alice.get('/api/portfolio');
  assert.equal(r.json.totals.current, 166647);
  assert.equal(r.json.totals.invested, 106230.02);
  assert.deepEqual(r.json.allocation, [{ key: 'gold', current: 166647 }]);

  r = await bob.get('/api/portfolio');
  assert.equal(r.json.totals.current, 0);
  assert.deepEqual((await bob.get('/api/goals')).json.goals, []);
  assert.deepEqual((await bob.get('/api/actions')).json.actions, []);
  assert.equal((await bob.put('/api/holdings/' + hid, { name: 'mine', value: 1 })).status, 404);
  assert.equal((await bob.del('/api/holdings/' + hid)).status, 404);
  assert.equal((await bob.del('/api/goals/' + gid)).status, 404);
  assert.equal((await bob.patch('/api/actions/' + aid, { done: true })).status, 404);

  r = await alice.patch('/api/actions/' + aid, { done: true });
  assert.equal(r.status, 200);
  assert.equal((await alice.get('/api/actions')).json.actions[0].done, true);
});

test('monthly instalments roll a holding forward', async () => {
  const a = await signup(app.base);
  const asOf = new Date(Date.now() - 95 * 864e5).toISOString().slice(0, 10);
  await a.post('/api/holdings', { name: 'ULIP', value: 20000, invested: 20000, monthly: 5000, asOf, inGoal: false });
  const p = (await a.get('/api/portfolio')).json;
  const h = p.holdings[0];
  assert.ok(h.estMonths >= 2 && h.estMonths <= 4);
  assert.equal(h.value, 20000 + 5000 * h.estMonths);
  assert.equal(p.totals.lockedValue, h.value);
});

test('CSV import reads common column names and can be undone', async () => {
  const a = await signup(app.base);
  const csv = '\uFEFFInstrument,Qty.,Avg. cost,LTP,Type\nNIFTYBEES,10,250,270.5,ETF\nFD Bank,,,,\nSGB,2,5000,7000,Gold\n';
  let r = await a.post('/api/import', { csv, dryRun: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.rowCount, 2);
  assert.equal(r.json.skipped.length, 1);
  r = await a.post('/api/import', { csv, filename: 'zerodha.csv' });
  assert.equal(r.status, 201);
  assert.equal(r.json.imported, 2);
  let p = (await a.get('/api/portfolio')).json;
  assert.equal(p.totals.current, 2705 + 14000);
  assert.equal(p.totals.invested, 2500 + 10000);
  assert.equal(p.holdings.find((h) => h.name === 'SGB').kind, 'gold');

  r = await a.post('/api/import', { csv: 'foo,bar\n1,2\n' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /name/);

  await a.del('/api/imports/' + (await a.get('/api/imports')).json.imports[0].id);
  p = (await a.get('/api/portfolio')).json;
  assert.equal(p.totals.current, 0);
});

test('goal validation', async () => {
  const a = await signup(app.base);
  assert.equal((await a.post('/api/goals', { name: 'x', target: 100, targetDate: '2001-01-01' })).status, 400);
  assert.equal((await a.post('/api/goals', { name: 'x', target: -5, targetDate: '2040-01-01' })).status, 400);
  assert.equal((await a.post('/api/goals', { name: 'x', target: 5e6, targetDate: '2040-01-01', ret: 12 })).status, 201);
});

test('changing the password signs out other devices; deleting the account removes the data', async () => {
  const email = 'mover@example.com';
  const a = agent(app.base);
  await a.post('/api/auth/signup', { email, password: 'first password here' });
  const b = agent(app.base);
  await b.post('/api/auth/login', { email, password: 'first password here' });
  await a.post('/api/holdings', { name: 'Cash', kind: 'cash', value: 5000 });

  let r = await a.post('/api/auth/password', { current: 'nope nope nope', next: 'second password here' });
  assert.equal(r.status, 403);
  r = await a.post('/api/auth/password', { current: 'first password here', next: 'second password here' });
  assert.equal(r.status, 200);
  assert.equal((await b.get('/api/portfolio')).status, 401);
  assert.equal((await a.get('/api/portfolio')).status, 200);

  r = await a.post('/api/auth/delete-account', { password: 'second password here' });
  assert.equal(r.status, 200);
  r = await agent(app.base).post('/api/auth/login', { email, password: 'second password here' });
  assert.equal(r.status, 401);
});

test('pages are served with a strict security policy', async () => {
  const r = await fetch(app.base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  const api = await fetch(app.base + '/api/auth/me', { headers: { Origin: ORIGIN } });
  assert.equal(api.headers.get('cache-control'), 'no-store');
});

test('goals: years or a date, inflation, money set aside, and a monthly split table', async () => {
  const a = await signup(app.base);
  let r = await a.post('/api/goals', { name: 'House', target: 5e6, years: 3, infl: 6, setAside: 800000, ret: 9,
    phases: ['Year 1', 'Years 2–3'], rows: [{ name: 'Flexi cap', amounts: [20000, 25000] }, { name: 'Debt fund', amounts: [5000] }] });
  assert.equal(r.status, 201, r.text);
  const g = (await a.get('/api/goals')).json.goals[0];
  const months = (new Date(g.targetDate).getFullYear() - new Date().getFullYear()) * 12 + new Date(g.targetDate).getMonth() - new Date().getMonth();
  assert.equal(months, 36);
  assert.equal(g.infl, 6);
  assert.equal(g.setAside, 800000);
  assert.deepEqual(g.phases, ['Year 1', 'Years 2–3']);
  assert.deepEqual(g.rows, [{ name: 'Flexi cap', amounts: [20000, 25000] }, { name: 'Debt fund', amounts: [5000, 0] }]);

  r = await a.put('/api/goals/' + g.id, { ...g, setAside: '', rows: [] });
  assert.equal(r.status, 200);
  const g2 = (await a.get('/api/goals')).json.goals[0];
  assert.equal(g2.setAside, null, 'blank means the goal counts all holdings');
  assert.deepEqual(g2.rows, []);

  assert.equal((await a.post('/api/goals', { name: 'x', target: 1 })).status, 400, 'needs a date or years');
  assert.equal((await a.post('/api/goals', { name: 'x', target: 1, years: 2, infl: 50 })).status, 400);
  assert.equal((await a.post('/api/goals', { name: 'x', target: 1, years: 2, setAside: -1 })).status, 400);
});

test('sectors and company sizes include holdings from every source', async () => {
  const a = await signup(app.base);
  await a.post('/api/holdings', { name: 'HDFC Bank', kind: 'equity', value: 3000, sector: 'Financials', cap: 'Large cap' });
  await a.post('/api/holdings', { name: 'Some smallcap', kind: 'equity', value: 1000 });
  await a.post('/api/holdings', { name: 'FD', kind: 'debt', value: 9000, sector: 'Ignored for debt' });
  const p = (await a.get('/api/portfolio')).json;
  assert.deepEqual(p.sectors.map((s) => [s.name, s.value, s.weightPct]), [['Financials', 3000, 75], ['Not classified', 1000, 25]]);
  assert.deepEqual(p.marketCap.map((s) => [s.name, s.value]), [['Large cap', 3000], ['Other', 1000]]);
  assert.equal((await a.post('/api/holdings', { name: 'x', value: 1, cap: 'Giant' })).status, 400);
});

test('only one Tickertape connection per account', async () => {
  const a = await signup(app.base);
  const me = (await a.get('/api/auth/me')).json.user;
  const { db } = await import('../src/db.js');
  db.prepare("INSERT INTO connections (id, user_id, kind, name, url, auth_type, status) VALUES ('tt1', ?, 'tickertape', 'Tickertape', 'https://mcp.tickertape.in/mcp', 'oauth', 'connected')").run(me.id);
  const r = await a.post('/api/connections', { kind: 'tickertape' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /already connected/);
});

test('a CAS statement PDF can be checked, imported and replaced', async () => {
  const { makePdf } = await import('./pdf.js');
  const a = await signup(app.base);
  const pdf = makePdf([
    'P8042-HDFC Liquid Fund - Direct Growth - ISIN: INF179KB1HP9 Registrar : CAMS',
    'Closing Unit Balance: 2.000 NAV on 15-Dec-2026: INR 5,000.00 Total Cost Value: 9,000.00 Market Value on 15-Dec-2026: INR 10,000.00',
  ]).toString('base64');
  let r = await a.post('/api/import-statement', { pdf, dryRun: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.rowCount, 1);
  r = await a.post('/api/import-statement', { pdf, filename: 'cas.pdf' });
  assert.equal(r.status, 201);
  r = await a.post('/api/import-statement', { pdf, filename: 'cas.pdf', replace: r.json.importId });
  assert.equal(r.status, 201);
  const p = (await a.get('/api/portfolio')).json;
  assert.equal(p.holdings.length, 1, 'replacing does not double up');
  assert.equal(p.holdings[0].kind, 'debt');
  assert.equal((await a.post('/api/import-statement', { pdf: Buffer.from('hello').toString('base64') })).status, 400);
});

test('the old planner can be moved into an account', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const email = 'mover2@example.com';
  await agent(app.base).post('/api/auth/signup', { email, password: 'a long enough password' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-planner-'));
  fs.writeFileSync(path.join(dir, 'portfolio.js'), `// old file
window.PORTFOLIO = { asOf: "2026-12-14", totals: { invested: 1, current: 2 },
  otherAssets: [{ name: "Gold bond", short: "Sovereign Gold Bond", kind: "gold", qty: 2, avg: 5000, invested: 10000, price: 7000, priceAsOf: "2026-12-04", value: 14000 },
    { name: "ULIP", short: "ULIP", kind: "equity", inGoal: false, monthly: 5000, invested: 20000, value: 20000, priceAsOf: "2026-12-14" }],
  plan: { name: "1 crore by 2030", target: 10000000, months: 48, monthly: 100000, step: 0, ret: 10, note: "n", phases: ["A", "B"],
    rows: [{ name: "Fund X", amounts: [1, 2] }] },
  morePlans: [{ name: "5 crore by 2036", target: 50000000, months: 120, monthly: 110000, step: 15, ret: 10, includeLocked: true }],
  actions: [{ when: "Today", items: [{ id: "a1", text: "Do this" }, { id: "a2", text: "Then that", detail: "why" }] }] };`);
  fs.writeFileSync(path.join(dir, 'browser.json'), JSON.stringify({ goals: [{ name: 'Car', target: 800000, years: 2, existing: 100000, ret: 8, infl: 5 }], steps: { a1: true } }));
  const run = () => execFileSync(process.execPath, ['scripts/import-old-planner.js', '--email', email, '--file', path.join(dir, 'portfolio.js'), '--browser', path.join(dir, 'browser.json')],
    { env: process.env, encoding: 'utf8' });
  assert.match(run(), /goals: {4}1 crore by 2030; 5 crore by 2036; Car/);
  assert.match(run(), /skipped/, 'a second run adds nothing');

  const a = agent(app.base);
  await a.post('/api/auth/login', { email, password: 'a long enough password' });
  const goals = (await a.get('/api/goals')).json.goals;
  assert.deepEqual(goals.map((g) => [g.name, g.targetDate, g.includeLocked, g.setAside]), [
    ['1 crore by 2030', '2030-12-14', false, null], ['5 crore by 2036', '2036-12-14', true, null], ['Car', goals[2].targetDate, false, 100000]]);
  assert.deepEqual(goals[0].rows, [{ name: 'Fund X', amounts: [1, 2] }]);
  const p = (await a.get('/api/portfolio')).json;
  assert.deepEqual(p.holdings.map((h) => [h.name, h.kind, h.inGoal]).sort(), [['Gold bond', 'gold', true], ['ULIP', 'equity', false]]);
  const steps = (await a.get('/api/actions')).json.actions;
  assert.deepEqual(steps.map((s) => [s.group, s.text, s.done]), [['Today', 'Do this', true], ['Today', 'Then that', false]]);
});
