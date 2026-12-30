// The delivery room: what is read from Base becomes a sentence only when it is so. A pretend node with pretend launches:
// a parent with a past, a new face, twins, a parent that leaves, a crowd, nobody, a node that does not answer, a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Births, PLACES } from '../src/births.ts';
import { open } from '../src/db.ts';
import { House, holdsOf, numbersKnown } from '../src/house.ts';
import { fixedRules, modeOf, checkPrompt, CHECK_QUESTION_WARD, CHECK_QUESTION_MARKET, CHECK_QUESTION } from '../src/doorman.ts';
import { lookOk } from '../src/agents.ts';

const LAUNCHED = '0x207384e895174175cc774fe7f7457b37c382f27ebf53d37d5257b862f80eaf9c', TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', ZERO = '0x' + '0'.repeat(40);
const who = (n: number) => '0x' + (0xa000 + n).toString(16).padStart(40, '1'), coin = (n: number) => '0x' + (0xb000 + n).toString(16).padStart(40, '2'), pad = (a: string) => '0x' + a.slice(2).padStart(64, '0'), num = (n: bigint) => '0x' + n.toString(16).padStart(64, '0');
const POOL = '0x498581ff718922c3f8e6a244956af099b2652b2b', SUPPLY = 1000n * 10n ** 18n, T0 = 1_798_632_000; // 12:00 UTC

function node() {
  const L: any[] = []; let t = T0, down = false, tx = 1;
  const block = (at: number) => 50_000_000 + Math.round((at - T0) * 5);
  const put = (at: number, address: string, topics: string[], data: string, hash: string) => L.push({ address, topics, data, blockNumber: '0x' + block(at).toString(16), blockTimestamp: '0x' + at.toString(16), transactionHash: hash, logIndex: '0x' + L.length.toString(16) });
  const move = (at: number, token: string, from: string, to: string, v: bigint, hash = '0x' + (tx++).toString(16).padStart(64, '0')) => { put(at, token, [TRANSFER, pad(from), pad(to)], num(v), hash); return hash; };
  return {
    move, set: (x: number) => { t = x; }, get t() { return t; }, down: (x: boolean) => { down = x; }, now: () => t * 1000,
    launch(at: number, n: number, maker: string, keeps = 0n) { const h = '0x' + (tx++).toString(16).padStart(64, 'c'); put(at, PLACES[0]!, [LAUNCHED, pad(coin(n)), pad(who(999)), pad(maker)], '0x', h); move(at, coin(n), ZERO, POOL, SUPPLY - keeps, h); if (keeps) move(at, coin(n), ZERO, maker, keeps, h); return coin(n); },
    call: async (m: string, p: any[]) => {
      if (down) throw new Error('no answer');
      if (m === 'eth_getBlockByNumber') return { number: '0x' + block(t).toString(16), timestamp: '0x' + t.toString(16) };
      const f = p[0], a = Array.isArray(f.address) ? f.address : [f.address], w = Array.isArray(f.topics[0]) ? f.topics[0] : [f.topics[0]];
      assert.ok(a.length <= 20, 'a public node answers for twenty addresses at most');
      return L.filter((l) => a.includes(l.address) && w.includes(l.topics[0]) && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Math.min(Number(f.toBlock), block(t)));
    },
  };
}
function past(rows: [string, number, number][]) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-')), b = Buffer.concat(rows.sort((x, y) => x[0].localeCompare(y[0])).map(([a, n, early]) => { const r = Buffer.alloc(30); Buffer.from(a.slice(2), 'hex').copy(r); r.writeUInt16BE(n, 20); r.writeUInt16BE(early, 24); return r; }));
  fs.writeFileSync(path.join(d, 'abc123-list.bin'), b); fs.writeFileSync(path.join(d, 'index.json'), JSON.stringify({ date: '2026-12-29', files: { list: { file: 'abc123-list.bin' } } })); return d;
}
const make = (n: ReturnType<typeof node>, dep: string, every = 0) => { const said: string[] = []; const b = new Births({ call: n.call, deployers: dep, now: n.now, every, news: (x) => said.push(x.text) }); return { b, said }; };

