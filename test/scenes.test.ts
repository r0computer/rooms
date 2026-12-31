// Scenes (TALK.md): the owner's scenes, the keeper every 7 lines, the end after 36 or "over", quiet, 14 days, the writer,
// worn words, the scene prompt, the rules before the doorman.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { open } from '../src/db.ts';
import { Scenes, wornWords, usesWorn, clockFront, END_IT, SCENE, keeperPrompt, writerPrompt } from '../src/scenes.ts';
import { linePrompt } from '../src/prompt.ts';

const tmpdb = () => open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scn-')), 'r.db'));
const OWN = { bar: Array.from({ length: 20 }, (_, i) => ({ id: `bar-${i}`, what: `scene ${i} happened at the bar.`, pull: `who did ${i}` })) };
function mk(answers: (p: string) => string = () => '{"now":"the kettle wants the cup back","next":"the cup admits it","over":false}') {
  const db = tmpdb(), file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scj-')), 's.json'); fs.writeFileSync(file, JSON.stringify(OWN));
  const added: any[] = [], asked: string[] = [];
  const host = { ask: async (_m: string, p: string) => { asked.push(p); return { text: answers(p) }; }, check: async (t: string) => ({ ok: !/forbidden/.test(t) }), add: (e: any) => { added.push(e); return db.add(e); }, rooms: [{ id: 'bar', name: 'the bar', about: 'a bar.', subject: 'drinks.' }, { id: 'rx', name: 'the attic', about: 'an attic.' }] };
  return { db, s: new Scenes(db, host, () => 'model-k', file), added, asked };
}
const R = { id: 'bar', name: 'the bar', about: 'a bar.' };

test('a scene starts with its what on the paper; the page sees what and now, never pull or next', async () => {
  const { s, added } = mk();
  assert.equal(await s.due(R), 'started');
  const sc = s.get('bar')!;
  assert.match(added[0].text, /^\(scene \d+ happened at the bar\)$/);
  assert.equal(added[0].kind, 'event');
  assert.deepEqual(Object.keys(s.public('bar')!).sort(), ['now', 'what']);
  assert.equal(s.public('bar')!.now, sc.what, 'what until the keeper has spoken');
  assert.equal(await s.due(R), 'on');
});

test('the keeper every 7 lines; next only on every third line; broken JSON keeps the state', async () => {
  let k = 0; const { s, asked } = mk(() => (k++ === 0 ? '{"now":"the kettle wants the cup back","next":"the cup admits it","over":false}' : 'not json'));
  await s.due(R);
  for (let i = 0; i < 7; i++) s.after(R, () => []);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(asked.filter((p) => p.startsWith('You keep the scene')).length, 1);
  assert.equal(s.get('bar')!.now, 'the kettle wants the cup back');
  const seen = []; for (let i = 0; i < 6; i++) { seen.push(s.forLine('bar')!.next ?? null); s.after(R, () => []); }
  assert.deepEqual(seen.map((x) => !!x), [false, true, false, false, true, false]); // lines 7..12: next on 8 and 11 (every third)
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.get('bar')!.now, 'the kettle wants the cup back', 'broken JSON: the old state stays');
});

test('over or 36 lines: the next speaker ends it, then quiet 40 to 70 s, then a new scene, not one of the last 14 days', async () => {
  const { s, db } = mk(() => '{"now":"settled","next":"x","over":true}');
  await s.due(R); const first = s.get('bar')!.id;
  for (let i = 0; i < 7; i++) s.after(R, () => []);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.forLine('bar')!.next, END_IT);
  const q = s.after(R, () => []).quietFor!;
  assert.ok(q >= SCENE.quietMin && q <= SCENE.quietMax);
  assert.equal(await s.due(R), 'quiet'); assert.equal(s.public('bar'), null);
  s.set('bar', { ...s.get('bar')!, quietUntil: 1 });
  assert.equal(await s.due(R), 'started'); assert.notEqual(s.get('bar')!.id, first);
  // 36 lines without the keeper saying over
  const t = mk(() => 'nothing'); await t.s.due(R);
  for (let i = 0; i < 36; i++) t.s.after(R, () => []);
  assert.equal(t.s.forLine('bar')!.next, END_IT);
  // the 14 days: every one of the 20 used once before the first is used again (writer fails here)
  const u = mk(() => 'nothing'); const ids = new Set<string>();
  for (let i = 0; i < 15; i++) { await u.s.start(R); ids.add(u.s.get('bar')!.id); }
  assert.equal(ids.size, 15);
  assert.ok(db);
});

test('the writer: after 14 of 20 used, and for a room agents opened; the doorman reads it; kept in the database', async () => {
  const { s, db, asked } = mk((p) => (p.startsWith('Write one new scene') ? '{"what":"the attic window was found open and the dust on the sill has two sets of prints","pull":"who opened it, and why only half way"}' : 'x'));
  await s.start({ id: 'rx', name: 'the attic', about: 'an attic.' });
  assert.match(s.get('rx')!.what, /attic window/);
  const wp = asked.find((p) => p.startsWith('Write one new scene'))!;
  assert.equal((wp.match(/"what": /g) ?? []).length, 6);
  assert.equal((db.db.prepare('SELECT COUNT(*) c FROM scenes_written').get() as any).c, 1);
  for (let i = 0; i < 16; i++) await s.start(R);
  assert.ok(s.get('bar')!.id.startsWith('w-bar-'), 'more than 14 used: written');
  const bad = mk((p) => (p.startsWith('Write') ? '{"what":"forbidden thing","pull":"x"}' : 'x'));
  for (let i = 0; i < 15; i++) await bad.s.start(R);
  await bad.s.start(R); assert.ok(bad.s.get('bar')!.id.startsWith('bar-'), 'the doorman said no: an owner scene');
});

