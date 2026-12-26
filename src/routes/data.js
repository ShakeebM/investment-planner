import express from 'express';
import { parse } from 'csv-parse/sync';
import { db, tx } from '../db.js';
import { newId } from '../crypto.js';
import { bad, notFound, field } from '../http.js';
import { buildPortfolio } from '../portfolio.js';
import { KINDS, kindFromText } from '../kinds.js';
import { readCasPdf, StatementError } from '../cas.js';

export const dataRouter = express.Router();
const MAX_HOLDINGS = 2000;

dataRouter.get('/portfolio', (req, res) => {
  res.json(buildPortfolio(req.user.id));
});

// ----- Holdings typed in by hand -----

export function readHolding(b) {
  const qty = field.num(b.qty, 'Quantity', { min: 0 });
  const price = field.num(b.price, 'Price', { min: 0 });
  let value = field.num(b.value, 'Current value', { min: 0 });
  if (value == null && qty != null && price != null) value = qty * price;
  if (value == null) throw bad('Enter the current value, or a quantity and a price.');
  const avg = field.num(b.avgCost, 'Average cost', { min: 0 });
  let invested = field.num(b.invested, 'Amount invested', { min: 0 });
  if (invested == null && qty != null && avg != null) invested = qty * avg;
  return {
    name: field.str(b.name, 'Name', { max: 200, required: true }),
    ticker: field.str(b.ticker, 'Ticker', { max: 40 }),
    kind: field.oneOf(b.kind, 'Type', KINDS, 'equity'),
    grp: field.str(b.group, 'Group', { max: 60 }),
    sector: field.str(b.sector, 'Sector', { max: 80 }),
    cap: field.oneOf(b.cap || null, 'Company size', ['Large cap', 'Mid cap', 'Small cap'], null),
    qty, avg_cost: avg, price, invested, value,
    monthly: field.num(b.monthly, 'Monthly amount', { min: 0 }),
    as_of: field.date(b.asOf, 'Value as of') || new Date().toISOString().slice(0, 10),
    in_goal: b.inGoal === undefined ? 1 : field.bool(b.inGoal) ? 1 : 0,
    notes: field.str(b.notes, 'Notes', { max: 500 }),
  };
}

const COLS = ['name', 'ticker', 'kind', 'grp', 'sector', 'cap', 'qty', 'avg_cost', 'price', 'invested', 'value', 'monthly', 'as_of', 'in_goal', 'notes'];
export function insertHolding(userId, source, h, importId = null) {
  const id = newId();
  db.prepare(`INSERT INTO holdings (id, user_id, source, import_id, ${COLS.join(', ')})
              VALUES (?, ?, ?, ?, ${COLS.map(() => '?').join(', ')})`)
    .run(id, userId, source, importId, ...COLS.map((c) => h[c] ?? null));
  return id;
}
function checkRoom(userId, adding) {
  const n = db.prepare('SELECT COUNT(*) n FROM holdings WHERE user_id = ?').get(userId).n;
  if (n + adding > MAX_HOLDINGS) throw bad(`You can keep up to ${MAX_HOLDINGS} holdings.`);
}

dataRouter.post('/holdings', (req, res) => {
  checkRoom(req.user.id, 1);
  const id = insertHolding(req.user.id, 'manual', readHolding(req.body || {}));
  res.status(201).json({ id });
});

dataRouter.put('/holdings/:id', (req, res) => {
  const h = readHolding(req.body || {});
  const r = db.prepare(`UPDATE holdings SET ${COLS.map((c) => c + ' = ?').join(', ')}, updated_at = datetime('now')
                        WHERE id = ? AND user_id = ?`).run(...COLS.map((c) => h[c] ?? null), req.params.id, req.user.id);
  if (!r.changes) throw notFound('Holding not found.');
  res.json({ ok: true });
});

