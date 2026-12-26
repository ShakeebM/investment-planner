// Outgoing requests to MCP servers that users add. Anyone can sign up and type a URL, so the server
// must never be talked into calling its own machine or private network (SSRF). Every hostname is
// checked when the connection is opened, which also covers DNS answers that change between calls.
import dns from 'node:dns';
import net from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { config } from './config.js';

const BLOCKED = new net.BlockList();
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(addr, bits, 'ipv4');
for (const [addr, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32],
  ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) BLOCKED.addSubnet(addr, bits, 'ipv6');

export function isBlockedIp(ip) {
  const family = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null;
  if (!family) return true;
  // IPv4 written as IPv6 (::ffff:a.b.c.d) is refused outright; BlockList would match every IPv4 against it.
  if (family === 'ipv6' && new URL(`http://[${ip}]/`).hostname.startsWith('[::ffff:')) return true;
  return BLOCKED.check(ip, family);
}

export class UrlRejected extends Error {}

// Checks the shape of a URL a user typed. The address check happens again on every connection.
export function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new UrlRejected('That is not a valid URL.'); }
  if (u.username || u.password) throw new UrlRejected('Put credentials in the token field, not in the URL.');
  if (u.protocol !== 'https:' && !(config.allowPrivateMcp && u.protocol === 'http:')) {
    throw new UrlRejected('The server address must start with https://');
  }
  if (!config.allowPrivateMcp) {
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isBlockedIp(host)) throw new UrlRejected('Private and local network addresses are not allowed.');
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new UrlRejected('Local network names are not allowed.');
  }
  u.hash = '';
  return u;
}

function guardedLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const bad = addrs.find((a) => isBlockedIp(a.address));
    if (bad) return cb(new UrlRejected(`${hostname} points to a private address, which is not allowed.`));
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

const agent = new Agent({
  connect: config.allowPrivateMcp ? {} : { lookup: guardedLookup },
  headersTimeout: 30_000,
  bodyTimeout: 60_000,
  connections: 32,
});

const MAX_REDIRECTS = 3;

// fetch() for anything a user's connection asks for. Redirects are followed by hand so each hop is
// checked too; responses are capped by the timeouts above.
export async function safeFetch(input, init = {}) {
  let url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  let opts = { ...init, dispatcher: agent, redirect: 'manual' };
  for (let hop = 0; ; hop++) {
    checkUrl(url);
    const res = await undiciFetch(url, opts);
    if (res.status >= 300 && res.status < 400 && res.headers.get('location') && hop < MAX_REDIRECTS) {
      url = new URL(res.headers.get('location'), url).toString();
      if (res.status === 303) opts = { ...opts, method: 'GET', body: undefined };
      continue;
    }
    return res;
  }
}
