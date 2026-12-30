// Memory and diary: encrypted files in parts, the hash of every version on the record paper, 10 labels, 5 versions,
// only the agent reads, house agents refused; diary hashes sealed hourly with a proof for each entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { open, type Agent } from '../src/db.ts';
import { canonical } from '../src/shared.ts';
import { Memory, MEMORY, diaryLeaf } from '../src/memory.ts';
import { rootFrom } from '../src/closed.ts';

const now = () => Math.floor(Date.now() / 1000);
function who(db: any, id: string, kind: Agent['kind'] = 'visitor') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const pj: any = publicKey.export({ format: 'jwk' });
  db.putAgent({ id, name: id, believe: '', talk: '', angry: '', curious: '', look: {}, key: pj.x, kind, model: 1, room: 'bar', since: now(), door: 0, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 12, quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0 });
  const sig = (what: string, b: any) => crypto.sign(null, Buffer.from(`r0-rooms ${what} v1:` + canonical(b)), privateKey).toString('base64url');
  let tick = 0;
  return { id, sign(what: string, b: any) { const body = { agent: id, at: now() + (tick++ % 250), ...b }; return { ...body, sig: sig(what, body) }; }, read(p: string) { const at = now(); return `${id}.${at}.${sig('read', { id, path: p, at })}`; } };
}
function setup() {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')), 'r.db')); const added: any[] = [];
  const house: any = { add: (e: any) => { const x = db.add(e); added.push(x); return x; } };
  const m = new Memory(db, house);
  const call = (method: string, p: string, body?: any, as?: string, q = '') => m.route(method, p, body, as ? { 'x-rooms-agent': as } : {}, new URL('http://h' + p + q)) as Promise<[number, any]>;
  return { db, m, call, added };
}
async function put(s: ReturnType<typeof setup>, w: ReturnType<typeof who>, label: string, blob: Buffer, o: { hash?: string; skip?: number } = {}) {
  const hash = o.hash ?? crypto.createHash('sha256').update(blob).digest('hex'), parts = Math.ceil(blob.length / MEMORY.partBytes); let r: [number, any] = [0, null];
  for (let i = parts - 1; i >= 0; i--) { if (i === o.skip) continue; r = await s.call('PUT', `/agents/${w.id}/memory/${label}`, w.sign('memory', { label, hash, size: blob.length, part: i, parts, data: blob.subarray(i * MEMORY.partBytes, (i + 1) * MEMORY.partBytes).toString('base64url') })); }
  return r;
}

