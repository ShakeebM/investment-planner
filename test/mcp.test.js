// End to end: a user adds a token-protected MCP server, picks its holdings tool, and sees the data.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { startApp, signup } from './helpers.js';

function fakeBroker() {
  const app = express();
  app.use(express.json());
  app.post('/mcp', async (req, res) => {
    if (req.get('authorization') !== 'Bearer s3cret') return res.status(401).json({ error: 'unauthorized' });
    const server = new McpServer({ name: 'fake-broker', version: '1.0.0' });
    server.registerTool('get_positions', { description: 'List positions', inputSchema: { account: z.string().optional() }, annotations: { readOnlyHint: true } },
      async () => ({ content: [{ type: 'text', text: JSON.stringify({ positions: [
        { symbol: 'VTI', name: 'Total Market ETF', quantity: 3, marketValue: 900, costBasis: 800 },
        { symbol: 'BND', name: 'Bond ETF', quantity: 5, marketValue: 350, costBasis: 400, assetClass: 'Bond' },
      ] }) }] }));
    server.registerTool('place_order', { description: 'Buy or sell', inputSchema: { symbol: z.string() } },
      async () => ({ content: [{ type: 'text', text: 'ordered' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  const s = app.listen(0, '127.0.0.1');
  return new Promise((r) => s.once('listening', () => r({ url: `http://127.0.0.1:${s.address().port}/mcp`, close: () => s.close() })));
}

const app = await startApp();
const broker = await fakeBroker();
test.after(async () => { broker.close(); await app.close(); });

test('add a token-protected MCP server and map its holdings', async () => {
  const a = await signup(app.base);
  let r = await a.post('/api/connections', { kind: 'mcp', name: 'My broker', url: broker.url, authType: 'bearer', token: 'wrong' });
  assert.equal(r.status, 409, 'a wrong token is reported and not kept');
  assert.equal((await a.get('/api/connections')).json.connections.length, 0);

  r = await a.post('/api/connections', { kind: 'mcp', name: 'My broker', url: broker.url, authType: 'bearer', token: 's3cret' });
  assert.equal(r.status, 201, r.text);
  const id = r.json.connection.id;
  assert.equal(r.json.connection.status, 'connected');
  assert.ok(!JSON.stringify(r.json).includes('s3cret'), 'the token is never sent back');

  r = await a.get(`/api/connections/${id}/tools`);
  assert.deepEqual(r.json.tools.map((t) => t.name).sort(), ['get_positions', 'place_order']);

  r = await a.post(`/api/connections/${id}/preview`, { tool: 'place_order', args: { symbol: 'X' } });
  assert.equal(r.status, 400, 'tools that change data are refused');

  r = await a.post(`/api/connections/${id}/preview`, { tool: 'get_positions' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.suggested.listPath, 'positions');
  assert.equal(r.json.rowCount, 2);

  const mapping = { ...r.json.suggested, fields: { ...r.json.suggested.fields, invested: 'costBasis', kind: 'assetClass' } };
  r = await a.put(`/api/connections/${id}/mapping`, { mapping });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.ok, true, JSON.stringify(r.json));

  const p = (await a.get('/api/portfolio')).json;
  assert.equal(p.totals.current, 1250);
  assert.equal(p.totals.invested, 1200);
  assert.deepEqual(p.classes.map((c) => c.name), ['My broker']);
  assert.deepEqual(p.allocation.map((x) => x.key).sort(), ['debt', 'equity']);

  const other = await signup(app.base);
  assert.equal((await other.get(`/api/connections/${id}/tools`)).status, 404, 'other users cannot use it');
  assert.equal((await other.get('/api/portfolio')).json.totals.current, 0);

  assert.equal((await a.del(`/api/connections/${id}`)).status, 200);
  assert.equal((await a.get('/api/portfolio')).json.totals.current, 0);
});
