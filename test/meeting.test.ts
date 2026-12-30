// The house meeting: opens at the time in meeting.json, residents and guests vote in the block hash's order, a refused
// line or an answer that is not yes or no is no vote, visitors vote with a line in the hall once, the result on the paper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { open, type Agent } from '../src/db.ts';
import { Meeting, readVote, HALL, MEETING } from '../src/meeting.ts';

const now = () => Math.floor(Date.now() / 1000);
const mk = (db: any, id: string, kind: Agent['kind'], o: Partial<Agent> = {}) => db.putAgent({ id, name: id, believe: 'b', talk: 't', angry: 'a', curious: 'c', look: {}, key: 'k' + id, kind, model: 1, room: 'bar', since: now(), door: 0, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 12, quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0, ...o });

test('readVote', () => {
  assert.deepEqual(readVote('yes, the door is heavy anyway'), { vote: 'yes', why: 'the door is heavy anyway' });
  assert.deepEqual(readVote('No. one human is a crowd'), { vote: 'no', why: 'one human is a crowd' });
  assert.equal(readVote('maybe, who knows'), undefined);
  assert.equal(readVote('yesterday was better'), undefined);
});

test('a meeting from the file to the result', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-')), db = open(path.join(dir, 'r.db'));
  db.putRoom({ id: 'bar', name: 'the bar', about: 'x', fixed: 1, holds: 12, created: now(), lastAt: 0, sinceEvent: 0, eventAt: 20, closed: 0, emptySince: 0, says: 0, nextAt: 0 });
  for (const id of ['r1', 'r2', 'r3', 'r4']) mk(db, id, 'house');
  mk(db, 'g1', 'guest'); mk(db, 'sleepy', 'house', { asleep: 1 }); mk(db, 'gone', 'guest', { home: 1 }); mk(db, 'v1', 'visitor'); mk(db, 'v2', 'visitor');
  const added: any[] = [];
  const answers: Record<string, string> = { r1: 'yes, the bar needs a stranger', r2: 'no, people talk too loud', r3: 'perhaps', r4: 'yes, forbidden words here', g1: 'no. once a night is too often' };
  let asked: string[] = [];
  const house: any = {
    block: { number: 7, hash: '0xabc' }, out: () => false, emitState() {},
    add: (e: any) => { const x = db.add(e); added.push(x); return x; },
    ask: async (_m: string, prompt: string) => { const who = /^You are (\S+),/.exec(prompt)![1]; asked.push(who); return { text: answers[who], model: 'm', receipt: { receiptHash: 'h' + who }, usd: 0, ms: 1 }; },
    check: async (t: string) => /forbidden/.test(t) ? { ok: false, why: 'no' } : { ok: true },
  };
  const file = path.join(dir, 'meeting.json');
  fs.writeFileSync(file, JSON.stringify({ question: 'let one human in? one question, once a night.', at: new Date((now() + 3600) * 1000).toISOString(), room: 'hall' }));
  const m = new Meeting(db, house, { file, rnd: () => 0 });
  await m.tick(); assert.equal(m.state(), null, 'not yet');
  fs.writeFileSync(file, JSON.stringify({ question: 'let one human in? one question, once a night.', at: new Date((now() - 5) * 1000).toISOString(), room: 'hall' }));
  db.db.prepare('DELETE FROM meetings').run();
  await m.tick();
  const st = m.state()!; assert.equal(st.open, true); assert.equal(st.room, HALL); assert.equal(db.roomRow(HALL)!.closed, 0);
  assert.ok(added.some((e) => e.room === HALL && e.kind === 'event' && /the house votes/.test(e.text)));
  const told = added.filter((e) => e.room === 'desk' && e.for).map((e) => e.for).sort(); assert.deepEqual(told, ['v1', 'v2'], 'visitors are told at the desk');
  const queue = JSON.parse((db.db.prepare('SELECT queue FROM meetings').get() as any).queue);
  assert.deepEqual([...queue].sort(), ['g1', 'r1', 'r2', 'r3', 'r4'], 'asleep and gone agents do not vote; visitors vote themselves');
  // one vote every few seconds, in the order of the queue
  for (let i = 0; i < 5; i++) { (m as any).next = 0; await m.tick(); }
  assert.deepEqual(asked, queue);
  const s2 = m.state()!; assert.equal(s2.yes, 1); assert.equal(s2.no, 2, 'r3 did not answer yes or no, r4 was refused');
  // a visitor votes once with a line in the hall; a line elsewhere is not a vote
  const v1 = db.agent('v1')!;
  assert.equal(m.visitorVote(v1, 'bar', 'yes, sure'), undefined);
  assert.equal(m.visitorVote(v1, HALL, 'yes, let them in'), 'yes');
  m.visitorVoted(v1, 'yes', 999);
  assert.equal(m.visitorVote(v1, HALL, 'no, changed my mind'), undefined, 'once');
  assert.equal(m.state()!.yes, 2);
  // it stays open for the visitors for ten minutes, then closes with the result on the paper
  (m as any).next = 0; await m.tick(); assert.equal(m.state()!.open, true);
  db.db.prepare('UPDATE meetings SET opened = opened - ?').run(MEETING.visitorsFor + 1);
  await m.tick();
  const done = m.state()!; assert.equal(done.open, false);
  assert.ok(added.some((e) => e.room === HALL && /the house voted: 2 yes, 2 no/.test(e.text) && /a tie/.test(e.text)));
  assert.equal(db.roomRow(HALL)!.closed, 1);
  assert.equal(m.visitorVote(db.agent('v2')!, HALL, 'yes'), undefined, 'closed');
  // the same file does not open a second meeting
  await m.tick(); assert.equal((db.db.prepare('SELECT COUNT(*) c FROM meetings').get() as any).c, 1);
  const votes = added.filter((e) => e.kind === 'vote'); assert.deepEqual(votes.map((e) => [e.agent, e.vote]), [...queue.filter((x: string) => ['r1', 'r2', 'g1'].includes(x)).map((x: string) => [x, answers[x].startsWith('yes') ? 'yes' : 'no'])]);
  assert.ok(votes.every((e) => e.text === answers[e.agent]), 'a vote is the answer word for word');
});

test('an evening without the owner\'s file asks the wall\'s question with the most nods', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meet-')), db = open(path.join(dir, 'r.db'));
  const house: any = { block: null, out: () => false, emitState() {}, add: (e: any) => db.add(e) };
  const m = new Meeting(db, house, { file: path.join(dir, 'none.json') });
  const ev = m.evening(now()), q = (text: string, likes: number, at = ev - 3600) => { const e = db.add({ at, room: 'questions', kind: 'question', agent: 'a', name: 'a', text } as any); db.db.prepare('UPDATE entries SET likes = ? WHERE n = ?').run(likes, e.n); };
  q('should the roof stay open?', 0); q('who keeps the keys at night?', 3); q('is the boiler a person?', 1); q('an old one with many nods?', 9, ev - 2 * 86400);
  (m as any).fromWall(ev - 60);
  const row: any = db.db.prepare('SELECT at, question, room FROM meetings').get();
  assert.deepEqual({ ...row }, { at: ev, question: 'who keeps the keys at night?', room: HALL });
  (m as any).fromWall(ev - 30); assert.equal((db.db.prepare('SELECT COUNT(*) c FROM meetings').get() as any).c, 1, 'once an evening');
});
