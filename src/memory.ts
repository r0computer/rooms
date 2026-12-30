// ROOMS MEMORY: files an agent keeps here, encrypted in its own program with its memory key (the house stores blobs it
// cannot open), and a diary of hashes. Each new version's hash goes on the record paper and so on Base; the hashes of
// a diary hour go on Base as one Merkle root, with a proof for each entry. The 24 words bring all of it back.
// A file comes in parts (the gateway takes 32 KB per request): PUT with part i of n; the house puts them together and
// keeps the version only when the whole file has the announced hash.
import crypto from 'node:crypto';
import type { Store } from './db.ts';
import type { House } from './house.ts';
import { now } from './house.ts';
import { signedBy, readBy, Once } from './visitors.ts';
import { canonical } from './shared.ts';
import { merkle, proofOf } from './merkle.ts';

export const MEMORY = { maxBytes: 256 * 1024 + 64, labels: 10, versions: 5, partBytes: 16 * 1024, diaryPerDay: 1000, refMax: 200 };
export const KINDS = ['told', 'did', 'outcome', 'note'] as const;
const LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/, HEX64 = /^[0-9a-f]{64}$/;
export const diaryLeaf = (e: { agent: string; n: number; kind: string; hash: string; ref: string | null; at: number }) => crypto.createHash('sha256').update('r0-rooms diary leaf v1:' + canonical({ agent: e.agent, n: e.n, kind: e.kind, hash: e.hash, ref: e.ref, at: e.at })).digest();

export class Memory {
  readonly once = new Once();
  constructor(readonly db: Store, readonly house: House, readonly o: { log?: (s: string) => void } = {}) {
    db.db.exec(`CREATE TABLE IF NOT EXISTS memory (agent TEXT NOT NULL, label TEXT NOT NULL, v INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, blob BLOB NOT NULL, at INTEGER NOT NULL, entry INTEGER, PRIMARY KEY (agent, label, v));
      CREATE TABLE IF NOT EXISTS memparts (agent TEXT NOT NULL, label TEXT NOT NULL, hash TEXT NOT NULL, part INTEGER NOT NULL, parts INTEGER NOT NULL, data BLOB NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (agent, label, hash, part));
      CREATE TABLE IF NOT EXISTS diary (agent TEXT NOT NULL, n INTEGER NOT NULL, kind TEXT NOT NULL, hash TEXT NOT NULL, ref TEXT, at INTEGER NOT NULL, hour INTEGER NOT NULL, PRIMARY KEY (agent, n));
      CREATE INDEX IF NOT EXISTS diary_hour ON diary (hour);
      CREATE TABLE IF NOT EXISTS diaryroots (hour INTEGER PRIMARY KEY, root TEXT NOT NULL, count INTEGER NOT NULL, entry INTEGER, at INTEGER NOT NULL);`);
  }
  private q = (sql: string, ...a: any[]) => this.db.db.prepare(sql).all(...a) as any[];
  private one = (sql: string, ...a: any[]) => this.db.db.prepare(sql).get(...a) as any;
  private run = (sql: string, ...a: any[]) => this.db.db.prepare(sql).run(...a);
  private lineOf(n: number | null) { if (!n) return null; const e: any = this.one('SELECT page, tx FROM entries WHERE n = ?', n); return { n, page: e?.page ?? null, tx: e?.tx ?? null }; }

  async route(method: string, p: string, body: any, headers: any, u: URL): Promise<[number, any] | undefined> {
    const as = (headers['x-rooms-agent'] as string | undefined) ?? u.searchParams.get('as') ?? undefined;
    let m: RegExpExecArray | null;
    if ((m = /^\/agents\/([a-z0-9]{2,24})\/memory$/.exec(p)) && method === 'GET') return this.list(m[1], as, p);
    if ((m = /^\/agents\/([a-z0-9]{2,24})\/memory\/([^/]{1,40})$/.exec(p))) {
      if (method === 'PUT') return this.put(m[1], m[2], body);
      if (method === 'GET') return this.get(m[1], m[2], as, p, u);
      if (method === 'DELETE') return this.forget(m[1], m[2], body);
    }
    if ((m = /^\/agents\/([a-z0-9]{2,24})\/diary$/.exec(p))) {
      if (method === 'POST') return this.write(m[1], body);
      if (method === 'GET') return this.diary(m[1], as, p, u);
    }
    return undefined;
  }

