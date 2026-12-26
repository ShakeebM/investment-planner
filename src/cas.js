// Reads mutual fund holdings from a CAMS or KFintech Consolidated Account Statement (CAS) PDF.
// These statements are usually locked with the investor's PAN as the password.
// Only the detailed CAS (with "Closing Unit Balance" lines) is understood; NSDL/CDSL demat statements are not.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { kindFromText, round2 } from './kinds.js';

export class StatementError extends Error {}

const MAX_PAGES = 120;

// Text of each page, rebuilt into lines by position.
export async function pdfLines(bytes, password) {
  const task = getDocument({
    data: new Uint8Array(bytes), password: password || undefined,
    isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy();
    if (e?.name === 'PasswordException') {
      throw new StatementError(e.code === 2 ? 'That password is wrong. CAS statements usually use your PAN in capitals.' : 'This statement is locked. Enter its password (usually your PAN in capitals).');
    }
    throw new StatementError('That file could not be read as a PDF.');
  }
  try {
    if (doc.numPages > MAX_PAGES) throw new StatementError(`The statement has more than ${MAX_PAGES} pages.`);
    const lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const { items } = await page.getTextContent();
      const rows = new Map();
      for (const it of items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5]);
        const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push({ x: it.transform[4], s: it.str });
      }
      for (const y of [...rows.keys()].sort((a, b) => b - a)) {
        lines.push(rows.get(y).sort((a, b) => a.x - b.x).map((i) => i.s).join(' ').replace(/\s+/g, ' ').trim());
      }
      page.cleanup();
    }
    return lines;
  } finally {
    await task.destroy();
  }
}

const NUM = '([\\d,]+(?:\\.\\d+)?)';
const toNum = (s) => Number(String(s).replace(/,/g, ''));
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDate(d) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(d || '');
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

// "B205RGG-Mirae Asset ELSS Tax Saver Fund - Regular Plan - Growth - ISIN: INF769K01DM9(Advisor: …)" → name and ISIN.
function schemeOf(line) {
  const m = /^(.*?)\s*-?\s*ISIN\s*:\s*([A-Z0-9]{12})/i.exec(line);
  if (!m) return null;
  const name = m[1].replace(/^[A-Z0-9]{2,12}-\s*/, '').replace(/\s*-\s*$/, '').trim();
  return name ? { name, isin: m[2].toUpperCase() } : null;
}

// Holdings from the statement's lines. The same fund in several folios is added up.
export function parseCas(lines) {
  const found = new Map();
  let scheme = null;
  let buf = '';
  const flush = () => {
    if (!scheme) return;
    const units = new RegExp('Closing Unit Balance\\s*:\\s*' + NUM, 'i').exec(buf);
    const value = new RegExp('Market Value on\\s*([0-9A-Za-z-]+)\\s*:\\s*INR\\s*' + NUM, 'i').exec(buf);
    if (units && value) {
      const nav = new RegExp('NAV on\\s*[0-9A-Za-z-]+\\s*:\\s*INR\\s*' + NUM, 'i').exec(buf);
      const cost = new RegExp('Total Cost Value\\s*:\\s*' + NUM, 'i').exec(buf);
      const qty = toNum(units[1]);
      if (qty > 0) {
        const hit = found.get(scheme.isin) || { name: scheme.name, ticker: scheme.isin, qty: 0, value: 0, invested: 0, costKnown: true, asOf: null, price: null };
        hit.qty += qty;
        hit.value += toNum(value[2]);
        if (cost) hit.invested += toNum(cost[1]); else hit.costKnown = false;
        hit.asOf = isoDate(value[1]) || hit.asOf;
        if (nav) hit.price = toNum(nav[1]);
        found.set(scheme.isin, hit);
      }
    }
    scheme = null; buf = '';
  };
  for (const line of lines) {
    const s = schemeOf(line);
    if (s) { flush(); scheme = s; buf = ''; continue; }
    if (scheme) buf += ' ' + line;
  }
  flush();
  return [...found.values()].map((h) => ({
    name: h.name.slice(0, 200), ticker: h.ticker, kind: kindFromText(h.name, 'equity'),
    qty: round2(h.qty * 1000) / 1000, price: h.price, value: round2(h.value),
    invested: h.costKnown ? round2(h.invested) : null, asOf: h.asOf,
  }));
}

export async function readCasPdf(bytes, password) {
  const lines = await pdfLines(bytes, password);
  const rows = parseCas(lines);
  if (!rows.length) {
    throw new StatementError('No fund balances were found. Use the detailed CAS from CAMS or KFintech (with "Closing Unit Balance" lines); demat statements from NSDL/CDSL are not supported yet.');
  }
  return rows;
}
