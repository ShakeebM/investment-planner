import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = (msg) => new HttpError(400, msg);
export const notFound = (msg = 'Not found.') => new HttpError(404, msg);

// Small in-memory limiter: at most `max` hits per key in `windowMs`. Enough for one server process.
export function limiter({ max, windowMs }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();
  return (key) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return true; }
    h.n++;
    return h.n <= max;
  };
}

// Requests that change data must come from this app's own pages. Browsers always send Origin on
// these; SameSite cookies are the second layer.
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin !== config.appUrl) return next(new HttpError(403, 'Request blocked: it did not come from this app.'));
  next();
}

// Reads typed fields from a JSON body.
export const field = {
  str(v, name, { max = 200, required = false } = {}) {
    if (v == null || v === '') { if (required) throw bad(`${name} is required.`); return null; }
    if (typeof v !== 'string') throw bad(`${name} must be text.`);
    const s = v.trim();
    if (required && !s) throw bad(`${name} is required.`);
    if (s.length > max) throw bad(`${name} is too long (max ${max} characters).`);
    return s || null;
  },
  num(v, name, { min = -1e13, max = 1e13, required = false } = {}) {
    if (v == null || v === '') { if (required) throw bad(`${name} is required.`); return null; }
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[,₹\s]/g, ''));
    if (!Number.isFinite(n)) throw bad(`${name} must be a number.`);
    if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}.`);
    return n;
  },
  date(v, name, { required = false } = {}) {
    if (v == null || v === '') { if (required) throw bad(`${name} is required.`); return null; }
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw bad(`${name} must be a date (YYYY-MM-DD).`);
    return v;
  },
  bool(v) { return v === true || v === 1 || v === '1' || v === 'true'; },
  oneOf(v, name, options, fallback) {
    if (v == null || v === '') return fallback;
    if (!options.includes(v)) throw bad(`${name} must be one of: ${options.join(', ')}.`);
    return v;
  },
};