dataRouter.delete('/holdings/:id', (req, res) => {
  const r = db.prepare('DELETE FROM holdings WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) throw notFound('Holding not found.');
  res.json({ ok: true });
});

// ----- CSV import -----
// Columns are matched by name, so most broker exports work after renaming a header or two.
const HEADERS = {
  name: /^(name|instrument|scheme|scheme name|security|stock|fund|holding|description)$/i,
  ticker: /^(ticker|symbol|trading ?symbol|isin|code)$/i,
  kind: /^(type|kind|asset ?class|category)$/i,
  group: /^(group)$/i,
  sector: /^(sector|industry)$/i,
  cap: /^(cap|market ?cap|company ?size|size)$/i,
  qty: /^(qty|quantity|units|shares|balance units|qty\.?)$/i,
  avgCost: /^(avg\.? ?cost|average ?cost|avg\.? ?price|average ?price|buy ?price)$/i,
  price: /^(price|ltp|nav|current ?price|last ?price|market ?price)$/i,
  invested: /^(invested|invested ?value|cost ?value|amount ?invested|cost|investment)$/i,
  value: /^(value|current ?value|market ?value|cur\.? ?val|present ?value|valuation)$/i,
  asOf: /^(as ?of|date|value ?date|nav ?date)$/i,
};
const CAP_WORDS = (s) => { const t = String(s || '').toLowerCase(); return /large|mega/.test(t) ? 'Large cap' : /mid/.test(t) ? 'Mid cap' : /small|micro/.test(t) ? 'Small cap' : null; };

export function parseHoldingsCsv(text) {
  const records = parse(text, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true, to: 5001 });
  if (records.length < 2) throw bad('The file needs a header row and at least one holding.');
  const header = records[0].map((h) => String(h).trim());
  const col = {};
  for (const [key, re] of Object.entries(HEADERS)) {
    const i = header.findIndex((h) => re.test(h));
    if (i >= 0) col[key] = i;
  }
  if (col.name == null) throw bad('No "name" column found. Rename the column with the holding names to "name".');
  if (col.value == null && !(col.qty != null && col.price != null)) {
    throw bad('Add a "value" column, or both "quantity" and "price" columns.');
  }
  const rows = [], skipped = [];
  for (let i = 1; i < records.length; i++) {
    const r = records[i];
    const get = (k) => (col[k] == null ? undefined : r[col[k]]);
    if (!get('name')) continue;
    try {
      const h = readHolding({
        name: get('name'), ticker: get('ticker'), kind: kindFromText(get('kind'), 'equity'), group: get('group'),
        sector: get('sector'), cap: CAP_WORDS(get('cap')),
        qty: get('qty'), avgCost: get('avgCost'), price: get('price'), invested: get('invested'), value: get('value'),
        asOf: /^\d{4}-\d{2}-\d{2}$/.test(get('asOf') || '') ? get('asOf') : undefined,
      });
      rows.push(h);
    } catch (e) { skipped.push({ line: i + 1, reason: e.message }); }
  }
  return { rows, skipped, columns: Object.fromEntries(Object.entries(col).map(([k, i]) => [k, header[i]])) };
}

function saveImport(userId, filename, rows, replace) {
  const importId = newId();
  tx(() => {
    if (replace) db.prepare('DELETE FROM holdings WHERE user_id = ? AND import_id = ?').run(userId, replace);
    checkRoom(userId, rows.length);
    db.prepare('INSERT INTO imports (id, user_id, filename, row_count) VALUES (?, ?, ?, ?)').run(importId, userId, filename, rows.length);
    if (replace) db.prepare('DELETE FROM imports WHERE id = ? AND user_id = ?').run(replace, userId);
    for (const h of rows) insertHolding(userId, 'csv', h, importId);
  });
  return importId;
}

// Body: { filename, csv, replace?: importId, dryRun?: boolean }
dataRouter.post('/import', (req, res) => {
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || !csv.trim()) throw bad('The file is empty.');
  const parsed = parseHoldingsCsv(csv);
  if (req.body?.dryRun) return res.json({ ...parsed, rows: parsed.rows.slice(0, 100), rowCount: parsed.rows.length });
  if (!parsed.rows.length) throw bad('No holdings could be read from the file.');
  const filename = field.str(req.body?.filename, 'File name', { max: 200 }) || 'upload.csv';
  const importId = saveImport(req.user.id, filename, parsed.rows, req.body?.replace ? String(req.body.replace) : null);
  res.status(201).json({ importId, imported: parsed.rows.length, skipped: parsed.skipped, columns: parsed.columns });
});

