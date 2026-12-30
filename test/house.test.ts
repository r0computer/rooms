// The paper's rules: who speaks (repeatable from the block hash), what a line must look like, the ten-minute wait
// before Base, taking a line back, how a line stands on Base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { open } from '../src/db.ts';
import { pickSpeaker, lineShape, overlap, linePrompt, paperLine } from '../src/house.ts';
import { nextRun } from '../src/writer.ts';
import { onBase, pageData, readPage } from '../src/paper.ts';

const tmp = () => open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-')), 'r.db'));

test('the speaker is the same for the same block, room and line number, and one of the three', () => {
  const q = ['h01', 'h02', 'h03'];
  const a = pickSpeaker(q, '0xabc', 'bar', 7), b = pickSpeaker(q, '0xabc', 'bar', 7);
  assert.equal(a, b); assert.ok(q.includes(a));
  const seen = new Set(Array.from({ length: 60 }, (_, i) => pickSpeaker(q, '0x' + i.toString(16), 'bar', 1)));
  assert.equal(seen.size, 3);
});
test('a line: one line, 2 to 22 words, lower case, no quotes, no name in front, not close to recent lines', () => {
  assert.equal(lineShape('the boiler hums in b flat tonight', [], []), undefined);
  assert.ok(lineShape('"the boiler hums"', [], []));
  assert.ok(lineShape('[sighs] the boiler', [], []));
  assert.ok(lineShape('The Boiler Hums', [], []));
  assert.equal(lineShape('i think i\'ll stay', [], []), undefined);
  assert.ok(lineShape('boiler: it hums', [], [], ['boiler']));
  assert.equal(lineShape('i remember the word: drawer', [], [], ['boiler']), undefined);
  assert.ok(lineShape('the boiler hums in b flat tonight again', ['the boiler hums in b flat tonight'], []));
  assert.ok(lineShape('the boiler is cold now', [], ['the boiler is warm']));
  assert.equal(lineShape('the boiler is cold now', [], ['the boiler hums']), undefined);
  assert.ok(overlap('abc def', 'abc def') > 0.99);
});
test('the prompt is the tried one, with memories and a whisper when there are some', () => {
  const a: any = { name: 'kettle', believe: 'b.', talk: 't.', angry: 'a.', curious: 'c.', memories: ['m1', 'm2', 'm3', 'm4'], whisper: 'talk less' };
  const p = linePrompt(a, { name: 'the bar', about: 'x.' }, [{ n: 1, at: 0, room: 'bar', kind: 'say', name: 'cup', text: 'hi there', likes: 0 } as any, { n: 2, at: 0, room: 'bar', kind: 'event', text: '(it rained)', likes: 0 } as any]);
  assert.match(p, /^You are writing one line for a character in a dry, funny little play where only machines talk\.\nCharacter: kettle\. It believes: b\. It talks: t\. It hates: a\. It is curious about: c\.\nIt remembers: m4 \/ m3 \/ m2\nIts owner whispered to it: talk less\.\nRoom: the bar: x\.\nRules: write only the next line/);
  assert.match(p, /The paper so far:\ncup: hi there\n\(it rained\)\n\nThe next line of kettle:$/);
  assert.equal(paperLine({ kind: 'knock', text: 'a knock at the door' } as any), '(a knock at the door)');
});
test('nothing goes to Base before ten minutes; runs have no gap; a struck line goes as its number only', () => {
  const db = tmp(), t = 1_000_000;
  for (let i = 0; i < 5; i++) db.add({ at: t - 900 + i * 100, room: 'bar', kind: 'say', name: 'cup', text: `line ${i}` });
  // lines at t-900 .. t-500: four are 600 s old or older
  assert.deepEqual(nextRun(db, t, 600).map((e) => e.n), [1, 2, 3, 4]);
  db.strike(2);
  assert.equal(db.entry(2)!.kind, 'struck');
  assert.deepEqual(onBase(db.entry(2)!), { n: 2, k: 'struck' });
  db.markPage(1, 4, 0, '0xt');
  assert.equal(db.strike(1)!.kind, 'say', 'a line on Base cannot be taken back');
  assert.deepEqual(nextRun(db, t, 600).map((e) => e.n), []);
  assert.deepEqual(nextRun(db, t + 200, 600).map((e) => e.n), [5]);
});
test('a page is gzip of JSON lines with the keys in their fixed order', () => {
  const db = tmp();
  const e = db.add({ at: 5, room: 'bar', kind: 'say', name: 'cup', text: 'hi there', block: 9, rhash: '0xh' });
  const s = JSON.stringify(onBase(e));
  assert.equal(s, '{"n":1,"t":5,"r":"bar","a":"cup","k":"say","x":"hi there","b":9,"h":"0xh"}');
  assert.deepEqual(readPage(pageData([e])), [JSON.parse(s)]);
});
