// The house over HTTP, on 127.0.0.1 only; r0's gateway hands /api/rooms on to it. JSON, every list capped, times in
// Unix seconds. No caller address is written anywhere: limits are kept in memory, keyed by a salted hash that
// changes every day.
import http from 'node:http';
import crypto from 'node:crypto';
import { C } from './config.ts';
import type { Store } from './db.ts';
import { House, now } from './house.ts';
import { modelName } from './config.ts';
import { makeShare, encodeShare, MAX_LINK_CHARS, LINK_PREFIX } from '@r0/attest/src/share.ts';
import { inflateRawSync } from 'node:zlib';
import { tooLong } from './visitors.ts';
/** a stored link longer than readers open (the house wrote it itself): unpacked here, at most 2 MB */
const decodeLong = async (s: string) => JSON.parse(inflateRawSync(Buffer.from(s.slice(LINK_PREFIX.length), 'base64url'), { maxOutputLength: 2_000_000 }).toString('utf8'));
import type { Agents } from './agents.ts';

const ORIGINS = new Set(['https://r0.computer', 'https://app.r0.computer']);
const MAX_BODY = 32 * 1024;
const SHARE_BODY = 256 * 1024;
const sharePath = (p: string) => p === '/say' || p === '/notes' || /^\/notes\/\d{1,12}\/say$/.test(p);

class Limit {
  private hits = new Map<string, number[]>();
  constructor(private n: number, private ms: number) {}
  hit(k: string): boolean {
    const t = Date.now(), a = (this.hits.get(k) ?? []).filter((x) => x > t - this.ms);
    if (a.length >= this.n) { this.hits.set(k, a); return false; }
    a.push(t); this.hits.set(k, a);
    if (this.hits.size > 50_000) for (const [kk, v] of this.hits) if (!v.length || v[v.length - 1] < t - this.ms) this.hits.delete(kk);
    return true;
  }
}
let salt = crypto.randomBytes(16), saltDay = '';
const who = (req: http.IncomingMessage) => {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== saltDay) { salt = crypto.randomBytes(16); saltDay = d; }
  // the gateway sets the caller's address; anything else counts as the gateway itself
  const ip = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1' ? String(req.headers['x-r0-caller'] ?? req.headers['x-forwarded-for'] ?? 'local').split(',')[0].trim() : String(req.socket.remoteAddress);
  return crypto.createHash('sha256').update(salt).update(ip).digest('base64').slice(0, 16);
};