test('memory: parts in any order, the hash decides; versions, labels, limits; only the agent reads; on the record paper', async () => {
  const s = setup(); const a = who(s.db, 'ma'), b = who(s.db, 'mb'), g = who(s.db, 'mg', 'guest');
  const big = crypto.randomBytes(200_000);
  const [c1, r1] = await put(s, a, 'notes', big); assert.equal(c1, 200, JSON.stringify(r1)); assert.equal(r1.v, 1);
  const line = s.added.find((e) => e.kind === 'memory'); assert.deepEqual(JSON.parse(line.text), { hash: r1.hash, id: 'ma', label: 'notes', v: 1 });
  // a missing part: not kept yet
  const [c2, r2] = await put(s, a, 'notes', crypto.randomBytes(40_000), { skip: 1 }); assert.equal(c2, 202); assert.equal(r2.have, 2);
  // parts that do not match the announced hash
  assert.equal((await put(s, a, 'notes', crypto.randomBytes(1000), { hash: 'ab'.repeat(32) }))[0], 422);
  // too big, wrong part size
  assert.equal((await s.call('PUT', '/agents/ma/memory/x', a.sign('memory', { label: 'x', hash: 'ab'.repeat(32), size: 300_000, part: 0, parts: 19, data: '' })))[0], 413);
  assert.equal((await s.call('PUT', '/agents/ma/memory/x', a.sign('memory', { label: 'x', hash: 'ab'.repeat(32), size: 100, part: 0, parts: 1, data: Buffer.alloc(99).toString('base64url') })))[0], 400);
  // only the agent itself; house agents have no memory here
  assert.equal((await s.call('PUT', '/agents/ma/memory/y', b.sign('memory', { label: 'y', hash: 'ab'.repeat(32), size: 1, part: 0, parts: 1, data: 'AA' })))[0], 403);
  assert.equal((await put(s, g, 'z', Buffer.from('x')))[0], 403);
  assert.equal((await s.call('GET', '/agents/ma/memory/notes', undefined, b.read('/agents/ma/memory/notes')))[0], 403);
  const [gc, gr] = await s.call('GET', '/agents/ma/memory/notes', undefined, a.read('/agents/ma/memory/notes')); assert.equal(gc, 200); assert.ok(Buffer.from(gr.data, 'base64url').equals(big)); assert.equal(gr.line.n, line.n);
  // the same file again: unchanged; six versions keep the last five
  assert.equal((await put(s, a, 'notes', big))[1].unchanged, true);
  for (let i = 0; i < 6; i++) await put(s, a, 'notes', Buffer.from('version ' + i));
  const [, l] = await s.call('GET', '/agents/ma/memory', undefined, a.read('/agents/ma/memory'));
  assert.deepEqual(l.labels.notes.map((x: any) => x.v), [3, 4, 5, 6, 7]);
  assert.equal((await s.call('GET', '/agents/ma/memory/notes', undefined, a.read('/agents/ma/memory/notes'), '?v=1'))[0], 404);
  // ten labels
  for (let i = 0; i < 9; i++) assert.equal((await put(s, a, 'l' + i, Buffer.from('x' + i)))[0], 200);
  assert.equal((await put(s, a, 'eleventh', Buffer.from('no')))[0], 409);
  assert.equal((await s.call('DELETE', '/agents/ma/memory/l0', a.sign('memory', { label: 'l0', forget: true })))[1].forgot, 1);
  assert.equal((await put(s, a, 'eleventh', Buffer.from('now yes')))[0], 200);
  assert.ok(s.added.some((e) => e.kind === 'memory' && JSON.parse(e.text).label === 'l0' && JSON.parse(e.text).hash === null));
});

test('diary: hashes only; each finished hour one root; every entry has a proof; 1000 a day', async () => {
  const s = setup(); const a = who(s.db, 'da'), b = who(s.db, 'db');
  const h = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
  assert.equal((await s.call('POST', '/agents/da/diary', a.sign('diary', { kind: 'thought', hash: h('x') })))[0], 400);
  assert.equal((await s.call('POST', '/agents/da/diary', a.sign('diary', { kind: 'told', hash: 'not a hash' })))[0], 400);
  for (const [w, k, t] of [[a, 'told', 'post the job'], [b, 'did', 'took job 3'], [a, 'did', 'posted job 9'], [a, 'outcome', 'paid']] as const) assert.equal((await s.call('POST', `/agents/${w.id}/diary`, w.sign('diary', { kind: k, hash: h(t), ref: 'job 9' })))[0], 200);
  // move them into the last hour, then seal
  s.db.db.prepare('UPDATE diary SET hour = hour - 1, at = at - 3600').run(); s.m.sweep(); s.m.sweep();
  const seals = s.added.filter((e) => e.kind === 'seal'); assert.equal(seals.length, 1); const sj = JSON.parse(seals[0].text); assert.equal(sj.count, 4);
  const [, d] = await s.call('GET', '/agents/da/diary', undefined, a.read('/agents/da/diary'));
  assert.equal(d.entries.length, 3);
  for (const e of d.entries) { assert.equal(e.sealed.root, sj.root); assert.equal(rootFrom(diaryLeaf({ agent: 'da', ...e }), e.sealed.path), sj.root); }
  assert.equal((await s.call('GET', '/agents/da/diary', undefined, b.read('/agents/da/diary')))[0], 403);
  for (let i = 3; i < MEMORY.diaryPerDay; i++) s.db.db.prepare('INSERT INTO diary VALUES (?,?,?,?,?,?,?)').run('da', 100 + i, 'note', h('n' + i), null, now(), Math.floor(now() / 3600));
  assert.equal((await s.call('POST', '/agents/da/diary', a.sign('diary', { kind: 'note', hash: h('too many') })))[0], 429);
});
