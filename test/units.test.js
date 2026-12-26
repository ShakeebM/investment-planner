import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
const { isBlockedIp } = await import('../src/netguard.js');
const { guessMapping, applyMapping, validateMapping } = await import('../src/mcp/generic.js');
const { syncTickertape } = await import('../src/mcp/tickertape.js');
const { encrypt, decrypt, hashPassword, verifyPassword } = await import('../src/crypto.js');
const { kindFromText, capGroup, sectorName } = await import('../src/kinds.js');
const { parseCas, readCasPdf } = await import('../src/cas.js');
const { makePdf } = await import('./pdf.js');

test('private and local addresses are blocked', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '13.35.1.1', '2606:4700::1111']) assert.equal(isBlockedIp(ip), false, ip);
});

test('URL checks when local servers are not allowed', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    process.env.APP_SECRET='x'.repeat(40); process.env.DATA_DIR=process.env.TMPDIR||'/tmp';
    const { checkUrl } = await import(${JSON.stringify(new URL('../src/netguard.js', import.meta.url).href)});
    const r = [];
    for (const u of ['http://example.com/mcp','https://127.0.0.1/mcp','https://localhost/mcp','https://[::1]/x','https://user:pw@example.com/','https://169.254.169.254/','https://mcp.example.com/mcp']) {
      try { checkUrl(u); r.push('ok'); } catch { r.push('no'); }
    }
    console.log(r.join(','));
  `], { env: { ...process.env, ALLOW_PRIVATE_MCP: '0' } }).toString().trim();
  assert.equal(out, 'no,no,no,no,no,no,ok');
});

test('encryption round-trips and detects tampering', () => {
  const blob = encrypt({ token: 'abc' });
  assert.deepEqual(decrypt(blob), { token: 'abc' });
  const parts = blob.split('.');
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
  assert.throws(() => decrypt(parts.join('.')));
});

test('password hashing', async () => {
  const h = await hashPassword('hunter2 hunter2');
  assert.ok(await verifyPassword('hunter2 hunter2', h));
  assert.ok(!(await verifyPassword('hunter3 hunter3', h)));
});

test('mapping guesses holdings fields from a tool result', () => {
  const sample = { asOf: '2026-01-01', data: { positions: [
    { symbol: 'AAPL', name: 'Apple', quantity: 2, marketValue: '410.50', costBasis: 300, assetClass: 'Equity' },
    { symbol: 'TLT', name: 'Treasury ETF', quantity: 1, marketValue: 90, costBasis: 100, assetClass: 'Bond' },
  ] } };
  const { mapping } = guessMapping(sample);
  assert.equal(mapping.listPath, 'data.positions');
  assert.equal(mapping.fields.name, 'name');
  assert.equal(mapping.fields.value, 'marketValue');
  assert.equal(mapping.fields.ticker, 'symbol');
  const rows = applyMapping(sample, { ...mapping, fields: { ...mapping.fields, invested: 'costBasis', kind: 'assetClass' } });
  assert.deepEqual(rows.map((r) => [r.name, r.value, r.invested, r.kind]), [['Apple', 410.5, 300, 'equity'], ['Treasury ETF', 90, 100, 'debt']]);
  assert.throws(() => validateMapping({}), /tool/);
});

test('Tickertape results become one snapshot', async () => {
  const replies = {
    pf_portfolio_value_summary_read: { breakdown: [
      { assetClass: 'Indian Stocks', investedValue: 100, currentValue: 120 },
      { assetClass: 'Mutual Funds', investedValue: 200, currentValue: 250 },
    ], totalInvested: 300, totalCurrent: 370, note: 'converted to INR at live USDINR ₹92.84.' },
    pf_portfolio_allocation_read: { breakdown: [{ assetClass: 'Equity', currentValue: 360 }, { assetClass: 'Gold/Commodity', currentValue: 10 }] },
    pf_portfolio_marketcap_split_read: { breakdown: [
      { name: 'Largecap', weightPct: 40, currentValue: 40 }, { name: 'Mega Cap', weightPct: 10, currentValue: 10 },
      { name: 'Smallcap', weightPct: 50, currentValue: 50 }] },
    pf_portfolio_sector_exposure_read: { breakdown: [{ name: 'Technology', weightPct: 30 }, { name: 'Information Technology', weightPct: 20 }] },
    pf_stocks_performance_detail_read: { securities: [{ sid: 'ABC', ticker: 'ABC', name: 'Abc Ltd', investedValue: 100, currentValue: 120 }] },
    pf_stocks_holdings_read: { securities: [{ sid: 'ABC', ticker: 'ABC', name: 'Abc Ltd', sector: 'Financials', subSector: 'Banks', marketCap: 'Largecap', quantity: 4, averagePrice: 25 }] },
    pf_useq_holdings_read: { securities: [] },
  };
  const client = fakeTickertape(replies);
  const s = await syncTickertape(client);
  assert.equal(s.usdInr, 92.84);
  assert.deepEqual(s.totals, { invested: 300, current: 370 });
  assert.equal(s.classes[0].name, 'Indian Stocks & ETFs');
  assert.deepEqual(s.allocation, { equity: 360, debt: 0, gold: 10, hybrid: 0, other: 0 });
  assert.deepEqual(s.marketCap.map((c) => [c.name, c.weightPct]), [['Large cap', 50], ['Small cap', 50]]);
  assert.deepEqual(s.sectors.map((c) => [c.name, c.weightPct]), [['Information Technology', 50]]);
  assert.equal(s.mutualFunds[0].xirr, 9);
  assert.deepEqual(s.stocks[0], { ticker: 'ABC', name: 'Abc Ltd', sector: 'Financials · Banks', cap: 'Largecap', qty: 4, avg: 25, invested: 100, current: 120 });
  assert.deepEqual(s.warnings, [], 'fund types the user does not hold are not warnings');

  // Without the allocation tool, gold is still gold, and the user is told the split is estimated.
  const partial = await syncTickertape(fakeTickertape({ ...replies, pf_portfolio_allocation_read: null,
    pf_portfolio_value_summary_read: { ...replies.pf_portfolio_value_summary_read, note: 'no rate here',
      breakdown: [...replies.pf_portfolio_value_summary_read.breakdown, { assetClass: 'Digital Gold', investedValue: 10, currentValue: 9 }] },
    pf_useq_holdings_read: { securities: [{ ticker: 'NVDA', name: 'NVIDIA', quantity: 1, averagePrice: 100 }] } }));
  assert.deepEqual(partial.allocation, { equity: 370, debt: 0, gold: 9, hybrid: 0, other: 0 });
  assert.equal(partial.usdInr, null);
  assert.equal(partial.warnings.length, 3, partial.warnings.join(' | '));
});

function fakeTickertape(replies) {
  return {
    async callTool({ name, arguments: args }) {
      if (replies[name] === null) return { isError: true, content: [{ type: 'text', text: 'unavailable' }] };
      if (name === 'pf_mf_xirr_read') {
        if (args.type !== 'Equity') return { isError: true, content: [{ type: 'text', text: 'none' }] };
        return { content: [{ type: 'text', text: JSON.stringify({ available: true, xirr: { portfolio: 10.3, category: 10 },
          mutualfunds: [{ mfId: 'M1', scheme: 'Fund One', sector: 'Equity', subSector: 'Large Cap Fund', investedValue: 200, currentValue: 250, xirr: { current: 9, category: 8 } }] }) }] };
      }
      return { content: [{ type: 'text', text: JSON.stringify(replies[name] ?? {}) }] };
    },
  };
}

test('one set of rules names asset types, company sizes and sectors', () => {
  const kinds = ['Equity Savings Fund', 'HDFC Liquid Fund', 'Bank FD', 'Savings account', 'Gold ETF FoF', 'PPF', 'Embassy REIT', 'Bond', 'Crypto', '']
    .map((t) => kindFromText(t));
  assert.deepEqual(kinds, ['equity', 'debt', 'debt', 'cash', 'gold', 'debt', 'property', 'debt', 'other', 'equity']);
  assert.deepEqual(['Largecap', 'Mega Cap', 'mid', 'Smallcap', 'Others'].map(capGroup), ['Large cap', 'Large cap', 'Mid cap', 'Small cap', 'Other']);
  assert.equal(sectorName('Technology'), 'Information Technology');
  assert.equal(sectorName(''), 'Not classified');
});

const CAS_LINES = [
  'Consolidated Account Statement 01-Jan-2026 To 15-Dec-2026',
  'Folio No: 1111111 / 11 PAN: ABCDE1234F',
  'B205RGG-Mirae Asset ELSS Tax Saver Fund - Regular Plan - Growth - ISIN: INF769K01DM9(Advisor: ARN-0000) Registrar : KFINTECH',
  'Opening Unit Balance: 0.000',
  '10-Jan-2026 Purchase 5,000.00 100.000 50.00 100.000',
  'Closing Unit Balance: 1,000.000 NAV on 15-Dec-2026: INR 50.00 Total Cost Value: 40,000.00 Market Value on 15-Dec-2026: INR 50,000.00',
  'Folio No: 7777 / 1',
  'Mirae Asset ELSS Tax Saver Fund - Regular Plan - Growth - ISIN: INF769K01DM9 Registrar : KFINTECH',
  'Closing Unit Balance: 10.000 NAV on 15-Dec-2026: INR 50.00',
  'Total Cost Value: 400.00 Market Value on 15-Dec-2026: INR 500.00',
  'P8042-HDFC Liquid Fund - Direct Growth - ISIN: INF179KB1HP9 Registrar : CAMS',
  'Closing Unit Balance: 2.000 NAV on 15-Dec-2026: INR 5,000.00 Total Cost Value: 9,000.00 Market Value on 15-Dec-2026: INR 10,000.00',
  'X1-Closed Fund - ISIN: INF000000000 Registrar : CAMS',
  'Closing Unit Balance: 0.000 NAV on 15-Dec-2026: INR 10.00 Total Cost Value: 0.00 Market Value on 15-Dec-2026: INR 0.00',
];

test('a CAS statement becomes one holding per fund', () => {
  const rows = parseCas(CAS_LINES);
  assert.deepEqual(rows.map((r) => [r.name, r.ticker, r.kind, r.qty, r.invested, r.value, r.asOf]), [
    ['Mirae Asset ELSS Tax Saver Fund - Regular Plan - Growth', 'INF769K01DM9', 'equity', 1010, 40400, 50500, '2026-12-15'],
    ['HDFC Liquid Fund - Direct Growth', 'INF179KB1HP9', 'debt', 2, 9000, 10000, '2026-12-15'],
  ]);
});

test('statement PDFs are read, and other files are refused', async () => {
  const rows = await readCasPdf(makePdf(CAS_LINES), '');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].value, 10000);
  await assert.rejects(readCasPdf(makePdf(['Just a letter', 'Nothing to see']), ''), /No fund balances/);
  await assert.rejects(readCasPdf(Buffer.from('%PDF-1.4 broken'), ''), /could not be read/);
});
