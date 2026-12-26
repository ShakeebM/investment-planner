#!/usr/bin/env node
// Copies the old single-user planner into one account of this app.
//
//   node scripts/import-old-planner.js --email you@example.com --file ../data/portfolio.js [--browser planner-browser-data.json]
//
// From data/portfolio.js: the goal plans (plan, morePlans) with their "each month into" tables, the holdings
// Tickertape cannot see (otherAssets), and the "Next steps" checklist. Tickertape figures are not copied:
// connect Tickertape in the app instead.
// From --browser (the old planner's "Export browser data" button): goals added on its Goals card, and which
// steps were ticked.
// Items whose name already exists in the account are skipped, so running it twice adds nothing twice.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { db, tx } from '../src/db.js';
import { newId } from '../src/crypto.js';
import { readGoal, insertGoal, readHolding, insertHolding } from '../src/routes/data.js';

const { values: opt } = parseArgs({ options: { email: { type: 'string' }, file: { type: 'string' }, browser: { type: 'string' } } });
if (!opt.email || !opt.file) {
  console.error('Usage: node scripts/import-old-planner.js --email you@example.com --file ../data/portfolio.js [--browser planner-browser-data.json]');
  process.exit(2);
}

// The old file is a script that sets window.PORTFOLIO. It runs with nothing else in reach and a time limit.
function loadOldPlanner(file) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { timeout: 1000, filename: path.basename(file) });
  if (!sandbox.window.PORTFOLIO) throw new Error(`${file} does not set window.PORTFOLIO.`);
  return JSON.parse(JSON.stringify(sandbox.window.PORTFOLIO));
}

const user = db.prepare('SELECT id FROM users WHERE email = ?').get(opt.email.trim().toLowerCase());
if (!user) { console.error(`No account with the email ${opt.email}. Sign up in the app first.`); process.exit(1); }
const P = loadOldPlanner(opt.file);
const browser = opt.browser ? JSON.parse(fs.readFileSync(opt.browser, 'utf8')) : {};
const ticked = browser.steps || {};

const have = (table, col, value) => !!db.prepare(`SELECT 1 FROM ${table} WHERE user_id = ? AND ${col} = ?`).get(user.id, value);
const addMonths = (iso, n) => { const d = new Date(iso); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 10); };
const report = { goals: [], holdings: [], steps: 0, skipped: [] };

tx(() => {
  // Goal plans: months are counted from the snapshot date the plan was written on.
  for (const plan of [P.plan, ...(P.morePlans || [])].filter(Boolean)) {
    if (have('goals', 'name', plan.name)) { report.skipped.push(`goal "${plan.name}" (already there)`); continue; }
    const phases = plan.rows?.length ? plan.phases || [] : [];
    insertGoal(user.id, readGoal({
      name: plan.name, target: plan.target, targetDate: addMonths(P.asOf, plan.months),
      monthly: plan.monthly, step: plan.step || 0, ret: plan.ret || 10, includeLocked: !!plan.includeLocked,
      note: plan.note, phases, rows: (plan.rows || []).map((r) => ({ name: r.name, amounts: r.amounts })),
    }));
    report.goals.push(plan.name);
  }
  // Goals from the old Goals card (saved in the browser): target in today's money, years away, money set aside.
  for (const g of browser.goals || []) {
    if (have('goals', 'name', g.name)) { report.skipped.push(`goal "${g.name}" (already there)`); continue; }
    insertGoal(user.id, readGoal({ name: g.name, target: g.target, years: g.years, setAside: g.existing, ret: g.ret, infl: g.infl }));
    report.goals.push(g.name);
  }
  for (const a of P.otherAssets || []) {
    if (have('holdings', 'name', a.name)) { report.skipped.push(`holding "${a.name}" (already there)`); continue; }
    insertHolding(user.id, 'manual', readHolding({
      name: a.name, ticker: a.ticker, kind: a.kind || 'gold', group: a.short, qty: a.qty, avgCost: a.avg, price: a.price,
      value: a.value, invested: a.invested, monthly: a.monthly, asOf: a.priceAsOf, inGoal: a.inGoal !== false,
    }));
    report.holdings.push(a.name);
  }
  let pos = db.prepare('SELECT COALESCE(MAX(position), 0) p FROM actions WHERE user_id = ?').get(user.id).p;
  for (const group of P.actions || []) {
    for (const it of group.items || []) {
      if (have('actions', 'text', it.text)) continue;
      db.prepare('INSERT INTO actions (id, user_id, grp, text, detail, done, position) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(newId(), user.id, String(group.when || '').slice(0, 80), String(it.text).slice(0, 300),
          it.detail ? String(it.detail).slice(0, 500) : null, ticked[it.id] ? 1 : 0, ++pos);
      report.steps++;
    }
  }
});

console.log(`Imported into ${opt.email}:`);
console.log(`  goals:    ${report.goals.join('; ') || 'none'}`);
console.log(`  holdings: ${report.holdings.join('; ') || 'none'}`);
console.log(`  steps:    ${report.steps}`);
if (report.skipped.length) console.log(`  skipped:  ${report.skipped.join('; ')}`);
