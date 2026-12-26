// Any other MCP server: the user picks a tool that lists holdings and says which fields hold what.
import { callJson } from './client.js';
import { KINDS, kindFromText } from '../kinds.js';

export { KINDS };

export class ToolRefused extends Error {}


export function getPath(obj, path) {
  if (!path) return obj;
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

const toNum = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') { const n = Number(v.replace(/[₹$,\s]/g, '')); return Number.isFinite(n) ? n : null; }
  return null;
};

// Finds arrays of objects anywhere in a result, so the user can pick which one holds the holdings.
export function findLists(value, path = '', out = [], depth = 0) {
  if (depth > 5 || value == null) return out;
  if (Array.isArray(value)) {
    const objs = value.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (objs.length) {
      const keys = [...new Set(objs.slice(0, 20).flatMap((o) => Object.keys(o)))];
      out.push({ path, count: value.length, keys });
    }
    return out;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) findLists(v, path ? `${path}.${k}` : k, out, depth + 1);
  }
  return out;
}

const GUESS = {
  name: [/^(name|scheme|schemename|title|security|securityname|instrument|asset|holding)$/i, /name|scheme|title/i],
  ticker: [/^(ticker|symbol|tradingsymbol|isin|code)$/i, /ticker|symbol/i],
  value: [/^(currentvalue|current|marketvalue|value|presentvalue|valuation|amount)$/i, /current|market.?value|value/i],
  invested: [/^(investedvalue|invested|cost|costvalue|investment|buyvalue|principal)$/i, /invest|cost/i],
  qty: [/^(quantity|qty|units|shares)$/i, /quantit|units/i],
  kind: [/^(kind|assetclass|category|type)$/i],
  sector: [/^(sector|industry)$/i],
  cap: [/^(marketcap|marketcapcategory|capsize|cap|size)$/i],
};

// Picks the most likely list and fields; the user can change any of them.
export function guessMapping(sample) {
  const lists = findLists(sample).sort((a, b) => b.count - a.count);
  const list = lists[0];
  const mapping = { listPath: list ? list.path : '', fields: {}, defaultKind: 'equity' };
  if (!list) return { mapping, lists };
  for (const [field, patterns] of Object.entries(GUESS)) {
    for (const p of patterns) {
      const hit = list.keys.find((k) => p.test(k) && !Object.values(mapping.fields).includes(k));
      if (hit) { mapping.fields[field] = hit; break; }
    }
  }
  return { mapping, lists };
}

// Applies a mapping to a tool result. Rows without a name or a value are skipped.
export function applyMapping(result, mapping) {
  const list = getPath(result, mapping.listPath);
  if (!Array.isArray(list)) throw new Error(`No list found at "${mapping.listPath || '(top level)'}".`);
  const f = mapping.fields || {};
  if (!f.name || !f.value) throw new Error('Choose which fields hold the name and the current value.');
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = getPath(item, f.name);
    const value = toNum(getPath(item, f.value));
    if (name == null || name === '' || value == null) continue;
    const invested = f.invested ? toNum(getPath(item, f.invested)) : null;
    rows.push({
      name: String(name).slice(0, 200),
      ticker: f.ticker ? String(getPath(item, f.ticker) ?? '').slice(0, 40) : '',
      qty: f.qty ? toNum(getPath(item, f.qty)) : null,
      invested,
      value,
      kind: kindFromText(f.kind ? getPath(item, f.kind) : '', mapping.defaultKind),
      sector: f.sector ? String(getPath(item, f.sector) ?? '').slice(0, 80) : '',
      cap: f.cap ? String(getPath(item, f.cap) ?? '').slice(0, 40) : '',
    });
  }
  return rows;
}

export function validateMapping(m) {
  if (!m || typeof m !== 'object') throw new Error('Mapping is missing.');
  if (typeof m.tool !== 'string' || !m.tool) throw new Error('Choose a tool.');
  const args = m.args && typeof m.args === 'object' && !Array.isArray(m.args) ? m.args : {};
  const fields = {};
  for (const k of ['name', 'ticker', 'value', 'invested', 'qty', 'kind', 'sector', 'cap']) {
    if (m.fields && typeof m.fields[k] === 'string' && m.fields[k]) fields[k] = m.fields[k].slice(0, 200);
  }
  return {
    tool: m.tool.slice(0, 200), args, listPath: typeof m.listPath === 'string' ? m.listPath.slice(0, 200) : '',
    fields, defaultKind: KINDS.includes(m.defaultKind) ? m.defaultKind : 'equity',
  };
}

export async function listTools(client) {
  const out = [];
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    for (const t of page.tools || []) {
      out.push({
        name: t.name, description: (t.description || '').slice(0, 400),
        readOnly: t.annotations?.readOnlyHint === true,
        destructive: t.annotations?.destructiveHint === true,
        inputSchema: t.inputSchema || null,
      });
    }
    cursor = page.nextCursor;
  } while (cursor && out.length < 500);
  return out;
}

// Calls the chosen tool. Tools that say they change data are refused: this app only reads.
export async function runTool(client, tools, name, args) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new ToolRefused('That tool is not on this server.');
  if (t.destructive || (/^(place|create|delete|update|cancel|send|buy|sell|transfer|write)/i.test(name) && !t.readOnly)) {
    throw new ToolRefused('This tool looks like it changes data. Only tools that read data can be used.');
  }
  return callJson(client, name, args);
}

export async function syncGeneric(client, mapping) {
  const tools = await listTools(client);
  const result = await runTool(client, tools, mapping.tool, mapping.args);
  const holdings = applyMapping(result, mapping);
  return { fetchedAt: new Date().toISOString(), holdings, warnings: [] };
}
