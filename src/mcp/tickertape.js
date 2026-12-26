// Reads a user's Tickertape portfolio through its MCP server and turns it into one snapshot.
// Only read tools are called. A tool that fails (for example no mutual funds imported) leaves its part
// empty and adds a warning that the dashboard shows.
import { callJson } from './client.js';
import { capGroup, sectorName, round2 } from '../kinds.js';

const MF_TYPES = ['Equity', 'Debt', 'Hybrid', 'Commodity', 'Other'];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

// Tickertape's weight rows, folded into the app's names. Values are kept so other sources can be added in.
function merge(rows, keyFn) {
  const out = new Map();
  for (const r of rows || []) {
    const k = keyFn(r.name);
    const hit = out.get(k) || { name: k, weightPct: 0, value: 0 };
    hit.weightPct += num(r.weightPct); hit.value += num(r.currentValue);
    out.set(k, hit);
  }
  return [...out.values()].map((r) => ({ name: r.name, weightPct: round2(r.weightPct), value: round2(r.value) }))
    .sort((a, b) => b.weightPct - a.weightPct);
}

// Allocation by asset class. Without Tickertape's own split, each holding class is placed by its name
// and the dashboard says the split is approximate.
function allocationOf(allocation, classes, warnings) {
  const alloc = { equity: 0, debt: 0, gold: 0, hybrid: 0, other: 0 };
  if (allocation?.breakdown?.length) {
    for (const a of allocation.breakdown) {
      const n = String(a.assetClass || '').toLowerCase();
      const k = /gold|commod/.test(n) ? 'gold' : /debt/.test(n) ? 'debt' : /hybrid/.test(n) ? 'hybrid' : /equity/.test(n) ? 'equity' : 'other';
      alloc[k] += num(a.currentValue);
    }
  } else {
    warnings.push('Equity/debt/gold split was unavailable, so it is estimated from holding types: mutual funds are counted as equity.');
    for (const c of classes) alloc[/gold/i.test(c.name) ? 'gold' : 'equity'] += c.current;
  }
  return Object.fromEntries(Object.entries(alloc).map(([k, v]) => [k, round2(v)]));
}

// Tickertape states the dollar rate it used in a note ("… at live USDINR ₹92.84").
function usdRate(summary, hasUs, warnings) {
  const m = String(summary.note || '').match(/USD\s*INR[^\d₹]*₹?\s*(\d+(?:\.\d+)?)/i) || String(summary.note || '').match(/₹\s*(\d+(?:\.\d+)?)/);
  const rate = m ? Number(m[1]) : null;
  if (!rate && hasUs) warnings.push('The dollar rate Tickertape used was not reported; US values are in rupees as Tickertape gave them.');
  return rate;
}

export async function syncTickertape(client) {
  const warnings = [];
  const get = async (tool, args, label) => {
    try { return await callJson(client, tool, args); }
    catch (e) { if (label) warnings.push(`${label} unavailable: ${String(e.message || e).slice(0, 140)}`); return null; }
  };

  const [summary, allocation, caps, sectors, perf, holdings, us, ...mf] = await Promise.all([
    get('pf_portfolio_value_summary_read', {}, 'Portfolio summary'),
    get('pf_portfolio_allocation_read', {}, 'Equity/debt/gold split'),
    get('pf_portfolio_marketcap_split_read', {}, 'Company size split'),
    get('pf_portfolio_sector_exposure_read', {}, 'Sector split'),
    get('pf_stocks_performance_detail_read', {}, 'Stock values'),
    get('pf_stocks_holdings_read', {}, 'Stock details'),
    get('pf_useq_holdings_read', {}),
    // Fund types the user does not hold fail; that is not worth a warning.
    ...MF_TYPES.map((type) => get('pf_mf_xirr_read', { type, duration: 'all' })),
  ]);
  if (!summary || !Array.isArray(summary.breakdown)) {
    throw new Error('Tickertape did not return a portfolio summary. ' + (warnings[0] || ''));
  }

  const funds = new Map();
  let mfXirr = null;
  for (const res of mf) {
    if (!res || res.available === false) continue;
    if (!mfXirr && res.xirr) mfXirr = { portfolio: round2(res.xirr.portfolio), category: round2(res.xirr.category) };
    for (const f of res.mutualfunds || []) {
      if (funds.has(f.mfId)) continue;
      funds.set(f.mfId, {
        name: f.scheme, type: f.subSector || f.sector || '', sector: f.sector || '',
        invested: round2(f.investedValue), current: round2(f.currentValue),
        xirr: f.xirr && f.xirr.current != null ? round2(f.xirr.current) : null,
        categoryXirr: f.xirr && f.xirr.category != null ? round2(f.xirr.category) : null,
      });
    }
  }

  const classes = summary.breakdown.map((c) => ({
    name: c.assetClass === 'Indian Stocks' ? 'Indian Stocks & ETFs' : c.assetClass,
    invested: round2(c.investedValue), current: round2(c.currentValue),
  }));

  // Values per stock come from one tool, sector/size/quantity/cost from another; joined on Tickertape's id.
  const detail = new Map((holdings?.securities || []).map((s) => [s.sid || s.ticker, s]));
  const stocks = (perf?.securities || holdings?.securities || []).map((s) => {
    const d = detail.get(s.sid || s.ticker) || {};
    const qty = num(d.quantity ?? s.quantity), avg = num(d.averagePrice ?? s.averagePrice);
    return {
      ticker: s.ticker, name: s.name, sector: d.subSector ? `${d.sector} · ${d.subSector}` : d.sector || '', cap: d.marketCap || '',
      qty, avg: round2(avg),
      invested: round2(s.investedValue ?? qty * avg), current: s.currentValue == null ? null : round2(s.currentValue),
    };
  });

  return {
    fetchedAt: new Date().toISOString(),
    usdInr: usdRate(summary, (us?.securities || []).length > 0, warnings),
    totals: { invested: round2(summary.totalInvested), current: round2(summary.totalCurrent) },
    classes,
    allocation: allocationOf(allocation, classes, warnings),
    marketCap: merge(caps?.breakdown, capGroup),
    sectors: merge(sectors?.breakdown, sectorName),
    mfXirr,
    mutualFunds: [...funds.values()].sort((a, b) => b.current - a.current),
    stocks,
    usStocks: (us?.securities || []).map((s) => ({
      ticker: s.ticker, name: s.name, qty: num(s.quantity), avg: round2(s.averagePrice), sector: s.sector || '',
    })),
    warnings,
  };
}