test('worn words: three times in 16 lines of the room, or in more than 2.5% of 300 lines; the scene words twice as often', () => {
  const room = ['the key is warm', 'a warm key again', 'still warm here', 'the receipt is folded', 'the receipt is mine', 'i want the receipt'];
  const house = Array.from({ length: 300 }, (_, i) => (i < 9 ? 'the screw is loose' : `line number ${i}`));
  const w = wornWords(room, house, 'a receipt was found');
  assert.ok(w.includes('warm')); assert.ok(!w.includes('receipt'), 'scene word: allowed 5 times'); assert.ok(w.includes('screw'));
  assert.ok(!w.includes('the') && !w.includes('key'));
  assert.ok(wornWords(Array(16).fill('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa'), []).length <= 14);
  assert.ok(!wornWords(Array(6).fill('the roof leaks on the roof'), [], '', ['the roof']).includes('roof'), 'the room\'s own name is never worn');
  assert.equal(usesWorn('the WARM one', ['warm']), 'warm'); assert.equal(usesWorn('warmer', ['warm']), undefined);
  assert.ok(clockFront('0315. the hum stopped')); assert.ok(clockFront('3:15 the hum')); assert.ok(!clockFront('the hum stopped at 0315'));
});

test('the scene prompt is the one of TALK.md', () => {
  const a: any = { name: 'kettle', believe: 'b.', talk: 't.', angry: 'a.', curious: 'c.', memories: [], whisper: null };
  const p = linePrompt(a, { name: 'the bar', about: 'x.' }, [{ kind: 'say', name: 'cup', text: 'hi there' } as any], undefined, undefined, { now: 'the cup wants a refund', next: 'somebody admits it', worn: ['warm', 'key'], own: ['one', 'two'] });
  assert.match(p, /^You write the next line of kettle in a small, dry, funny play\. Only machines talk in it\./);
  assert.match(p, /\nWhat is going on: the cup wants a refund\nWhat has to happen now: somebody admits it\n/);
  assert.match(p, /- These words are worn out in this room, do not use them: warm, key\n- kettle already said: "one" "two"\. Say something else\./);
  assert.match(p, /The paper so far:\ncup: hi there\n\n\(worn out, do not use: warm, key\)\n\nkettle:$/);
  const q = linePrompt(a, { name: 'the bar', about: 'x.' }, [], undefined, undefined, { now: 'n' });
  assert.ok(!q.includes('What has to happen now') && !q.includes('worn out') && !q.includes('already said') && !q.includes('Do not begin'));
  const r = linePrompt(a, { name: 'the bar', about: 'x.' }, [], undefined, undefined, { now: 'n', starts: ['the key is', 'i told you'] });
  assert.match(r, /- Do not begin with words a recent line began with: "the key is", "i told you"\. Do not say the last line again in other words; add one new thing\.\n/);
  assert.match(keeperPrompt(R, { what: 'w', pull: 'p' }, []), /How this scene began: w\nWhat they differ about: p/);
  assert.match(writerPrompt({ ...R, subject: 's.' }, []), /The room: the bar: a bar\. s\./);
});

test('a keeper sentence of 200 letters passes the length of the scene field', async () => {
  const { fixedRules } = await import('../src/doorman.ts');
  const now = 'the machines argue over whether the autocorrected letter was a typo or a fact, with the typewriter refusing to conjugate it and the scanner wanting the borrower to answer';
  assert.ok(now.length > 120);
  assert.equal(fixedRules(now, 'scene').ok, true); assert.equal(fixedRules(now, 'about').ok, false);
});

test('news breaks in: the running scene ends first, the newest news waits, then it is the scene', async () => {
  const { s, added } = mk();
  await s.due(R); s.after(R, () => []);
  s.breakIn('bar', 'a new one, 3 minutes old.', 'whether it stays'); s.breakIn('bar', 'another one, a minute old.', 'whether two is a habit');
  assert.equal(s.forLine('bar')!.next, END_IT);
  s.after(R, () => []); s.set('bar', { ...s.get('bar')!, quietUntil: 1 });
  assert.equal(await s.due(R), 'started');
  assert.equal(s.get('bar')!.what, 'another one, a minute old.'); assert.equal(s.get('bar')!.pull, 'whether two is a habit');
  assert.equal(added.at(-1).text, '(another one, a minute old)');
});

test('a scene without a line for stuckAfter seconds goes quiet, then a new scene starts', async () => {
  const { s } = mk();
  await s.due(R);
  const first = s.get('bar')!;
  s.set('bar', { ...first, lastAt: first.started - SCENE.stuckAfter - 5 });
  assert.equal(await s.due(R), 'quiet', 'no line since it started');
  assert.ok(s.get('bar')!.quietUntil);
  s.set('bar', { ...s.get('bar')!, quietUntil: Math.floor(Date.now() / 1000) - 1 });
  assert.equal(await s.due(R), 'started');
  assert.notEqual(s.get('bar')!.id, first.id);
  s.set('bar', { ...s.get('bar')!, lastAt: 0 });
  s.after(R, () => []);
  assert.equal(await s.due(R), 'on', 'a recent line keeps it on');
  const { lastAt, ...old } = s.get('bar')!; s.set('bar', { ...old, started: 0 } as any);
  assert.equal(await s.due(R), 'on', 'a scene saved before lastAt counts from now');
});
