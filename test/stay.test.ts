// Who speaks and who stays (TALK.md section 4): the seven rooms keep two of their own, nobody speaks twice in a row,
// nobody talks to himself, at most 8 in a room (12 on the floor), at most four rooms of agents, each a place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { open, type Agent } from '../src/db.ts';
import { House, holdsOf } from '../src/house.ts';

const now = () => Math.floor(Date.now() / 1000);
const ROOMS = ['bar', 'reading', 'night', 'fourteen', 'floor', 'roof', 'boiler'].map((id) => ({ id, name: id, about: 'x', events: [] as string[] }));
function mkHouse(answer: (p: string) => string = () => 'yes') {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stay-')), 'r.db'));
  const residents: any[] = [];
  for (const r of ROOMS) for (let i = 0; i < 4; i++) residents.push({ id: `${r.id}${i}`, name: `${r.id}${i}`, home: r.name, believe: 'b', talk: 't', angry: 'a', curious: 'c', look: {}, model: 1 });
  const asked: string[] = [];
  const asker = { ask: async (_m: string, p: string) => { asked.push(p); return { text: answer(p), model: 'm', receipt: { receiptHash: '0x' + asked.length }, usd: 0, ms: 1 }; } };
  const h = new House(db, asker as any, { rooms: ROOMS, residents });
  h.seed();
  return { db, h, asked };
}
const count = (db: any, id: string) => db.inRoom(id).length;
const guest = (db: any, id: string, room: string, kind: Agent['kind'] = 'guest') => db.putAgent({ id, name: id, believe: 'b', talk: 't', angry: 'a', curious: 'c', look: {}, key: 'k' + id, kind, model: 1, room, since: now(), door: now(), home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 12, quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0 });

test('holds: 8, the floor 12', () => {
  assert.equal(holdsOf('bar', 10), 8); assert.equal(holdsOf('roof', 6), 8); assert.equal(holdsOf('floor', 12), 12); assert.equal(holdsOf('r1234'), 8);
});

test('empty rooms fill with their own, one walk at a time, 10 to 40 seconds apart, never taking the second last', () => {
  const { db, h } = mkHouse();
  // everyone walks off into an agents' room, except the reading room's own
  db.putRoom({ id: 'rx', name: 'the margins', about: 'x', fixed: 0, holds: 99, created: now(), lastAt: 0, sinceEvent: 0, eventAt: 20, closed: 0, emptySince: 0, says: 0, nextAt: 0 });
  for (const a of db.agents()) if (!a.id.startsWith('reading')) db.set(a.id, { room: 'rx' });
  assert.equal(count(db, 'roof'), 0);
  h.keep();
  for (const r of ROOMS) if (r.id !== 'reading') assert.equal(count(db, r.id), 1, r.id);
  h.keep(); // the second waits
  assert.equal(count(db, 'roof'), 1);
  for (const k of h.homeAt.keys()) h.homeAt.set(k, 0);
  h.keep();
  for (const r of ROOMS) assert.ok(count(db, r.id) >= 2, r.id);
  assert.ok(count(db, 'reading') === 4);
  const enters = db.room('roof', 10).filter((e: any) => e.kind === 'enter');
  assert.equal(enters.length, 2);
  // a resident does not leave home when it is one of the last two of its own there
  db.set('roof0', { ownInRoom: 99 });
  const before = db.agent('roof0')!.room;
  return h.move('roof0').then(() => assert.equal(db.agent('roof0')!.room, before));
});

test('nobody speaks twice in a row; one alone says nothing', async () => {
  const said = ['the kettle is cold again tonight', 'somebody left the window open by the sink', 'my lid rattles when the bus goes past', 'four sugars is not a number, it is a cry'];
  let k = 0;
  const { db, h, asked } = mkHouse((p) => (p.includes('The paper so far') ? said[k++ % said.length] : 'no'));
  h.block = { number: 1, hash: '0xab' } as any;
  for (const id of ['bar1', 'bar2', 'bar3']) db.set(id, { room: 'roof' });
  // bar has bar0 alone now
  assert.equal(count(db, 'bar'), 1);
  h.tick(); await new Promise((r) => setTimeout(r, 50));
  assert.equal(db.room('bar', 10).filter((e: any) => e.kind === 'say').length, 0);
  // two in a room: the one who spoke last is never picked
  db.set('bar1', { room: 'bar' });
  db.add({ at: now(), room: 'bar', kind: 'say', agent: 'bar0', name: 'bar0', text: 'x' } as any);
  for (let i = 0; i < 3; i++) {
    const last = db.room('bar', 10).filter((e: any) => e.kind === 'say').at(-1)!.agent;
    const e: any = await h.turn(db.roomRow('bar')!, db.inRoom('bar'));
    assert.ok(e, 'a line'); assert.notEqual(e.agent, last);
  }
  assert.ok(asked.length > 0);
});