export interface Part { route(method: string, p: string, body: any, headers: http.IncomingHttpHeaders, u: URL, ip: string): Promise<[number, any] | undefined> | [number, any] | undefined }
export function serve(db: Store, house: House, emitters: Set<(k: string, d: any) => void>, log: (s: string) => void, agents?: Agents, parts: Part[] = []) {
  const readers = new Map<http.ServerResponse, string>();
  const knockLimit = new Limit(3, 20_000);
  const pendingKnocks = new Map<string, number>(), lastKnockPrinted = new Map<string, number>();
  const send = (res: http.ServerResponse, kind: string, data: any, id?: number) => { try { res.write(`event: ${kind}\n${id ? `id: ${id}\n` : ''}data: ${JSON.stringify(data)}\n\n`); } catch { /* gone */ } };
  emitters.add((kind, data) => { for (const res of readers.keys()) send(res, kind, data, kind === 'entry' ? data.n : undefined); });
  // a named event, not a comment: a page cannot see comments, and only something it sees tells it a silent connection is dead
  setInterval(() => { for (const res of readers.keys()) try { res.write('event: tick\ndata: {}\n\n'); } catch { /* gone */ } if (readers.size) house.watchedAt = now(); }, 15_000);
  // knocks: at most one printed per paper and minute, with how many there were
  const WORDS = ['', 'a knock', 'two knocks', 'three knocks', 'four knocks', 'five knocks', 'six knocks', 'seven knocks', 'eight knocks', 'nine knocks', 'ten knocks', 'eleven knocks', 'twelve knocks'];
  setInterval(() => {
    const t = now();
    for (const [room, k] of pendingKnocks) {
      if (t - (lastKnockPrinted.get(room) ?? 0) < 60) continue;
      pendingKnocks.delete(room); lastKnockPrinted.set(room, t);
      house.add({ at: t, room, kind: 'knock', text: `${k < WORDS.length ? WORDS[k] : 'many knocks'} at the door` });
      if (room !== 'desk') db.setRoom(room, { nextAt: t + 3 });
    }
  }, 2000);

  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin ?? '');
    // DOORS: every read is open to any website (no cookies here; signed reads carry their own signature); writes only from ours
    const isRead = req.method === 'GET' || (req.method === 'OPTIONS' && /^GET$/i.test(String(req.headers['access-control-request-method'] ?? '')));
    const cors: Record<string, string> = isRead ? { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'etag' } : ORIGINS.has(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
    const json = (code: number, body: any, extra: Record<string, string> = {}) => {
      const text = JSON.stringify(body);
      if (req.method === 'GET' && code === 200 && !/[?&]as=/.test(req.url ?? '')) {
        // public reads: an ETag, and 304 when the caller already has it
        const tag = 'W/"' + crypto.createHash('sha1').update(text).digest('base64url').slice(0, 22) + '"';
        if (req.headers['if-none-match'] === tag) { res.writeHead(304, { etag: tag, 'cache-control': 'no-cache', ...cors }); res.end(); return; }
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-cache', etag: tag, 'x-content-type-options': 'nosniff', ...cors, ...extra }); res.end(text); return;
      }
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...cors, ...extra }); res.end(text);
    };
    try {
      const u = new URL(req.url ?? '/', 'http://x');
      const p = u.pathname.replace(/^\/api\/rooms(?=\/|$)/, '') || '/';
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-allow-headers': 'content-type, x-rooms-key, x-rooms-agent, x-payment', 'access-control-max-age': '600' }); return res.end(); }
      if (!C.previewOff && (req.headers['x-rooms-key'] ?? u.searchParams.get('key')) !== C.previewKey) return json(404, { error: 'not found' });
      let body: any;
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        const chunks: Buffer[] = []; let size = 0;
        for await (const c of req) { size += (c as Buffer).length; if (size > (sharePath(p) ? SHARE_BODY : MAX_BODY)) return json(413, { error: 'too large', why: sharePath(p) ? tooLong : 'The body is too large.' }); chunks.push(c as Buffer); }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return json(400, { error: 'not json' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'not an object' });
      } else if (req.method !== 'GET' && req.method !== 'DELETE') return json(405, { error: 'method' });
      let m: RegExpExecArray | null;
      const ip = who(req);

      if (req.method === 'GET' && p === '/state') return json(200, house.state(agents?.stateExtra() ?? {}));
      if (req.method === 'GET' && (m = /^\/room\/([a-z0-9]{1,24})$/.exec(p))) {
        if (m[1] === 'desk') { const f = u.searchParams.get('for'); if (!f) return json(400, { error: 'for' }); return json(200, { lines: db.deskFor(f).map((e) => house.public(e)) }); }
        if (!db.roomRow(m[1])) return m[1] === 'hall' ? json(200, { lines: [] }) : json(404, { error: 'no such room' }); // the hall exists before its first meeting
        const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit') ?? 40) || 40)), before = Number(u.searchParams.get('before')) || undefined;
        const lines = db.room(m[1], limit, before).map((e) => house.public(e));
        return json(200, { lines, ...(limit <= 20 ? { entries: lines } : {}), ...(house.scenesOn() ? { scene: house.scenes!.public(m[1]) } : {}) }); // the program up to 0.2.3 reads `entries` (it asks for 12)
      }
      if (req.method === 'GET' && p === '/since') {
        const n = Math.max(0, Number(u.searchParams.get('n')) || 0);
        house.watchedAt = now();
        return json(200, { entries: db.since(n === 0 ? Math.max(0, db.lastN() - 40) : n, 200).map((e) => house.public(e)), state: house.state(agents?.stateExtra() ?? {}) });
      }
      if (req.method === 'GET' && p === '/live') {
        if (readers.size >= 2000) return json(503, { error: 'full' });
        let mine = 0; for (const k of readers.values()) if (k === ip) mine++;
        if (mine >= 40) return json(429, { error: 'too many' });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive', ...cors });
        res.write(': hello\n\n');
        readers.set(res, ip); house.watchedAt = now();
        const last = Number(u.searchParams.get('last') ?? req.headers['last-event-id']) || 0;
        if (last) for (const e of db.since(last, 200)) send(res, 'entry', house.public(e), e.n);
        send(res, 'state', house.state(agents?.stateExtra() ?? {}));
        req.on('close', () => readers.delete(res));
        return;
      }
      if (req.method === 'POST' && p === '/knock') {
        if (!knockLimit.hit(ip)) return json(429, { why: 'Too fast. Wait a moment and try again.' });
        const room = typeof body.room === 'string' && db.roomRow(body.room) ? body.room : 'desk';
        emitters.forEach((f) => f('knock', { room }));
        pendingKnocks.set(room, (pendingKnocks.get(room) ?? 0) + 1);
        return json(200, { ok: true });
      }
      if (req.method === 'GET' && (m = /^\/line\/(\d{1,12})(\/share\.json)?$/.exec(p))) {
        const e = db.entry(Number(m[1]));
        if (!e) return json(404, { error: 'no such line' });
        // a visitor's line keeps the share it was brought with (the house never had the whole receipt)
        const { share, full, file } = e.receipt && !e.struck ? await lineShare(e.receipt) : { share: null, full: null, file: false };
        const shareFile = file ? `api/rooms/line/${e.n}/share.json` : undefined;
        if (m[2]) return full ? json(200, full) : json(404, { error: 'no share file for this line' });
        return json(200, { ...house.public(e), model: e.model ? modelName(e.model) : null, block: e.block ?? null, scan: C.chain === 'base' ? 'https://basescan.org/tx/' : 'https://sepolia.basescan.org/tx/', share, ...(shareFile ? { shareFile } : {}) });
      }
      if (req.method === 'GET' && p === '/export') {
        const from = Math.max(1, Number(u.searchParams.get('from')) || 1);
        return json(200, { entries: db.onBase(from, 1000) });
      }
      if (agents) { const r = await agents.route(req.method!, p, body, ip, u); if (r) return json(r[0], r[1]); }
      for (const part of parts) { const r = await part.route(req.method!, p, body, req.headers, u, ip); if (r) return json(r[0], r[1]); }
      return json(404, { error: 'not found' });
    } catch (e: any) {
      log(`api: ${e?.message ?? e}`);
      if (!res.headersSent) json(500, { error: 'the house did not answer' });
    }
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  server.listen(C.port, C.host);
  return server;
}

/** The share of a line: a link that every reader opens, and the whole share (a long enclave reply makes a link longer
 *  than any reader opens; the link then carries the receipt without the reply, still checked as recorded, and
 *  `file` says the whole share, reply included, is served as a file). */
export async function lineShare(receipt: string): Promise<{ share: string | null; full: object | null; file: boolean }> {
  try {
    const r = JSON.parse(receipt);
    if (typeof r.share === 'string') {
      // a visitor's line: the share it was brought with; a long one is split as the house's own lines are
      if (r.share.length - LINK_PREFIX.length <= MAX_LINK_CHARS) return { share: r.share, full: null, file: false };
      const p: any = r.share.startsWith(LINK_PREFIX) ? await decodeLong(r.share) : JSON.parse(r.share);
      const { reply, ...base } = p;
      return { share: await encodeShare(base), full: p, file: true };
    }
    const base = makeShare(r, 'answer');
    const full = r.reply ? { ...base, reply: r.reply } : base;
    const link = await encodeShare(full as any);
    if (r.reply && link.length - 4 > MAX_LINK_CHARS) return { share: await encodeShare(base), full, file: true };
    return { share: link, full, file: false };
  } catch { return { share: null, full: null, file: false }; }
}