test('one birth after the other: a parent with a past, a new face, twins, a crowd, a parent that leaves, nobody', async () => {
  const n = node(), { b, said } = make(n, past([[who(1), 28, 3], [who(5), 9, 8]]));
  await b.refresh(); assert.equal(said.length, 0); assert.deepEqual(b.board(), { hour: 0, day: 0, last: 0 });
  assert.match(b.sentence()!, /no token was born in the last hour/);
  n.launch(T0 + 60, 1, who(1)); n.set(T0 + 180); await b.refresh();
  assert.deepEqual(said, ['a new one, 2 minutes old. the parent does not need directions any more: 28 before it.']);
  assert.deepEqual(b.board(), { hour: 1, day: 1, last: T0 + 60 });
  assert.match(b.sentence()!, /1 token was born in the last hour, the newest 2 minutes ago\. The one they are talking about was born 2 minutes ago, .*28 before it; nobody has come to see it yet\./);
  assert.match(b.sentence()!, /What is in the air: whether practice makes a better parent\./);
  // a new face: the list holds everybody with two or more
  n.launch(T0 + 300, 2, who(2)); n.set(T0 + 360); await b.refresh();
  assert.equal(said.at(-1), 'a new one, a minute old. a new face at the counter: here once before, or never.');
  const heard = async (x: string) => { for (let i = 0; i < 5 && !said.includes(x); i++) await b.refresh(); assert.ok(said.includes(x), x + '\n\n' + said.join('\n')); };
  // the same parent again, four minutes later
  n.launch(T0 + 540, 3, who(2)); n.set(T0 + 600); await heard('another one, a minute old. same parent as the one before it.');
  // fourteen people in the first two minutes; the pool, the launch itself and dust are nobody
  n.launch(T0 + 700, 4, who(4)); for (let i = 0; i < 14; i++) n.move(T0 + 705 + i, coin(4), POOL, who(100 + i), SUPPLY / 1000n); n.move(T0 + 720, coin(4), POOL, who(200), 5n);
  n.set(T0 + 840); await heard('14 came to see the new one in its first two minutes.');
  // a parent that got a tenth and sent all of it away after three minutes
  n.launch(T0 + 1000, 5, who(5), SUPPLY / 10n); n.set(T0 + 1060); await heard('a new one, a minute old. 9 before it from the same parent, who left 8 of them within a week.');
  n.move(T0 + 1180, coin(5), who(5), POOL, SUPPLY / 10n); n.set(T0 + 1300); await heard('the parent of the one from 5 minutes ago holds none of it any more. it stayed 3 minutes.');
  assert.equal(new Set(said).size, said.length, 'nothing is told twice');
  for (const s of said) { assert.ok(!/0x|\$/.test(s)); assert.ok(s.split(/\s+/).length <= 22, s); assert.equal(s, s.toLowerCase()); }
});
test('nine tenths gone is "almost none"; a little gone is nothing', async () => {
  const n = node(), { b, said } = make(n, past([[who(1), 2, 0]])); await b.refresh();
  n.launch(T0 + 10, 1, who(1), SUPPLY / 10n); n.launch(T0 + 20, 2, who(3), SUPPLY / 10n); n.move(T0 + 200, coin(1), who(1), who(50), SUPPLY / 10n * 95n / 100n); n.move(T0 + 200, coin(2), who(3), who(51), SUPPLY / 100n);
  for (let i = 1; i < 6; i++) { n.set(T0 + 200 + i * 60); await b.refresh(); }
  assert.ok(said.includes('the parent of the one from 4 minutes ago holds almost none of it any more. it stayed 3 minutes.'), said.join('\n')); assert.equal(said.filter((s) => /holds/.test(s)).length, 1);
});
test('a node that does not answer: nothing is said, the board stays; when it answers again nothing is lost or doubled', async () => {
  const n = node(), { b, said } = make(n, past([])); await b.refresh(); n.launch(T0 + 30, 1, who(1)); n.set(T0 + 60); await b.refresh(); const had = said.length, board = b.board();
  n.down(true); n.launch(T0 + 90, 2, who(2)); n.set(T0 + 120); await assert.rejects(b.refresh()); assert.equal(said.length, had); assert.deepEqual(b.board(), board);
  n.set(T0 + 900); assert.equal(b.sentence(), undefined, 'old numbers are not "right now"');
  n.down(false); await b.refresh(); assert.equal(b.board().hour, 2); await b.refresh(); assert.equal(b.board().hour, 2);
});
test('a restart in the middle of an hour: what happened before it is counted, not told as news', async () => {
  const n = node(); n.launch(T0 + 100, 1, who(1)); n.launch(T0 + 2000, 2, who(2)); n.set(T0 + 3000);
  const { b, said } = make(n, past([])); await b.refresh(); assert.equal(b.board().hour, 2); assert.equal(said.length, 0);
  await b.refresh(); assert.ok(!said.some((s) => /a new one/.test(s)), said.join('\n'));
});
test('no list of deployers: nothing is said about the past', async () => {
  const n = node(), { b, said } = make(n, '/nowhere'); await b.refresh(); n.launch(T0 + 30, 1, who(1)); n.set(T0 + 60); await b.refresh();
  assert.ok(!/before/.test(said.join(' ')), said.join('\n')); assert.ok(!/before|never another one\. .*before/.test(b.sentence()!.replace('never another one', '')));
});
test('today is counted from midnight UTC', async () => {
  const n = node(); n.launch(T0 - 3 * 3600, 1, who(1)); n.launch(T0 - 13 * 3600, 2, who(2)); n.launch(T0 - 100, 3, who(3)); n.set(T0);
  const { b } = make(n, past([])); await b.refresh(); await b.backfill(); assert.deepEqual(b.board(), { hour: 1, day: 2, last: T0 - 100 });
});

