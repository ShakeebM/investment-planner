// Builds one view of a user's money from every source: Tickertape, other MCP servers,
// and holdings typed in or imported.
import { db } from './db.js';
import { decrypt } from './crypto.js';
import { KIND_LABEL, capGroup, sectorName, round2 } from './kinds.js';

function monthsSince(iso, now) {
  if (!iso) return 0;
  const d = new Date(iso);
  if (Number.isNaN(+d)) return 0;
  return Math.max(0, (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth() - (now.getDate() < d.getDate() ? 1 : 0));
}

// Adds values into named buckets and returns them as rows with their share of the total.
class Buckets {
  constructor() { this.map = new Map(); }
  add(name, value) { if (value > 0) this.map.set(name, (this.map.get(name) || 0) + value); }
  rows() {
    const total = [...this.map.values()].reduce((s, v) => s + v, 0) || 1;
    return [...this.map].map(([name, value]) => ({ name, value: round2(value), weightPct: round2(value / total * 100) }))
      .sort((a, b) => b.value - a.value);
  }
}

export function buildPortfolio(userId, now = new Date()) {
  const conns = db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY created_at').all(userId);
  const rows = db.prepare('SELECT * FROM holdings WHERE user_id = ? ORDER BY value DESC').all(userId);

  const classes = new Map();
  const alloc = { equity: 0, debt: 0, gold: 0, hybrid: 0, cash: 0, property: 0, other: 0 };
  // Sectors and company size cover shares and equity funds from every source.
  const sectors = new Buckets(), caps = new Buckets();
  const addClass = (name, invested, current) => {
    const c = classes.get(name) || { name, invested: 0, current: 0, costKnown: true };
    c.current += current;
    if (invested == null) c.costKnown = false; else c.invested += invested;
    classes.set(name, c);
  };
  const addHolding = (h) => {
    alloc[h.kind in alloc ? h.kind : 'other'] += h.value;
    if (h.kind === 'equity') { sectors.add(sectorName(h.sector), h.value); caps.add(capGroup(h.cap), h.value); }
  };

  const sources = [];
  let tickertape = null;
  const external = [];

  for (const c of conns) {
    let snap = null;
    try { snap = decrypt(c.snapshot_enc); } catch { snap = null; }
    sources.push({
      id: c.id, kind: c.kind, name: c.name, status: c.status, syncedAt: c.synced_at, error: c.last_error,
      hasData: !!snap, warnings: snap?.warnings || [],
    });
    if (!snap) continue;
    if (c.kind === 'tickertape') {
      tickertape = snap; // only one Tickertape connection is allowed per account
      for (const k of snap.classes) addClass(k.name, k.invested, k.current);
      for (const [k, v] of Object.entries(snap.allocation || {})) alloc[k in alloc ? k : 'other'] += v;
      for (const s of snap.sectors || []) sectors.add(s.name, s.value);
      for (const s of snap.marketCap || []) caps.add(s.name, s.value);
    } else {
      for (const h of snap.holdings || []) {
        addClass(c.name, h.invested, h.value);
        addHolding(h);
        external.push({ ...h, source: c.name });
      }
    }
  }

  const own = rows.map((h) => {
    const est = h.monthly ? monthsSince(h.as_of, now) : 0;
    const added = est ? h.monthly * est : 0;
    return {
      id: h.id, source: h.source, name: h.name, ticker: h.ticker, kind: h.kind, group: h.grp, sector: h.sector, cap: h.cap,
      qty: h.qty, avgCost: h.avg_cost, price: h.price, monthly: h.monthly, asOf: h.as_of, inGoal: !!h.in_goal, notes: h.notes,
      value: round2(h.value + added), invested: h.invested == null ? null : round2(h.invested + added), estMonths: est,
    };
  });
  for (const h of own) {
    addClass(h.group || KIND_LABEL[h.kind] || 'Other', h.invested, h.value);
    addHolding(h);
  }

  const cls = [...classes.values()].map((c) => ({ ...c, invested: round2(c.invested), current: round2(c.current) }))
    .sort((a, b) => b.current - a.current);
  const current = cls.reduce((s, c) => s + c.current, 0);
  const invested = cls.reduce((s, c) => s + c.invested, 0);
  // Holdings marked "not in goals" (e.g. locked-in insurance) are left out of goal progress unless a goal includes them.
  const locked = own.filter((h) => !h.inGoal);

  return {
    generatedAt: now.toISOString(),
    sources,
    totals: {
      current: round2(current),
      invested: round2(invested),
      costKnown: cls.every((c) => c.costKnown),
      lockedValue: round2(locked.reduce((s, h) => s + h.value, 0)),
      lockedCost: round2(locked.reduce((s, h) => s + (h.invested ?? h.value), 0)),
    },
    classes: cls,
    allocation: Object.entries(alloc).filter(([, v]) => v > 0).map(([k, v]) => ({ key: k, current: round2(v) })),
    sectors: sectors.rows(),
    marketCap: caps.rows(),
    tickertape: tickertape && {
      fetchedAt: tickertape.fetchedAt, usdInr: tickertape.usdInr, mfXirr: tickertape.mfXirr,
      mutualFunds: tickertape.mutualFunds, stocks: tickertape.stocks, usStocks: tickertape.usStocks,
    },
    external,
    holdings: own,
  };
}