// A CAMS/KFintech CAS PDF. Body: { pdf: base64, password?, filename, replace?, dryRun? }
// The file and password are used once to read the balances and are not stored.
dataRouter.post('/import-statement', async (req, res) => {
  const b64 = req.body?.pdf;
  if (typeof b64 !== 'string' || !b64) throw bad('Choose a PDF statement.');
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > 8e6) throw bad('That file is over 8 MB.');
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw bad('That file is not a PDF.');
  let found;
  try { found = await readCasPdf(bytes, typeof req.body?.password === 'string' ? req.body.password : ''); }
  catch (e) { if (e instanceof StatementError) throw bad(e.message); throw e; }
  const rows = [], skipped = [];
  for (const r of found) {
    try { rows.push(readHolding({ ...r, avgCost: undefined })); } catch (e) { skipped.push({ line: r.name, reason: e.message }); }
  }
  if (req.body?.dryRun) return res.json({ rows, rowCount: rows.length, skipped, columns: {} });
  if (!rows.length) throw bad('No holdings could be read from the statement.');
  const filename = field.str(req.body?.filename, 'File name', { max: 200 }) || 'statement.pdf';
  const importId = saveImport(req.user.id, filename, rows, req.body?.replace ? String(req.body.replace) : null);
  res.status(201).json({ importId, imported: rows.length, skipped });
});

