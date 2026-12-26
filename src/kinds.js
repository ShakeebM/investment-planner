// The one place that turns free text from imports and connected servers into the app's categories.

export const KINDS = ['equity', 'debt', 'gold', 'cash', 'property', 'other'];

export const KIND_LABEL = {
  equity: 'Other equity', debt: 'Fixed income', gold: 'Gold', cash: 'Cash', property: 'Property', other: 'Other',
};

// "Bond ETF", "PPF", "Gold" … → one of KINDS. Empty text gives the fallback.
export function kindFromText(text, fallback = 'equity') {
  const s = String(text ?? '').toLowerCase();
  if (!s.trim()) return KINDS.includes(fallback) ? fallback : 'equity';
  if (KINDS.includes(s)) return s;
  if (/gold|silver|commod/.test(s)) return 'gold';
  if (/debt|bond|fixed|\bfd\b|deposit|liquid|gilt|ppf|epf|nps|money market/.test(s)) return 'debt';
  if (/\bcash\b|savings? (account|bank)|bank balance/.test(s) && !/fund/.test(s)) return 'cash';
  if (/real.?estate|property|reit/.test(s)) return 'property';
  if (/equity|stock|share|etf|fund|elss/.test(s)) return 'equity';
  return 'other';
}

export const CAPS = ['Large cap', 'Mid cap', 'Small cap', 'Other'];

// "Largecap", "Mega Cap", "small" … → one of CAPS.
export function capGroup(text) {
  const s = String(text ?? '').toLowerCase().replace(/[\s_-]/g, '');
  if (/^(large|mega)(cap)?$/.test(s)) return 'Large cap';
  if (/^mid(cap)?$/.test(s)) return 'Mid cap';
  if (/^(small|micro|nano)(cap)?$/.test(s)) return 'Small cap';
  return 'Other';
}

// US and Indian sector names differ; fold them so each sector shows once.
const SECTOR_ALIAS = {
  'technology': 'Information Technology', 'information technology': 'Information Technology', 'it': 'Information Technology',
  'consumer cyclical': 'Consumer Discretionary', 'consumer defensive': 'Consumer Staples', 'healthcare': 'Health Care',
  'financial services': 'Financials', 'basic materials': 'Materials', 'aerospace & defense': 'Industrials',
  'etf': 'ETFs (index, gold, liquid)',
};
export function sectorName(text) {
  const s = String(text ?? '').trim();
  if (!s) return 'Not classified';
  return SECTOR_ALIAS[s.toLowerCase()] || s;
}

export const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
