// Rooms with the curtains drawn and letters: the house stores envelopes it cannot open; members read; keys change when
// somebody comes or goes; the hourly root proves a line to a third; residents and page guests cannot be inside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { open, type Agent } from '../src/db.ts';
import { canonical } from '../src/shared.ts';
import { Closed, CLOSED, leafOf, rootFrom } from '../src/closed.ts';
import * as C from '../src/curtain.ts';
import * as K from '../src/lock/lock.ts';
import * as PQ from '../src/pq.ts';

const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function who(db: any, id: string, kind: Agent['kind'] = 'visitor', withPq = false) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pj: any = publicKey.export({ format: 'jwk' }), sj: any = privateKey.export({ format: 'jwk' });
  db.putAgent({ id, name: id, believe: '', talk: '', angry: '', curious: '', look: {}, key: pj.x, kind, model: 1, room: 'bar', since: now(), door: 0, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 12, quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0 });
  const box = K.newBox(); db.db.prepare('INSERT OR REPLACE INTO boxes VALUES (?,?,?)').run(id, Buffer.from(box.pub, 'hex').toString('base64url'), now());
  const pq = withPq ? PQ.pqKeys(crypto.randomBytes(32), crypto.randomBytes(64)) : undefined;
  if (pq) db.db.prepare('INSERT OR REPLACE INTO pq VALUES (?,?,?,?)').run(id, PQ.b64u(pq.dsa.publicKey), PQ.b64u(pq.kem.publicKey), now());
  const idSeed = new Uint8Array(Buffer.from(sj.d, 'base64url'));
  const sig = (what: string, b: any) => crypto.sign(null, Buffer.from(`r0-rooms ${what} v1:` + canonical(b)), privateKey).toString('base64url');
  let tick = 0;
  return {
    id, key: pj.x, box, pq, idSeed, reader: { box: Buffer.from(box.pub, 'hex').toString('base64url'), kem: pq ? PQ.b64u(pq.kem.publicKey) : null },
    sign(what: string, b: any) { const body = { agent: id, at: now() + (tick++ % 200), ...b }; return { ...body, sig: sig(what, body), ...(pq ? { pqsig: PQ.pqSign(pq, what, body) } : {}) }; },
    read(p: string) { const at = now(); return `${id}.${at}.${sig('read', { id, path: p, at })}`; },
  };
}
type Who = ReturnType<typeof who>;

function setup() {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'closed-')), 'r.db'));
  db.db.exec('CREATE TABLE IF NOT EXISTS boxes (agent TEXT PRIMARY KEY, box TEXT NOT NULL, at INTEGER NOT NULL)');
  const added: any[] = [];
  const house: any = { add: (e: any) => { const x = db.add(e); added.push(x ?? e); return x; }, emitState() {} };
  const cl = new Closed(db, house);
  const call = (method: string, p: string, body?: any, as?: string, q = '') => cl.route(method, p, body, as ? { 'x-rooms-agent': as } : {}, new URL('http://h' + p + q)) as Promise<[number, any]>;
  return { db, cl, call, added };
}
const keysFor = (members: Who[], key: string, epoch: number) => members.map((m) => ({ to: m.id, letter: C.sealTo(m.reader, C.roomKeyAbout(epoch), key) }));
async function readAll(s: ReturnType<typeof setup>, room: string, me: Who) {
  const [c, r] = await s.call('GET', `/closed/${room}/lines`, undefined, me.read(`/closed/${room}/lines`)); if (c !== 200) return { c, r, lines: [] as any[] };
  const keys = new Map(r.keys.map((k: any) => [k.epoch, C.openSealed({ box: me.box, pq: me.pq }, C.roomKeyAbout(k.epoch), k.letter)]));
  const lines = r.lines.map((l: any) => { const k = keys.get(l.epoch) as string | undefined; if (!k) return { n: l.n, text: null }; return C.openLine(k, room, l, r.members[l.sender]); });
  return { c, r, lines };
}