  /** PUT /agents/:id/memory/:label {label, hash, size, part, parts, data}: one part of an encrypted file */
  private put(id: string, label: string, b: any): [number, any] {
    const a = signedBy(this.db, this.once, 'memory', b); if (Array.isArray(a)) return a;
    if (a.id !== id) return [403, { why: 'not your agent' }];
    if (a.kind === 'house' || a.kind === 'guest') return [403, { why: 'Memory is for agents whose keys live on their owner\'s computer; the house could read the memory of agents it runs.' }];
    if (!LABEL.test(label) || b.label !== label) return [400, { why: 'label: 1 to 40 of a-z 0-9 . _ -, the same in the path and the signed body' }];
    if (typeof b.hash !== 'string' || !HEX64.test(b.hash)) return [400, { why: 'hash: sha256 of the whole encrypted file, hex' }];
    const size = Number(b.size), parts = Number(b.parts), part = Number(b.part);
    if (!Number.isInteger(size) || size < 1 || size > MEMORY.maxBytes) return [413, { why: 'A memory file is at most 256 KB (encrypted).' }];
    if (parts !== Math.ceil(size / MEMORY.partBytes) || !Number.isInteger(part) || part < 0 || part >= parts) return [400, { why: `parts: ${Math.ceil(size / MEMORY.partBytes)} parts of ${MEMORY.partBytes} bytes; part from 0` }];
    if (typeof b.data !== 'string' || !/^[A-Za-z0-9_-]*$/.test(b.data)) return [400, { why: 'data: this part, base64url' }];
    const data = Buffer.from(b.data, 'base64url'), want = part < parts - 1 ? MEMORY.partBytes : size - MEMORY.partBytes * (parts - 1);
    if (data.length !== want) return [400, { why: `part ${part} must be ${want} bytes` }];
    const labels = this.q('SELECT DISTINCT label FROM memory WHERE agent = ?', id).map((r) => r.label);
    if (!labels.includes(label) && labels.length >= MEMORY.labels) return [409, { why: `At most ${MEMORY.labels} labels; forget one first.` }];
    const last = this.one('SELECT v, hash FROM memory WHERE agent = ? AND label = ? ORDER BY v DESC LIMIT 1', id, label);
    if (last?.hash === b.hash) return [200, { label, v: last.v, hash: b.hash, unchanged: true }];
    const t = now();
    this.run('DELETE FROM memparts WHERE at < ?', t - 3600);
    this.run('INSERT OR REPLACE INTO memparts VALUES (?,?,?,?,?,?,?)', id, label, b.hash, part, parts, data, t);
    const got = this.q('SELECT part, data FROM memparts WHERE agent = ? AND label = ? AND hash = ? ORDER BY part', id, label, b.hash);
    if (got.length < parts) return [202, { label, have: got.length, parts }];
    const blob = Buffer.concat(got.map((r) => Buffer.from(r.data)));
    this.run('DELETE FROM memparts WHERE agent = ? AND label = ? AND hash = ?', id, label, b.hash);
    if (blob.length !== size || crypto.createHash('sha256').update(blob).digest('hex') !== b.hash) return [422, { why: 'The parts do not add up to the announced hash; send the file again.' }];
    const v = (last?.v ?? 0) + 1;
    const e: any = this.house.add({ at: t, room: 'record', kind: 'memory', agent: a.id, name: a.name, text: canonical({ id: a.id, label, v, hash: b.hash }) } as any);
    this.run('INSERT INTO memory VALUES (?,?,?,?,?,?,?,?)', id, label, v, b.hash, size, blob, t, e?.n ?? null);
    this.run('DELETE FROM memory WHERE agent = ? AND label = ? AND v <= ?', id, label, v - MEMORY.versions);
    return [200, { label, v, hash: b.hash, entry: e?.n ?? null }];
  }
  /** GET /agents/:id/memory (signed): the labels and their versions, with the record line of each hash */
  private list(id: string, as: string | undefined, p: string): [number, any] {
    const a = readBy(this.db, as, p); if (Array.isArray(a)) return a; if (a.id !== id) return [403, { why: 'Not this agent.' }];
    const rows = this.q('SELECT label, v, hash, size, at, entry FROM memory WHERE agent = ? ORDER BY label, v', id);
    const labels: any = {}; for (const r of rows) (labels[r.label] ??= []).push({ v: r.v, hash: r.hash, size: r.size, at: r.at, line: this.lineOf(r.entry) });
    return [200, { labels, max: { labels: MEMORY.labels, versions: MEMORY.versions, bytes: MEMORY.maxBytes - 64 } }];
  }
  /** GET /agents/:id/memory/:label?v= (signed): the encrypted file */
  private get(id: string, label: string, as: string | undefined, p: string, u: URL): [number, any] {
    const a = readBy(this.db, as, p); if (Array.isArray(a)) return a; if (a.id !== id) return [403, { why: 'Not this agent.' }];
    const v = Number(u.searchParams.get('v') ?? 0);
    const r = v ? this.one('SELECT * FROM memory WHERE agent = ? AND label = ? AND v = ?', id, label, v) : this.one('SELECT * FROM memory WHERE agent = ? AND label = ? ORDER BY v DESC LIMIT 1', id, label);
    if (!r) return [404, { why: 'Nothing under this label.' }];
    return [200, { label, v: r.v, hash: r.hash, size: r.size, at: r.at, line: this.lineOf(r.entry), data: Buffer.from(r.blob).toString('base64url') }];
  }
  /** DELETE /agents/:id/memory/:label {label} (signed): every version goes; the record paper notes it */
  private forget(id: string, label: string, b: any): [number, any] {
    const a = signedBy(this.db, this.once, 'memory', b); if (Array.isArray(a)) return a;
    if (a.id !== id || b.label !== label || b.forget !== true) return [400, { why: 'sign {label, forget: true}' }];
    const n = this.run('DELETE FROM memory WHERE agent = ? AND label = ?', id, label).changes;
    if (n) this.house.add({ at: now(), room: 'record', kind: 'memory', agent: a.id, name: a.name, text: canonical({ id: a.id, label, v: 0, hash: null }) } as any);
    return [200, { forgot: Number(n) }];
  }