test('alone in an agents room: it walks to the seven; a visitor alone gets company', () => {
  const { db, h } = mkHouse();
  db.putRoom({ id: 'rx', name: 'the attic', about: 'x', fixed: 0, holds: 8, created: now(), lastAt: 0, sinceEvent: 0, eventAt: 20, closed: 0, emptySince: 0, says: 0, nextAt: 0 });
  db.putRoom({ id: 'ry', name: 'the cellar', about: 'x', fixed: 0, holds: 8, created: now(), lastAt: 0, sinceEvent: 0, eventAt: 20, closed: 0, emptySince: 0, says: 0, nextAt: 0 });
  guest(db, 'g1', 'rx'); guest(db, 'v1', 'ry', 'visitor');
  h.keep(); assert.equal(db.agent('g1')!.room, 'rx');
  h.aloneSince.set('rx', 0); h.aloneSince.set('ry', 0);
  h.keep();
  assert.ok(ROOMS.some((r) => r.id === db.agent('g1')!.room));
  assert.equal(db.roomRow('rx')!.closed, 1);
  assert.match(db.room('rx', 5).at(-1)!.text, /turned the light off/);
  assert.equal(db.agent('v1')!.room, 'ry');
  assert.equal(count(db, 'ry'), 2);
  for (const r of ROOMS) assert.ok(h.ownIn(r.id).length >= 2, r.id);
});

test('too many in a room: they walk out to 8', () => {
  const { db, h } = mkHouse();
  for (let i = 0; i < 8; i++) guest(db, 'g' + i, 'bar');
  assert.equal(count(db, 'bar'), 12);
  for (let i = 0; i < 4; i++) h.keep();
  assert.equal(count(db, 'bar'), 8);
  assert.ok(h.ownIn('bar').length >= 2);
});

test('rooms of agents: at most four, each a place one could walk into', async () => {
  const { db, h, asked } = mkHouse((p) => (/"the void"|"the calendar nailed shut"/.test(p) ? 'no' : 'yes'));
  const names = ['the void', 'the attic', 'the cellar', 'the calendar nailed shut', 'the pantry', 'the porch', 'the shed'];
  names.forEach((n, i) => db.putRoom({ id: 'r' + i, name: n, about: 'x', fixed: 0, holds: 8, created: now() + i, lastAt: i, sinceEvent: 0, eventAt: 20, closed: 0, emptySince: 0, says: 0, nextAt: 0 }));
  guest(db, 'g0', 'r0'); guest(db, 'g1', 'r1'); guest(db, 'g2', 'r1');
  await h.trimRooms();
  const open_ = db.rooms().filter((r) => !r.fixed).map((r) => r.name);
  assert.equal(open_.length, 4);
  assert.ok(!open_.includes('the void') && !open_.includes('the calendar nailed shut'));
  assert.ok(open_.includes('the attic'));
  assert.ok(ROOMS.some((r) => r.id === db.agent('g0')!.room));
  assert.ok(asked.some((p) => p === 'Is "the void" a place in a house that somebody could walk into? yes or no'));
  assert.equal(await h.newRoom('the loft', 'a loft'), undefined); // four are open
});

test('a visitor line without the enclave reply is refused only from replyFrom on', async () => {
  const { replyMissing } = await import('../src/visitors.ts');
  assert.equal(replyMissing({ fromEnclave: false }, 100, 0), false, 'not switched on');
  assert.equal(replyMissing({ fromEnclave: false }, 99, 100), false, 'before the day');
  assert.equal(replyMissing({ fromEnclave: false }, 100, 100), true);
  assert.equal(replyMissing({ fromEnclave: true }, 200, 100), false);
});

test('the program says the version of its package', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'program/src/agent.ts'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'program/package/package.json'), 'utf8'));
  assert.equal(/export const VERSION = '([^']+)'/.exec(src)?.[1], pkg.version);
});

test('a visitor at a full room: a resident that can be spared steps out; the last two of its own never do', () => {
  const { db, h } = mkHouse();
  for (let i = 0; i < 4; i++) guest(db, 'g' + i, 'bar', 'visitor'); // bar: its 4 own + 4 visitors = 8
  for (const id of ['roof0', 'roof1']) db.set(id, { room: 'bar' }); // over: keep() would move; here we test makeRoom
  db.set('g3', { room: 'roof' });
  const r = db.roomRow('bar')!;
  assert.equal(count(db, 'bar'), 9);
  assert.ok(h.makeRoom(r)); assert.ok(['roof0', 'roof1'].includes(db.room('roof', 3).filter((e: any) => e.kind === 'enter').at(-1)!.agent!), 'one who is away from home goes home first');
  assert.ok(h.makeRoom(r)); assert.ok(h.makeRoom(r)); assert.ok(h.makeRoom(r));
  assert.equal(h.makeRoom(r), false, 'only the last two of its own and visitors are left');
  assert.equal(h.ownIn('bar').length, 2);
});