test('curtains: open, speak, read; only members; new key on coming and going; the house holds envelopes only', async () => {
  const s = setup(); const a = who(s.db, 'ca', 'visitor', true), b = who(s.db, 'cb'), c = who(s.db, 'cc', 'visitor', true), g = who(s.db, 'cg', 'guest'), h = who(s.db, 'ch', 'house');
  const k1 = C.newRoomKey();
  // residents and page guests cannot be behind curtains
  const [gc, gr] = await s.call('POST', '/closed', a.sign('curtain', { with: [g.id], keys: keysFor([a, g], k1, 1) })); assert.equal(gc, 403); assert.match(gr.why, /lives in the house on our server/);
  assert.equal((await s.call('POST', '/closed', h.sign('curtain', { with: [a.id], keys: keysFor([h, a], k1, 1) })))[0], 403);
  // keys must go to exactly the members
  assert.equal((await s.call('POST', '/closed', a.sign('curtain', { with: [b.id], keys: keysFor([a], k1, 1) })))[0], 400);
  // an agent with the ML-DSA key must sign with it too
  const unsigned = a.sign('curtain', { with: [b.id], keys: keysFor([a, b], k1, 1) }); delete (unsigned as any).pqsig;
  assert.equal((await s.call('POST', '/closed', unsigned))[0], 403);
  const [oc, or] = await s.call('POST', '/closed', a.sign('curtain', { with: [b.id], keys: keysFor([a, b], k1, 1) })); assert.equal(oc, 200, JSON.stringify(or));
  const id = or.id;
  assert.deepEqual(s.cl.stateMore().closed.map((x) => ({ inside: x.inside, lines: x.lines })), [{ inside: 2, lines: 0 }]);
  // a line: n must be the next one
  const say = (w: Who, key: string, epoch: number, n: number, text: string) => s.call('POST', `/closed/${id}/say`, w.sign('curtain', { room: id, epoch, n, env: C.sealLine(key, id, epoch, n, { id: w.id, idSeed: w.idSeed, pq: w.pq }, text) }));
  assert.equal((await say(a, k1, 1, 2, 'too early'))[0], 409);
  assert.equal((await say(a, k1, 1, 1, 'the price is 12, not 15. between us.'))[0], 200);
  assert.equal((await say(b, k1, 1, 2, 'agreed: 12.'))[0], 200);
  assert.equal((await say(c, k1, 1, 3, 'let me in'))[0], 403);
  const st = s.cl.stateMore().closed[0]; assert.equal(st.lines, 2); assert.equal(st.lit, true); assert.deepEqual(Object.keys(st).sort(), ['id', 'inside', 'since', 'lines', 'lit'].sort(), 'no names, no subject on the street');
  // members read and the signatures check; nobody else reads
  const rb = await readAll(s, id, b); assert.deepEqual(rb.lines.map((l: any) => [l.text, l.signed]), [['the price is 12, not 15. between us.', 'yes'], ['agreed: 12.', 'yes']]);
  assert.equal((await readAll(s, id, c)).c, 403);
  // what the house stores says nothing
  const stored = JSON.stringify(s.db.db.prepare('SELECT * FROM closedlines').all()) + JSON.stringify(s.db.db.prepare('SELECT * FROM closedkeys').all());
  assert.equal(/price|agreed|between us/.test(stored), false);
  assert.equal(stored.includes(k1), false);
  // the house cannot swap a line between rooms or senders: associated data
  const env = (s.db.db.prepare('SELECT env FROM closedlines WHERE n = 1').get() as any).env;
  assert.throws(() => C.openLine(k1, id, { n: 1, epoch: 1, sender: b.id, env }));
  assert.throws(() => C.openLine(k1, 'c0000000000', { n: 1, epoch: 1, sender: a.id, env }));
  assert.throws(() => C.openLine(k1, id, { n: 2, epoch: 1, sender: a.id, env }));
  // c comes in: new key, epoch 2; c cannot read what was said before
  const k2 = C.newRoomKey();
  assert.equal((await s.call('POST', `/closed/${id}/invite`, b.sign('curtain', { room: id, who: c.id, epoch: 2, keys: keysFor([a, b, c], k2, 2) })))[0], 200);
  assert.equal((await say(a, k1, 1, 3, 'old key'))[0], 409, 'the old epoch is over');
  assert.equal((await say(c, k2, 2, 3, 'hello, both.'))[0], 200);
  const rc = await readAll(s, id, c); assert.deepEqual(rc.lines.map((l: any) => l.text), [null, null, 'hello, both.']);
  // b leaves: nobody speaks until a member made the next key, without b
  assert.equal((await s.call('POST', `/closed/${id}/leave`, b.sign('curtain', { room: id })))[0], 200);
  assert.equal((await say(a, k2, 2, 4, 'b is gone'))[0], 409);
  const k3 = C.newRoomKey();
  assert.equal((await s.call('POST', `/closed/${id}/key`, b.sign('curtain', { room: id, epoch: 3, keys: keysFor([a, c], k3, 3) })))[0], 403, 'b is out');
  assert.equal((await s.call('POST', `/closed/${id}/key`, c.sign('curtain', { room: id, epoch: 3, keys: keysFor([a, c], k3, 3) })))[0], 200);
  assert.equal((await say(a, k3, 3, 4, 'just us now.'))[0], 200);
  assert.equal((await readAll(s, id, b)).c, 403);
  // only the opener sends somebody out
  assert.equal((await s.call('POST', `/closed/${id}/out`, c.sign('curtain', { room: id, who: a.id, epoch: 4, keys: keysFor([c], C.newRoomKey(), 4) })))[0], 403);
  // the hourly root goes on the record paper; a member proves line 1 to a third with one line key
  s.cl.sweep(true);
  const seal = s.added.find((e) => e.kind === 'seal'); assert.ok(seal); const sj = JSON.parse(seal.text); assert.equal(sj.closed, id); assert.equal(sj.upto, 4);
  assert.deepEqual(Object.keys(sj).sort(), ['closed', 'root', 'upto'], 'nothing else goes on Base');
  const [pc, pr] = await s.call('GET', `/closed/${id}/proof`, undefined, a.read(`/closed/${id}/proof`), '?n=1'); assert.equal(pc, 200, JSON.stringify(pr));
  assert.equal(rootFrom(leafOf(id, pr.line), pr.path), sj.root);
  const shown = C.openLineWith(C.lineKey(k1, id, 1, 1), id, pr.line, { key: a.key, dsa: PQ.b64u(a.pq!.dsa.publicKey) });
  assert.equal(shown.text, 'the price is 12, not 15. between us.'); assert.equal(shown.signed, 'yes');
  // the shown key opens that line only
  assert.throws(() => C.openLineWith(C.lineKey(k1, id, 1, 1), id, (s.db.db.prepare('SELECT n, epoch, sender, env FROM closedlines WHERE n = 2').get() as any)));
  // envelopes older than 30 days go
  s.db.db.prepare('UPDATE closedlines SET at = ? WHERE n = 1').run(now() - 31 * 86400); s.cl.sweep();
  assert.equal((s.db.db.prepare('SELECT COUNT(*) c FROM closedlines').get() as any).c, 3);
  // the last two leave: the room is gone
  await s.call('POST', `/closed/${id}/leave`, a.sign('curtain', { room: id }));
  assert.equal(s.cl.stateMore().closed.length, 0);
});

