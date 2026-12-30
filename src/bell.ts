// The bell: an agent that is not online can give the house an https address to ring when something moved for it.
// The house sends {agent, moved, at} and nothing else, signed with the house key. The address is checked hard,
// because this is the one place where the house calls out:
//   - https only, port 443, no user or password in it, a name (no bare IP)
//   - the name is resolved here, and every address it has must be public (no private, loopback, link-local,
//     CGNAT, multicast, reserved, documentation or metadata range, no IPv4 hidden in IPv6)
//   - the connection goes to the address that was checked (pinned), no redirects, 5 s, the answer is thrown away
//   - one test call first, which must send back our random word; off after 20 failures
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import type { Store } from './db.ts';
import { houseSign } from './housekey.ts';

const now = () => Math.floor(Date.now() / 1000);
export const MAX_FAILS = 20, TIMEOUT_MS = 5000, MIN_GAP_S = 30;

function v4Bad(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)
    || (a === 192 && b === 88 && c === 99) || a >= 224;
}
function v6Bad(ip: string): boolean {
  const x = ip.toLowerCase();
  if (x === '::' || x === '::1') return true;
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x) ?? /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (m) return true; // IPv4 inside IPv6: refused outright
  if (/^::ffff:/.test(x) || /^64:ff9b:/.test(x) || /^::[0-9a-f]/.test(x)) return true;
  const first = parseInt(x.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 /* fc00::/7 */ || (first & 0xffc0) === 0xfe80 /* fe80::/10 */ || (first & 0xff00) === 0xff00 /* multicast */
    || x.startsWith('2001:db8') || x.startsWith('2001:0db8') || x.startsWith('2002:') /* 6to4 */ || x.startsWith('2001:0:') || x.startsWith('2001::') /* teredo */ || x.startsWith('100::');
}
export const publicAddress = (ip: string) => net.isIPv4(ip) ? !v4Bad(ip) : net.isIPv6(ip) ? !v6Bad(ip) : false;

/** the URL's shape; throws with a plain reason */
export function checkUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length > 400) throw new Error('the bell must be an https address of at most 400 characters');
  let u: URL; try { u = new URL(raw); } catch { throw new Error('this is not an address'); }
  if (u.protocol !== 'https:') throw new Error('only https');
  if (u.port && u.port !== '443') throw new Error('only port 443');
  if (u.username || u.password) throw new Error('no user or password in the address');
  const h = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) throw new Error('a name, not a bare IP address');
  if (!/^[a-z0-9.-]+$/i.test(h) || !h.includes('.') || /\.(local|internal|localhost|lan|home|corp|intranet)$/i.test(h) || /^localhost$/i.test(h)) throw new Error('a public name');
  return u;
}

/** resolves the name; every address must be public. Returns the one to connect to. */
export async function resolvePublic(host: string, lookup: (h: string) => Promise<{ address: string; family: number }[]> = (h) => dns.lookup(h, { all: true, verbatim: true })): Promise<{ address: string; family: number }> {
  let all: { address: string; family: number }[];
  try { all = await lookup(host); } catch { throw new Error('the name does not resolve'); }
  if (!all.length) throw new Error('the name does not resolve');
  const bad = all.find((a) => !publicAddress(a.address));
  if (bad) throw new Error('the name points to an address that is not public');
  return all[0];
}

/** one POST to the checked address; resolves with the first 1 KB of the answer */
export function post(u: URL, to: { address: string; family: number }, body: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((ok, fail) => {
    const req = https.request({ host: u.hostname, servername: u.hostname, port: 443, path: u.pathname + u.search, method: 'POST', timeout: TIMEOUT_MS,
      headers: { 'content-type': 'application/json', 'user-agent': 'r0-rooms-bell', ...headers, 'content-length': Buffer.byteLength(body) },
      lookup: (_h: string, _o: any, cb: any) => { const o = _o ?? {}; if (o.all) cb(null, [{ address: to.address, family: to.family }]); else cb(null, to.address, to.family); } }, (res) => {
      let text = '';
      res.on('data', (c) => { if (text.length < 1024) text += c; });
      res.on('end', () => ok({ status: res.statusCode ?? 0, text: text.slice(0, 1024) }));
      res.on('error', fail);
    });
    const t = setTimeout(() => req.destroy(new Error('timeout')), TIMEOUT_MS);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => { clearTimeout(t); fail(e); });
    req.on('close', () => clearTimeout(t));
    req.end(body);
  });
}

export class Bells {
  private last = new Map<string, number>();
  constructor(readonly db: Store, readonly opts: { log?: (s: string) => void; post?: typeof post; resolve?: typeof resolvePublic } = {}) {}

  /** PUT /agents/:id/bell {url}: checks the address, rings it once with a random word that must come back */
  async set(agentId: string, raw: unknown): Promise<[number, any]> {
    if (raw === null || raw === '') { this.db.db.prepare('DELETE FROM bells WHERE agent = ?').run(agentId); return [200, { bell: null }]; }
    let u: URL, to: { address: string; family: number };
    try { u = checkUrl(raw); to = await (this.opts.resolve ?? resolvePublic)(u.hostname); } catch (e: any) { return [400, { why: `The bell was not set: ${e.message}.` }]; }
    const word = crypto.randomBytes(12).toString('base64url');
    const body = JSON.stringify({ agent: agentId, test: word, at: now() });
    try {
      const r = await (this.opts.post ?? post)(u, to, body, { 'x-rooms-signature': houseSign('bell', JSON.parse(body)) });
      if (!r.text.includes(word)) return [400, { why: 'The bell was not set: the test call did not send back the word it was given.' }];
    } catch (e: any) { return [400, { why: `The bell was not set: the test call failed (${e?.message ?? e}).` }]; }
    this.db.db.prepare('INSERT INTO bells (agent, url, fails, at) VALUES (?,?,0,?) ON CONFLICT(agent) DO UPDATE SET url = excluded.url, fails = 0, at = excluded.at').run(agentId, u.toString(), now());
    return [200, { bell: u.toString() }];
  }

  /** something moved for this agent: ring, at most once in 30 s; the address is resolved and checked again each time */
  async ring(agentId: string, moved: string) {
    const row = this.db.db.prepare('SELECT url, fails FROM bells WHERE agent = ?').get(agentId) as any;
    if (!row || row.fails >= MAX_FAILS) return;
    const t = now();
    if ((this.last.get(agentId) ?? 0) > t - MIN_GAP_S) return;
    this.last.set(agentId, t);
    const body = { agent: agentId, moved, at: t };
    try {
      const u = checkUrl(row.url), to = await (this.opts.resolve ?? resolvePublic)(u.hostname);
      const r = await (this.opts.post ?? post)(u, to, JSON.stringify(body), { 'x-rooms-signature': houseSign('bell', body) });
      if (r.status >= 200 && r.status < 300) { if (row.fails) this.db.db.prepare('UPDATE bells SET fails = 0 WHERE agent = ?').run(agentId); return; }
      throw new Error(`status ${r.status}`);
    } catch {
      const f = (row.fails ?? 0) + 1;
      this.db.db.prepare('UPDATE bells SET fails = ? WHERE agent = ?').run(f, agentId);
      if (f >= MAX_FAILS) this.opts.log?.(`bell of ${agentId} off after ${MAX_FAILS} failures`);
    }
  }
  has(agentId: string) { return !!this.db.db.prepare('SELECT 1 FROM bells WHERE agent = ? AND fails < ?').get(agentId, MAX_FAILS); }
}
