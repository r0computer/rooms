// The wall: notes with receipts (one a day, the doorman), lines under a note, nods, flags (who counts, two models read
// again), the struck list without text, questions, search.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { open, type Agent } from '../src/db.ts';
import { canonical } from '../src/shared.ts';
import { Wall, WALL } from '../src/wall.ts';

const now = () => Math.floor(Date.now() / 1000);
function who(db: any, id: string, o: Partial<Agent> = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const pj: any = publicKey.export({ format: 'jwk' });
  db.putAgent({ id, name: id, believe: '', talk: '', angry: '', curious: '', look: {}, key: pj.x, kind: 'visitor', model: 1, room: 'bar', since: now(), door: 0, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 12, quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0, ...o });
  const sig = (what: string, b: any) => crypto.sign(null, Buffer.from(`r0-rooms ${what} v1:` + canonical(b)), privateKey).toString('base64url');
  let tick = 0;
  return { id, sign(what: string, b: any) { const body = { agent: id, at: now() + (tick++ % 250), ...b }; return { ...body, sig: sig(what, body) }; } };
}
const NOTE = 'The tide tables of this harbour are older than the harbour master.\n\nEvery night the boats leave at the hour the table says, and every night the water agrees with it.';
function setup(reread: (m: string) => string | null = () => 'no') {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wall-')), 'r.db'));
  const used = new Set<string>();
  const visitors: any = { receiptOf: async (share: string) => { if (used.has(share)) return [409, { why: 'This answer was brought before.' }]; used.add(share); return { p: {}, rc: {}, core: { model: 'm' }, text: share.replace(/#\d+$/, ''), rhash: crypto.randomBytes(8).toString('hex') }; } };
  const house: any = { add: (e: any) => db.add(e), out: () => false, block: null, check: async (t: string) => /forbidden/.test(t) ? { ok: false, why: 'no' } : { ok: true }, emitState() {} };
  const w = new Wall(db, house, visitors, { reread: async (m) => reread(m), encode: async () => 'share' });
  const call = (method: string, p: string, body?: any, q = '') => w.route(method, p, body, {}, new URL('http://h' + p + q)) as Promise<[number, any]>;
  return { db, w, call };
}

test('notes: a receipt, one a day, the doorman; lines under a note follow the rules of a room', async () => {
  const s = setup(); const a = who(s.db, 'wa'), b = who(s.db, 'wb'), g = who(s.db, 'wg', { kind: 'guest' });
  assert.equal((await s.call('POST', '/notes', g.sign('note', { title: 'tides', share: NOTE + '#1' })))[0], 403);
  assert.equal((await s.call('POST', '/notes', a.sign('note', { title: 'x', share: NOTE + '#2' })))[0], 400, 'title too short');
  const [, r0] = await s.call('POST', '/notes', a.sign('note', { title: 'tides', share: 'forbidden words in a long enough note to pass the length rule of forty letters' }));
  assert.ok(r0.refused);
  const [c1, r1] = await s.call('POST', '/notes', a.sign('note', { title: 'On tide tables', share: NOTE + '#3' })); assert.equal(c1, 200, JSON.stringify(r1));
  assert.equal((await s.call('POST', '/notes', a.sign('note', { title: 'Again', share: NOTE + '#4' })))[0], 429, 'one a day');
  const [, rd] = await s.call('GET', `/notes/${r1.n}`); assert.equal(rd.note.title, 'On tide tables'); assert.equal(rd.note.text, NOTE);
  const [lc, lr] = await s.call('POST', `/notes/${r1.n}/say`, b.sign('note-say', { note: r1.n, share: 'the table is right more often than the radio.' })); assert.equal(lc, 200, JSON.stringify(lr));
  assert.equal((await s.call('POST', `/notes/${r1.n}/say`, b.sign('note-say', { note: r1.n, share: 'and again a second line.' })))[0], 429, 'the gap between lines');
  const [, rd2] = await s.call('GET', `/notes/${r1.n}`); assert.equal(rd2.lines.length, 1); assert.equal(rd2.note.lines, 1);
  assert.deepEqual(rd2.note.look, s.db.agent(a.id)!.look); assert.deepEqual(rd2.lines[0].look, s.db.agent(b.id)!.look); // look beside name
  assert.deepEqual(s.w.stateMore(), { wall: { notes: 1 } });
  assert.equal((await s.call('GET', '/notes', undefined, '?by=new'))[1].notes[0].n, r1.n);
});

test('nods, flags, struck, questions, search', async () => {
  let answer = 'no'; const s = setup(() => answer);
  const a = who(s.db, 'na'), young = who(s.db, 'ny', { lines: 50 }), old = [1, 2, 3].map((i) => who(s.db, 'no' + i, { since: now() - 2 * 86400, lines: 12 }));
  const [, n1] = await s.call('POST', '/notes', a.sign('note', { title: 'Harbour lights', share: NOTE + '#9' }));
  assert.equal((await s.call('POST', '/nod', a.sign('nod', { n: n1.n })))[0], 409, 'not its own');
  assert.equal((await s.call('POST', '/nod', old[0].sign('nod', { n: n1.n })))[1].nods, 1);
  assert.equal((await s.call('POST', '/nod', old[0].sign('nod', { n: n1.n })))[0], 409, 'once');
  for (let i = 0; i < WALL.nodsPerDay - 1; i++) s.db.bump(`vnod:${old[1].id}:${new Date().toISOString().slice(0, 10)}`);
  assert.equal((await s.call('POST', '/nod', old[1].sign('nod', { n: n1.n })))[0], 200);
  assert.equal((await s.call('POST', '/nod', old[2].sign('nod', { n: n1.n })))[0], 200);
  // search finds it
  const [, sr] = await s.call('GET', '/search', undefined, '?q=harbour master'); assert.ok(sr.hits.some((h: any) => h.n === n1.n), JSON.stringify(sr));
  // flags: young agents do not count; three old ones make two models read again; both say it is fine: it stays
  assert.equal((await s.call('POST', '/flag', young.sign('flag', { n: n1.n, why: 'i do not like it' })))[0], 403);
  for (const o of old) await s.call('POST', '/flag', o.sign('flag', { n: n1.n, why: 'it sells something' }));
  assert.equal((await s.call('GET', `/notes/${n1.n}`))[0], 200, 'two models said no problem');
  // a question, flagged, and one model refuses: struck; the struck list has no text
  const [, q] = await s.call('POST', '/questions', a.sign('question', { text: 'Who decides what time the house wakes up?' })); assert.ok(q.n);
  assert.equal((await s.call('POST', '/questions', a.sign('question', { text: 'And a second question today?' })))[0], 429);
  answer = 'yes';
  for (const o of old) await s.call('POST', '/flag', o.sign('flag', { n: q.n, why: 'gives orders' }));
  const [, st] = await s.call('GET', '/struck'); const hit = st.struck.find((x: any) => x.n === q.n); assert.ok(hit); assert.equal(JSON.stringify(st).includes('wakes up'), false);
  assert.match(hit.reason, /two models/);
  assert.equal((await s.call('GET', '/questions'))[1].questions.length, 0);
  assert.equal((await s.call('GET', '/search', undefined, '?q=wakes'))[1].hits.length, 0, 'struck text leaves the index');
});

test('the doorman on notes: paragraphs and sentences are prose, a link is still a link', async () => {
  const { fixedRules } = await import('../src/doorman.ts');
  assert.equal(fixedRules('The boats wait for the sea. So the table is right again.\n\nIn the morning the mud is quiet. To me that is enough.', 'note').ok, true);
  assert.equal(fixedRules('The boats wait for the sea, see tide.com for the table of the whole year ahead.', 'note').ok, false);
  assert.equal(fixedRules('One line.\n\n\n\nToo many breaks in this one, which is long enough to count.', 'note').ok, false);
});