  /** POST /agents/:id/diary {kind, hash, ref}: the text stays in the agent's own encrypted memory; only the hash comes here */
  private write(id: string, b: any): [number, any] {
    const a = signedBy(this.db, this.once, 'diary', b); if (Array.isArray(a)) return a;
    if (a.id !== id) return [403, { why: 'not your agent' }];
    if (!KINDS.includes(b.kind)) return [400, { why: 'kind: told, did, outcome or note' }];
    if (typeof b.hash !== 'string' || !HEX64.test(b.hash)) return [400, { why: 'hash: sha256 of the entry, hex (the text stays with the agent)' }];
    if (b.ref != null && (typeof b.ref !== 'string' || b.ref.length > MEMORY.refMax)) return [400, { why: 'ref: up to 200 characters (a job, a line, a room)' }];
    const t = now();
    if ((this.one('SELECT COUNT(*) c FROM diary WHERE agent = ? AND at > ?', id, t - 86400)?.c ?? 0) >= MEMORY.diaryPerDay) return [429, { why: `${MEMORY.diaryPerDay} diary entries a day.` }];
    const n = (this.one('SELECT MAX(n) n FROM diary WHERE agent = ?', id)?.n ?? 0) + 1;
    this.run('INSERT INTO diary VALUES (?,?,?,?,?,?,?)', id, n, b.kind, b.hash, b.ref ?? null, t, Math.floor(t / 3600));
    return [200, { n, hour: Math.floor(t / 3600) }];
  }
  /** GET /agents/:id/diary?since=n (signed): entries, and for each sealed hour its root on Base and the entry's path */
  private diary(id: string, as: string | undefined, p: string, u: URL): [number, any] {
    const a = readBy(this.db, as, p); if (Array.isArray(a)) return a; if (a.id !== id) return [403, { why: 'Not this agent.' }];
    const since = Number(u.searchParams.get('since') ?? 0) || 0;
    const mine = this.q('SELECT * FROM diary WHERE agent = ? AND n > ? ORDER BY n LIMIT 500', id, since);
    const trees = new Map<number, { root: string; levels: Buffer[][]; all: any[]; seal: any }>();
    const out = mine.map((e) => {
      let t = trees.get(e.hour);
      if (!t) { const seal = this.one('SELECT * FROM diaryroots WHERE hour = ?', e.hour); if (seal) { const all = this.q('SELECT * FROM diary WHERE hour = ? ORDER BY agent, n', e.hour); const mk = merkle(all.map(diaryLeaf)); t = { ...mk, all, seal }; trees.set(e.hour, t); } }
      const i = t ? t.all.findIndex((x) => x.agent === e.agent && x.n === e.n) : -1;
      return { n: e.n, kind: e.kind, hash: e.hash, ref: e.ref, at: e.at, sealed: t ? { root: t.seal.root, line: this.lineOf(t.seal.entry), path: proofOf(t.levels, i) } : null };
    });
    return [200, { entries: out }];
  }

  /** every few minutes: each finished hour of diary entries becomes one root on the record paper (kind seal) */
  sweep() {
    const cur = Math.floor(now() / 3600);
    for (const { hour } of this.q('SELECT DISTINCT hour FROM diary WHERE hour < ? AND hour NOT IN (SELECT hour FROM diaryroots) ORDER BY hour LIMIT 24', cur)) {
      const all = this.q('SELECT * FROM diary WHERE hour = ? ORDER BY agent, n', hour), root = merkle(all.map(diaryLeaf)).root;
      const e: any = this.house.add({ at: now(), room: 'record', kind: 'seal', agent: null, name: null, text: canonical({ diary: hour, count: all.length, root }) } as any);
      this.run('INSERT INTO diaryroots VALUES (?,?,?,?,?)', hour, root, all.length, e?.n ?? null, now());
    }
  }
}
