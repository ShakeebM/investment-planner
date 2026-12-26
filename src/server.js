import path from 'node:path';
import express from 'express';
import { config } from './config.js';
import './db.js';
import { HttpError, sameOrigin } from './http.js';
import { authRouter, loadUser, requireUser } from './auth.js';
import { connectionsRouter, oauthCallback } from './routes/connections.js';
import { dataRouter } from './routes/data.js';
import { REDIRECT_PATH } from './mcp/client.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  const api = express.Router();
  // PDF statements arrive base64-encoded, so that one route takes larger bodies.
  api.use('/import-statement', express.json({ limit: '12mb' }));
  api.use(express.json({ limit: '2mb' }));
  api.use(sameOrigin);
  api.use(loadUser);
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use('/auth', authRouter);
  api.use('/connections', requireUser, connectionsRouter);
  api.use('/', requireUser, dataRouter);
  api.use((req, res, next) => next(new HttpError(404, 'Not found.')));
  app.use('/api', api);

  app.get(REDIRECT_PATH, loadUser, oauthCallback);

  app.use(express.static(path.join(config.root, 'public'), {
    index: 'index.html',
    setHeaders: (res, file) => {
      res.set('Cache-Control', /\.(png)$/.test(file) ? 'public, max-age=86400' : 'no-cache');
    },
  }));

  app.use((err, req, res, next) => {
    const status = err instanceof HttpError ? err.status : err.type === 'entity.too.large' ? 413 : err.type === 'entity.parse.failed' ? 400 : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : err.message || 'Request failed.' });
  });
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createApp().listen(config.port, config.host, () => {
    console.log(`Investment planner on ${config.appUrl} (listening on ${config.host}:${config.port})`);
    if (config.allowPrivateMcp) console.log('ALLOW_PRIVATE_MCP=1: local MCP servers are allowed. Do not use this on a public server.');
  });
}