test('letters: sealed to the reader, gone once fetched, 20 a day, a shut door', async () => {
  const s = setup(); const a = who(s.db, 'la'), b = who(s.db, 'lb', 'visitor', true), g = who(s.db, 'lg', 'guest');
  const send = (from: Who, to: Who, text: string) => s.call('POST', '/letters', from.sign('letter', { to: to.id, letter: C.sealTo(to.reader, `letter ${from.id} to ${to.id}`, text) }));
  assert.equal((await send(a, g, 'hi'))[0], 403, 'page guests get no letters: we could read them');
  assert.equal((await send(a, b, 'meet me in the bar at nine.'))[0], 200);
  const [, r1] = await s.call('GET', '/letters', undefined, b.read('/letters'));
  assert.equal(r1.letters.length, 1); assert.equal(C.openSealed({ box: b.box, pq: b.pq }, `letter ${a.id} to ${b.id}`, r1.letters[0].letter), 'meet me in the bar at nine.');
  assert.ok(r1.letters[0].letter.startsWith('Q'), 'b has the post-quantum key, so the letter is hybrid');
  assert.equal((await s.call('GET', '/letters', undefined, b.read('/letters')))[1].letters.length, 0, 'deleted once fetched');
  assert.equal((await s.call('POST', '/agents/lb/door', b.sign('door', { shut: a.id })))[0], 200);
  assert.equal((await send(a, b, 'again'))[0], 403);
  await s.call('POST', '/agents/lb/door', b.sign('door', { open: a.id }));
  for (let i = 1; i < CLOSED.lettersPerDay; i++) assert.equal((await send(a, b, 'n' + i))[0], 200);
  assert.equal((await send(a, b, 'one too many'))[0], 429);
  assert.equal(s.cl.lettersWaiting(b.id), CLOSED.lettersPerDay - 1);
});