dataRouter.get('/imports', (req, res) => {
  res.json({ imports: db.prepare('SELECT id, filename, row_count rowCount, created_at createdAt FROM imports WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id) });
});

dataRouter.delete('/imports/:id', (req, res) => {
  tx(() => {
    db.prepare('DELETE FROM holdings WHERE user_id = ? AND import_id = ?').run(req.user.id, req.params.id);
    db.prepare('DELETE FROM imports WHERE user_id = ? AND id = ?').run(req.user.id, req.params.id);
  });
  res.json({ ok: true });
});

// ----- Goals -----

export function readGoal(b) {
  let target_date = field.date(b.targetDate, 'Target date');
  if (!target_date) {
    const years = field.num(b.years, 'Years away', { min: 0.1, max: 60 });
    if (years == null) throw bad('Enter a target date or how many years away the goal is.');
    const d = new Date(); d.setMonth(d.getMonth() + Math.round(years * 12));
    target_date = d.toISOString().slice(0, 10);
  }
  if (Date.parse(target_date) <= Date.now()) throw bad('The target date must be in the future.');
  const phases = Array.isArray(b.phases) ? b.phases.slice(0, 6).map((p, i) => field.str(p, `Phase ${i + 1}`, { max: 40 }) || `Phase ${i + 1}`) : [];
  const cols = Math.max(1, phases.length);
  const rows = Array.isArray(b.rows) ? b.rows.slice(0, 20).map((r, i) => ({
    name: field.str(r?.name, `Row ${i + 1} name`, { max: 80, required: true }),
    amounts: Array.from({ length: cols }, (_, j) => field.num(Array.isArray(r?.amounts) ? r.amounts[j] : null, `Row ${i + 1} amount`, { min: 0 }) ?? 0),
  })) : [];
  return {
    name: field.str(b.name, 'Goal name', { max: 80, required: true }),
    target: field.num(b.target, 'Target amount', { min: 1, required: true }),
    target_date,
    monthly: field.num(b.monthly, 'Monthly investment', { min: 0 }) ?? 0,
    step: field.num(b.step, 'Yearly step-up', { min: 0, max: 100 }) ?? 0,
    ret: field.num(b.ret, 'Assumed return', { min: -20, max: 40 }) ?? 10,
    infl: field.num(b.infl, 'Inflation', { min: 0, max: 20 }) ?? 0,
    // null: the goal counts all current holdings. A number: only that much is set aside for it.
    set_aside: field.num(b.setAside, 'Already set aside', { min: 0 }),
    include_locked: field.bool(b.includeLocked) ? 1 : 0,
    note: field.str(b.note, 'Note', { max: 500 }),
    phases: phases.length ? JSON.stringify(phases) : null,
    plan_rows: rows.length ? JSON.stringify(rows) : null,
  };
}
const GOAL_COLS = ['name', 'target', 'target_date', 'monthly', 'step', 'ret', 'infl', 'set_aside', 'include_locked', 'note', 'phases', 'plan_rows'];
const goalView = (g) => ({
  id: g.id, name: g.name, target: g.target, targetDate: g.target_date, monthly: g.monthly, step: g.step, ret: g.ret,
  infl: g.infl, setAside: g.set_aside, includeLocked: !!g.include_locked, note: g.note,
  phases: g.phases ? JSON.parse(g.phases) : [], rows: g.plan_rows ? JSON.parse(g.plan_rows) : [],
});

export function insertGoal(userId, g) {
  if (db.prepare('SELECT COUNT(*) n FROM goals WHERE user_id = ?').get(userId).n >= 20) throw bad('You can have up to 20 goals.');
  const id = newId();
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 p FROM goals WHERE user_id = ?').get(userId).p;
  db.prepare(`INSERT INTO goals (id, user_id, position, ${GOAL_COLS.join(', ')}) VALUES (?, ?, ?, ${GOAL_COLS.map(() => '?').join(', ')})`)
    .run(id, userId, pos, ...GOAL_COLS.map((c) => g[c] ?? null));
  return id;
}

dataRouter.get('/goals', (req, res) => {
  res.json({ goals: db.prepare('SELECT * FROM goals WHERE user_id = ? ORDER BY position, created_at').all(req.user.id).map(goalView) });
});
dataRouter.post('/goals', (req, res) => {
  res.status(201).json({ id: insertGoal(req.user.id, readGoal(req.body || {})) });
});
dataRouter.put('/goals/:id', (req, res) => {
  const g = readGoal(req.body || {});
  const r = db.prepare(`UPDATE goals SET ${GOAL_COLS.map((c) => c + ' = ?').join(', ')} WHERE id = ? AND user_id = ?`)
    .run(...GOAL_COLS.map((c) => g[c] ?? null), req.params.id, req.user.id);
  if (!r.changes) throw notFound('Goal not found.');
  res.json({ ok: true });
});
dataRouter.delete('/goals/:id', (req, res) => {
  const r = db.prepare('DELETE FROM goals WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) throw notFound('Goal not found.');
  res.json({ ok: true });
});

// ----- Next steps checklist -----

const actionView = (a) => ({ id: a.id, group: a.grp, text: a.text, detail: a.detail, done: !!a.done });
dataRouter.get('/actions', (req, res) => {
  res.json({ actions: db.prepare('SELECT * FROM actions WHERE user_id = ? ORDER BY position, created_at').all(req.user.id).map(actionView) });
});
dataRouter.post('/actions', (req, res) => {
  const b = req.body || {};
  if (db.prepare('SELECT COUNT(*) n FROM actions WHERE user_id = ?').get(req.user.id).n >= 200) throw bad('You can have up to 200 steps.');
  const id = newId();
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 p FROM actions WHERE user_id = ?').get(req.user.id).p;
  db.prepare('INSERT INTO actions (id, user_id, grp, text, detail, position) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, req.user.id, field.str(b.group, 'When', { max: 80 }) || '', field.str(b.text, 'Step', { max: 300, required: true }),
      field.str(b.detail, 'Detail', { max: 500 }), pos);
  res.status(201).json({ id });
});
dataRouter.patch('/actions/:id', (req, res) => {
  const b = req.body || {};
  const a = db.prepare('SELECT * FROM actions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!a) throw notFound('Step not found.');
  db.prepare('UPDATE actions SET done = ?, text = ?, detail = ?, grp = ? WHERE id = ?').run(
    b.done === undefined ? a.done : field.bool(b.done) ? 1 : 0,
    b.text === undefined ? a.text : field.str(b.text, 'Step', { max: 300, required: true }),
    b.detail === undefined ? a.detail : field.str(b.detail, 'Detail', { max: 500 }),
    b.group === undefined ? a.grp : field.str(b.group, 'When', { max: 80 }) || '',
    a.id);
  res.json({ ok: true });
});
dataRouter.delete('/actions/:id', (req, res) => {
  const r = db.prepare('DELETE FROM actions WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) throw notFound('Step not found.');
  res.json({ ok: true });
});

// Everything stored for this user, as JSON. Sign-in tokens are left out.
dataRouter.get('/export', (req, res) => {
  const u = req.user.id;
  res.set('Content-Disposition', 'attachment; filename="investment-planner-export.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    account: { email: req.user.email },
    connections: db.prepare('SELECT name, kind, url, status, synced_at FROM connections WHERE user_id = ?').all(u),
    portfolio: buildPortfolio(u),
    goals: db.prepare('SELECT * FROM goals WHERE user_id = ?').all(u).map(goalView),
    actions: db.prepare('SELECT * FROM actions WHERE user_id = ?').all(u).map(actionView),
  });
});
