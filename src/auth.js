import express from 'express';
import { db, tx } from './db.js';
import { config } from './config.js';
import { hashPassword, verifyPassword, dummyHash, randomToken, sha256, newId } from './crypto.js';
import { HttpError, bad, field, limiter } from './http.js';

const COOKIE = config.secureCookies ? '__Host-sid' : 'sid';
const SESSION_DAYS = 30;
const loginLimit = limiter({ max: 10, windowMs: 15 * 60_000 });
const signupLimit = limiter({ max: config.signupsPerHour, windowMs: 60 * 60_000 });

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(res, token, maxAgeSec) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.secureCookies) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function startSession(res, userId) {
  const token = randomToken(32);
  db.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha256(token), userId, Date.now() + SESSION_DAYS * 864e5);
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}

// Attaches req.user when the session cookie is valid.
export function loadUser(req, res, next) {
  const token = readCookie(req, COOKIE);
  if (token) {
    const row = db.prepare(`SELECT u.id, u.email, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
                            WHERE s.id_hash = ?`).get(sha256(token));
    if (row && row.expires_at > Date.now()) req.user = { id: row.id, email: row.email };
    req.sessionHash = sha256(token);
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in.'));
  next();
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) throw bad('Use a password of at least 10 characters.');
  if (pw.length > 200) throw bad('That password is too long.');
}

export const authRouter = express.Router();

authRouter.post('/signup', async (req, res) => {
  if (!config.signupOpen) throw new HttpError(403, 'Sign-up is closed on this server.');
  if (!signupLimit(req.ip)) throw new HttpError(429, 'Too many sign-ups from here. Try again later.');
  const email = field.str(req.body?.email, 'Email', { max: 254, required: true }).toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address.');
  checkPassword(req.body?.password);
  const hash = await hashPassword(req.body.password);
  const id = newId();
  try {
    db.prepare('INSERT INTO users (id, email, pass_hash) VALUES (?, ?, ?)').run(id, email, hash);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'An account with that email already exists. Log in instead.');
    throw e;
  }
  startSession(res, id);
  res.status(201).json({ user: { id, email } });
});

authRouter.post('/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!loginLimit(req.ip + '|' + email) || !loginLimit(req.ip)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.');
  const user = db.prepare('SELECT id, email, pass_hash FROM users WHERE email = ?').get(email);
  const ok = await verifyPassword(password, user ? user.pass_hash : await dummyHash());
  if (!user || !ok) throw new HttpError(401, 'Email or password is wrong.');
  startSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post('/logout', (req, res) => {
  if (req.sessionHash) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(req.sessionHash);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

authRouter.get('/me', (req, res) => {
  res.json({ user: req.user || null, signupOpen: config.signupOpen });
});

// Changing the password signs out every other device.
authRouter.post('/password', async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please log in.');
  const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(req.user.id);
  if (!(await verifyPassword(String(req.body?.current || ''), row.pass_hash))) throw new HttpError(403, 'Your current password is wrong.');
  checkPassword(req.body?.next);
  const hash = await hashPassword(req.body.next);
  tx(() => {
    db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hash, req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash != ?').run(req.user.id, req.sessionHash);
  });
  res.json({ ok: true });
});

// Deletes the account and everything in it (connections, tokens, holdings, goals).
authRouter.post('/delete-account', async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please log in.');
  const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(req.user.id);
  if (!(await verifyPassword(String(req.body?.password || ''), row.pass_hash))) throw new HttpError(403, 'Your password is wrong.');
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 3600_000).unref();