const read = (f: string) => JSON.parse(fs.readFileSync(new URL('../../house/' + f, import.meta.url), 'utf8'));
function house(answer = 'they always say that about the first one') {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ward-')), 'r.db')), asked: string[] = [], out: any[] = [];
  const h = new House(db, { ask: async (_m: string, p: string) => { asked.push(p); return { text: p.startsWith('Answer only yes or no') ? 'no' : answer, model: 'm', receipt: { receiptHash: '0x' + asked.length }, usd: 0, ms: 1 }; } } as any, { rooms: read('rooms.json'), residents: read('residents.json') } as any, (k, d) => out.push([k, d]));
  h.seed(); return { h, db, asked, out };
}
test('the room is in the house: seven of its own, twelve chairs, the board, the numbers in the prompt, its own check', async () => {
  const { h, db, asked } = house(); h.births = { sentence: () => 'Real numbers from Base right now: 25 tokens were born in the last hour.', board: () => ({ hour: 25, day: 311, last: 5 }) };
  assert.equal(holdsOf('delivery'), 12); assert.equal(db.inRoom('delivery').length, 7); for (const a of db.inRoom('delivery')) assert.ok(lookOk(a.look), a.name);
  const st: any = h.state().rooms.find((r: any) => r.id === 'delivery'); assert.deepEqual(st.board, { hour: 25, day: 311, last: 5 }); assert.equal(st.people.length, 7); assert.match(st.rightNow, /25 tokens/);
  assert.equal(h.state().rooms.filter((r: any) => r.board).length, 1);
  h.birthNews({ text: 'a new one, 2 minutes old. the parent does not need directions any more: 28 before it.' });
  const e = db.room('delivery', 1)[0]!; assert.equal(e.kind, 'event'); assert.equal(e.text, '(a new one, 2 minutes old. the parent does not need directions any more: 28 before it.)');
  const a = db.agent('h41')!, r = db.roomRow('delivery')!; const line = await h.line(a, r, db.room('delivery', 8)); assert.ok(line);
  assert.match(asked[0]!, /Real numbers from Base right now: 25 tokens/); assert.match(asked[0]!, /28 before it/); assert.ok(asked[1]!.startsWith(CHECK_QUESTION_WARD));
});
test('a number nobody gave it, or a word about what a maker is, does not go on the paper', async () => {
  for (const [text, ok] of [['28 before it. i stopped asking him for a name', true], ['that makes 31 tonight', false], ['he stayed three minutes. the paper was still warm', true], ['the father is a scammer', false], ['looks like another rug to me', false], ['nobody came. i left the light on anyway', true]] as [string, boolean][]) {
    const { h, db } = house(text); h.births = { sentence: () => 'Real numbers from Base right now: 25 tokens were born in the last hour.', board: () => ({ hour: 25, day: 311, last: 5 }) }; h.birthNews({ text: 'a new one, 2 minutes old. the parent does not need directions any more: 28 before it.' });
    const got = await h.line(db.agent('h42')!, db.roomRow('delivery')!, db.room('delivery', 8)); assert.equal(!!got, ok, text);
  }
  assert.ok(numbersKnown('two of them', '')); assert.ok(!numbersKnown('12 of them', '2 minutes'));
  assert.ok(fixedRules('somebody stole my umbrella', 'line').ok, 'only in the ward'); assert.ok(!fixedRules('buy this one before the others wake up', 'line', modeOf('delivery')).ok);
});
test('which question a room gets', () => {
  assert.ok(checkPrompt('x').startsWith(CHECK_QUESTION)); assert.ok(checkPrompt('x', true).startsWith(CHECK_QUESTION_MARKET)); assert.ok(checkPrompt('x', modeOf('floor')).startsWith(CHECK_QUESTION_MARKET)); assert.ok(checkPrompt('x', modeOf('delivery')).startsWith(CHECK_QUESTION_WARD)); assert.ok(checkPrompt('x', modeOf('bar')).startsWith(CHECK_QUESTION));
});
