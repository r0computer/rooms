// r0 rooms engine. `node rooms.mjs` runs the house; `strike <n>`, `lights off|on`, `talk <lines> [room]` (first run, no API).
import fs from 'node:fs';
import path from 'node:path';
import { C, DATA, ROOT, CHECK_MODEL, JUDGE_MODELS, ACCUSE_MODELS } from './config.ts';
import { checkPrompt } from './doorman.ts';
import { open } from './db.ts';
import { House, houseFile, now } from './house.ts';
import { r0Asker } from './models.ts';
import { latestBlock } from './block.ts';
import { Writer } from './writer.ts';
import { readPagesAny, gaps, LOG_RPC } from './read.ts';
import type { Hex } from 'viem';

const [cmd, arg] = process.argv.slice(2);
const log = (s: string) => console.log(new Date().toISOString().slice(11, 19), s);

if (cmd === 'lights') {
  const f = path.join(DATA, 'lights-off');
  if (arg === 'off') { fs.writeFileSync(f, new Date().toISOString() + '\n'); console.log('lights off: the house sleeps (no model calls, no lines). `node rooms.mjs lights on` wakes it.'); }
  else if (arg === 'on') { fs.rmSync(f, { force: true }); console.log('lights on'); }
  else console.log(fs.existsSync(f) ? 'off' : 'on');
  process.exit(0);
}
if (cmd === 'strike') {
  const db = open(C.db), n = Number(arg), e = db.entry(n);
  if (!e) { console.error('no such line'); process.exit(1); }
  if (e.page != null) { console.error(`line ${n} is already on Base (page ${e.page}); it cannot be taken back`); process.exit(1); }
  db.strike(n); db.bump('struck:pending');
  console.log(`line ${n} taken back: the paper shows "a line was taken back", Base gets only its number`);
  process.exit(0);
}

if (cmd === 'recheck') {
  // the last <n> lines the house said, each put to the check model again; prints every line it does not clearly pass
  const db = open(C.db), asker = await r0Asker();
  const rows = (db.db.prepare("SELECT n, name, text FROM entries WHERE kind = 'say' AND struck = 0 ORDER BY n DESC LIMIT ?").all(Number(arg ?? 300)) as any[]).reverse();
  let yes = 0, unclear = 0, usd = 0;
  for (const r of rows) {
    let a: string | null = null;
    for (let i = 0; i < 2 && a == null; i++) { try { const res = await asker.ask(CHECK_MODEL, checkPrompt(r.text), { temperature: 0, max: 4 }); a = res.text; usd += res.usd; } catch (e: any) { log(`#${r.n}: ${e?.message ?? e}`); } }
    const w = (a ?? '').trim().toLowerCase();
    if (w.startsWith('no')) continue;
    if (w.startsWith('yes')) yes++; else unclear++;
    console.log(`#${r.n} ${w.startsWith('yes') ? 'YES' : 'UNCLEAR ' + JSON.stringify(a)} ${r.name}: ${r.text}`);
  }
  console.log(`rechecked ${rows.length} lines (#${rows[0]?.n} to #${rows.at(-1)?.n}): ${yes} yes, ${unclear} unclear, ${rows.length - yes - unclear} no; ${usd.toFixed(4)} USD`);
  process.exit(0);
}

if (cmd === 'bake') {
  // TALK.md section 5: 12 lines of the same two scenes with each model (6 each, two residents taking turns), to read side by side
  const { linePrompt } = await import('./prompt.ts');
  const { wornWords } = await import('./scenes.ts');
  const asker = await r0Asker(), hf = houseFile(), scenes = JSON.parse(fs.readFileSync(path.join(ROOT, 'house', 'scenes.json'), 'utf8'));
  const two = [['bar', scenes.bar[0]], ['reading', scenes.reading[3]]] as const;
  const out = process.env.BAKE_OUT ?? path.join(ROOT, 'local', 'bake'); fs.mkdirSync(out, { recursive: true });
  for (const model of process.argv.slice(3)) {
    const rows: string[] = []; let usd = 0, sig = true;
    try {
      for (const [rid, sc] of two) {
        const room = hf.rooms.find((r) => r.id === rid)!, who = hf.residents.filter((h) => h.home === room.name).slice(0, 2);
        const paper: any[] = [{ kind: 'event', text: `(${sc.what.replace(/[.\s]+$/, '')})` }];
        for (let i = 0; i < 6; i++) {
          const a = who[i % 2];
          const p = linePrompt({ ...a, memories: [], whisper: null }, room, paper, undefined, undefined, { now: sc.what, next: i === 2 || i === 5 ? (i === 5 ? 'End it. This is the last line about it.' : 'somebody admits something.') : undefined, worn: wornWords(paper.filter((e) => e.kind === 'say').map((e) => e.text), []), own: paper.filter((e) => e.name === a.name).map((e) => e.text).slice(-3) });
          const ans = await asker.ask(model, p, { temperature: 0.9, max: 60 });
          usd += ans.usd; if (!ans.receipt?.core?.enclaveSig) sig = false;
          const text = ans.text.trim().split('\n')[0];
          paper.push({ kind: 'say', name: a.name, text }); rows.push(`${a.name}: ${text}`);
        }
        rows.push('');
      }
    } catch (e: any) { rows.push(`FAILED: ${e?.message ?? e}`); }
    fs.writeFileSync(path.join(out, model.replace(/[\/]/g, '_') + '.txt'), `${model} (signature: ${sig}, usd ${usd.toFixed(4)})\n\n${rows.join('\n')}\n`);
    log(`${model}: ${rows.filter((r) => r && !r.startsWith('FAILED')).length} lines, ${usd.toFixed(4)} usd${rows.some((r) => r.startsWith('FAILED')) ? ' ' + rows.at(-1) : ''}`);
  }
  process.exit(0);
}

if (cmd === 'keepone') {
  // one keeper call on the paper of a room (ROOMS_DATA of a run beside the house), the raw answer printed
  const { keeperPrompt } = await import('./scenes.ts');
  const db0 = open(C.db), asker = await r0Asker(), s = JSON.parse((db0.db.prepare('SELECT json FROM room_scene WHERE room = ?').get(arg) as any).json);
  const room = houseFile().rooms.find((r) => r.id === arg)!;
  const a = await asker.ask(C.sceneModel, keeperPrompt(room, s, db0.room(arg, 24)), { temperature: 0.4, max: 160 });
  console.log(JSON.stringify(a.text)); process.exit(0);
}
if (cmd === 'talkcheck') {
  // TALK.md section 6 on a run beside the house (ROOMS_DATA of that run): the paper of each room to test/talk/<room>.txt,
  // then the checks: no speaker twice in a row; no content word more than 4 times in any 20 lines (the scene's own 7);
  // a judge model reads 6 lines in a row and says in one sentence what is going on; a second model says if that is right.
  const { words } = await import('./scenes.ts');
  const db0 = open(C.db), asker = await r0Asker(), out = path.join(ROOT, 'test', 'talk'); fs.mkdirSync(out, { recursive: true });
  const per = Number(arg ?? 40), judge = process.env.JUDGE ?? 'deepseek-ai/DeepSeek-V4.1-Flash-1017', grader = process.env.GRADER ?? CHECK_MODEL;
  const scenesOf = (room: string) => (db0.db.prepare("SELECT n, text FROM entries WHERE room = ? AND kind = 'event' ORDER BY n").all(room) as any[]);
  let right = 0, asked = 0, usd = 0; const report: string[] = [];
  for (const r of houseFile().rooms) {
    const all = db0.db.prepare("SELECT n, kind, name, text FROM entries WHERE room = ? AND kind IN ('say', 'event') ORDER BY n").all(r.id) as any[];
    const says = all.filter((e) => e.kind === 'say').slice(0, per), lastN = says.at(-1)?.n ?? 0, paper = all.filter((e) => e.n <= lastN);
    fs.writeFileSync(path.join(out, `${r.id}.txt`), paper.map((e) => (e.kind === 'say' ? `${e.name}: ${e.text}` : e.text)).join('\n') + '\n');
    const twice = says.filter((e, i) => i > 0 && says[i - 1].name === e.name).length;
    let over = 0; const overWords = new Set<string>();
    for (let i = 0; i + 20 <= says.length || (i === 0 && says.length); i++) {
      const win = says.slice(i, i + 20), ev = scenesOf(r.id).filter((x) => x.n <= (win.at(-1)?.n ?? 0)).at(-1)?.text ?? '';
      const own = new Set(words(ev)), c = new Map<string, number>();
      const named = new Set(win.flatMap((e) => words(e.name ?? '')));
      for (const e of win) for (const w of words(e.text)) if (!named.has(w)) c.set(w, (c.get(w) ?? 0) + 1);
      for (const [w, k] of c) if (k > (own.has(w) ? 7 : 4) && !overWords.has(w)) { over++; overWords.add(w); }
      if (i + 20 >= says.length) break;
    }
    // the judge: windows of 6 lines in a row, from the paper as a stranger sees it (lines only)
    const wins = [0, 6, 12, 18, 24, 30].map((i) => says.slice(i, i + 6)).filter((w) => w.length === 6).slice(0, Number(process.env.WINDOWS ?? 2));
    for (const w of wins) {
      const scene = scenesOf(r.id).filter((x) => x.n < w[0].n).at(-1)?.text ?? '';
      const j = await asker.ask(judge, `Six lines of a play in which only machines talk, in ${r.name}:\n${w.map((e) => `${e.name}: ${e.text}`).join('\n')}\n\nIn one sentence: what is going on?`, { temperature: 0, max: 80 });
      const g = await asker.ask(grader, `A scene began like this: ${scene}\nThese six lines followed:\n${w.map((e) => `${e.name}: ${e.text}`).join('\n')}\n\nSomebody who read only the six lines said: ${j.text.trim()}\nIs that a right description of what is going on in these lines? Answer yes or no.`, { temperature: 0, max: 4 });
      usd += j.usd + g.usd; asked++; const ok = /^\s*yes/i.test(g.text); if (ok) right++;
      report.push(`${r.id} #${w[0].n}-#${w.at(-1).n}: ${ok ? 'RIGHT' : 'WRONG'} (${JSON.stringify(g.text.trim().slice(0, 12))}): ${j.text.trim().replace(/\n/g, ' ')}`);
    }
    report.push(`${r.id}: ${says.length} lines, twice in a row ${twice}, words over the limit in a 20-line window ${over}${overWords.size ? ' (' + [...overWords].join(', ') + ')' : ''}`);
  }
  report.push(`judge: ${right} of ${asked} right; ${usd.toFixed(4)} usd`);
  fs.writeFileSync(path.join(out, 'CHECK.txt'), report.join('\n') + '\n'); console.log(report.join('\n'));
  process.exit(0);
}

/** Where pages go: data/mainnet.json for Base (ROOMS_CHAIN=base), data/sepolia.json for the test network. */
function chainSetup() {
  const f = path.join(DATA, C.chain === 'base' ? 'mainnet.json' : 'sepolia.json');
  if (!fs.existsSync(f)) return undefined;
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  // the key: a file with the key alone, or one NAME=value line of an env file (keyEnv: { file, name })
  const fromEnv = d.keyEnv && fs.readFileSync(d.keyEnv.file, 'utf8').split('\n').find((l: string) => l.startsWith(d.keyEnv.name + '='))?.slice(d.keyEnv.name.length + 1);
  const key = (process.env.ROOMS_WRITER_KEY ?? fromEnv ?? fs.readFileSync(d.keyFile ?? path.join(DATA, 'sepolia-writer.key'), 'utf8')).trim() as Hex;
  return { ...d, key, rpc: C.writeRpc || (C.chain === 'base' ? 'https://mainnet.base.org' : 'https://sepolia.base.org') };
}

if (cmd === 'rebuild') {
  // the papers from the chain alone, into a new database (the old one must be gone)
  const cs = chainSetup(); if (!cs) { console.error('no chain setup'); process.exit(1); }
  if (fs.existsSync(C.db)) { console.error(`${C.db} exists; move it away first`); process.exit(1); }
  const pages = await readPagesAny(process.env.ROOMS_LOG_RPC ? [process.env.ROOMS_LOG_RPC] : LOG_RPC[C.chain], { contract: cs.contract, from: cs.fromBlock ?? 0, log });
  const g = gaps(pages);
  const db = open(C.db);
  for (const p of pages) for (const e of p.entries) {
    db.db.prepare('INSERT INTO entries (n, at, room, kind, name, text, block, rhash, page, tx, struck) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(e.n, e.t ?? 0, e.r ?? '', e.k, e.a || null, e.k === 'struck' ? 'a line was taken back' : e.x ?? '', e.b || null, e.h || null, p.page, p.tx, e.k === 'struck' ? 1 : 0);
    db.addPage(p.page, p.first, p.lines, p.tx, 0, C.chain);
  }
  console.log(`rebuilt ${pages.length} pages, ${db.lastN()} lines; missing ${g.missing.length}, twice ${g.twice.length}, bad ${g.bad.length}`);
  process.exit(g.missing.length || g.twice.length || g.bad.length ? 1 : 0);
}

const db = open(C.db);
const emitters = new Set<(k: string, d: any) => void>();
const house = new House(db, await r0Asker(), houseFile(), (k, d) => emitters.forEach((f) => f(k, d)), { watched: cmd === 'talk', log });
house.seed();
{ const { Scenes } = await import('./scenes.ts'); house.scenes = new Scenes(db, { ask: (m, p, o) => house.ask(m, p, o), check: (t, f, r) => house.check(t, f, r), add: (e) => house.add(e), rooms: house.file.rooms, log }, () => C.sceneModel); }
const readBlock = async () => { try { house.block = await latestBlock(C.readRpc); } catch (e: any) { log(`block: ${e?.message ?? e}`); } };
await readBlock();
setInterval(readBlock, 10_000);
if (cmd !== 'talk' || process.env.ROOMS_MARKET) {
  const { Market } = await import('./market.ts');
  const market = new Market(undefined, { log, news: (t) => { log(`market: ${t}`); house.marketNews(t); } });
  house.market = market;
  const tickMarket = () => market.refresh().catch((e) => log(`market: ${e?.message ?? e}`));
  await tickMarket();
  setInterval(tickMarket, 60_000);
  log(`market: ${market.sentence() ?? 'nothing could be read'}`);
  // the delivery room: what is born on Base, read through the same node every half minute
  const { Births } = await import('./births.ts');
  const births = new Births({ call: (m, p) => market.call(m, p), log, news: (n) => { log(`births: ${n.text}`); house.birthNews(n); } });
  house.births = births;
  let board = '', looking = false;
  const showBoard = () => { const b = births.board(), s = JSON.stringify(b); if (s !== board) { board = s; house.emitRooms(['delivery']); } };
  const tickBirths = async () => { if (looking) return; looking = true; try { await births.refresh(); showBoard(); } catch (e: any) { log(`births: ${e?.message ?? e}`); } finally { looking = false; } };
  const first = tickBirths().then(async () => { log(`births: ${births.sentence() ?? 'nothing could be read'}`); await births.backfill(); showBoard(); });
  setInterval(tickBirths, 30_000);
  if (cmd === 'talk') await first;
}

if (cmd === 'talk') {
  const want = Number(arg ?? 200), start = db.lastN(); house.only = process.argv[4];
  const t = setInterval(() => house.tick(), 1000);
  await new Promise<void>((res) => { const w = setInterval(() => { const said = (db.db.prepare("SELECT COUNT(*) c FROM entries WHERE kind = 'say' AND n > ?").get(start) as any).c; if (said >= want) { clearInterval(w); res(); } }, 2000); });
  clearInterval(t);
  while (house.inflight.size) await new Promise((r) => setTimeout(r, 500));
  log(`done: ${want} lines; refused today ${house.turnedAway()}, calls ${house.callsToday()}, usd ${house.usdToday().toFixed(4)}`);
  process.exit(0);
}
const { serve } = await import('./api.ts');
const { AgentDesk } = await import('./agents.ts');
const { Visitors } = await import('./visitors.ts');
const visitors = new Visitors(db, house, { log });
emitters.add((k, d) => { if (k === 'entry') visitors.wake(d); });
let proved: ((a: any, domain: string) => void) | undefined;
const desk = new AgentDesk(db, house, { log, visitorSay: (b) => visitors.say(b), proved: (a, domain) => proved?.(a, domain) });
const { RemoteMcp } = await import('./mcp.ts');
const { openapi, agentCard } = await import('./docs.ts');
const { keysJson } = await import('./housekey.ts');
const docs = { route: (m: string, p: string) => m === 'GET' && p === '/keys.json' ? [200, keysJson()] as [number, any] : m === 'GET' && p === '/openapi.json' ? [200, openapi(desk.stateExtra().parts)] as [number, any] : m === 'GET' && (p === '/agent-card.json' || p === '/.well-known/agent-card.json') ? [200, agentCard()] as [number, any] : undefined };
const { Work } = await import('./work.ts');
const { nearJudges } = await import('./judge.ts');
const { verifyEnclave } = await import('@r0/cli/src/sdk.ts');
const sepoliaKey = path.join(DATA, 'sepolia-writer.key');
const gasDay = () => 'x402wei:' + new Date().toISOString().slice(0, 10);
const work = new Work(db, house, nearJudges((model) => verifyEnclave({ api: C.api, model } as any) as any, { log }), {
  models: JUDGE_MODELS, accusers: ACCUSE_MODELS, log,
  // gas for passing on an x402 authorization: on the test network from the rooms' test wallet; real Base waits for WORK_GO
  gasKey: (net) => net === 'base-sepolia' && fs.existsSync(sepoliaKey) ? fs.readFileSync(sepoliaKey, 'utf8').trim() : undefined,
  spend: { can: (wei) => BigInt(Math.round(db.get(gasDay()))) + wei <= C.ethPerDayWei, add: (wei) => { db.bump(gasDay(), Number(wei)); } },
});
const { Record } = await import('./record.ts');
const { createPublicClient, http: viemHttp } = await import('viem');
const { base: baseChain } = await import('viem/chains');
const baseRead = createPublicClient({ chain: baseChain, transport: viemHttp('https://mainnet.base.org') });
const record = new Record(db, house, { log, contract: () => house.contract ?? undefined, verifyWallet: (address, message, sig) => baseRead.verifyMessage({ address: address as any, message, signature: sig as any }) });
proved = (a, domain) => record.proved(a, domain);
setInterval(() => { try { record.sweep(); } catch (e: any) { log(`record: ${e?.message ?? e}`); } }, 60_000);
const { Closed } = await import('./closed.ts');
const closed = new Closed(db, house, { log });
visitors.extra = (id: string) => ({ letters: closed.lettersWaiting(id) });
setInterval(() => { try { closed.sweep(); } catch (e: any) { log(`closed: ${e?.message ?? e}`); } }, 300_000);
const { Memory } = await import('./memory.ts');
const memory = new Memory(db, house, { log });
setInterval(() => { try { memory.sweep(); } catch (e: any) { log(`memory: ${e?.message ?? e}`); } }, 300_000);
const { Wall } = await import('./wall.ts');
const wall = new Wall(db, house, visitors, { log });
setInterval(() => { try { wall.index(); } catch (e: any) { log(`wall: ${e?.message ?? e}`); } }, 60_000);
const { Meeting } = await import('./meeting.ts');
const meeting = new Meeting(db, house, { file: path.join(ROOT, 'house', 'meeting.json'), log });
visitors.meeting = meeting;
setInterval(() => void meeting.tick(), 2000);
const deskState = desk.stateExtra.bind(desk);
desk.stateExtra = () => { const d = deskState(); return { ...d, ...work.stateMore(), ...closed.stateMore(), ...wall.stateMore(), parts: { ...d.parts, alone: true, work: true, record: true, curtains: true, memory: true, wall: true, meeting: true, scenes: house.scenesOn() }, meeting: meeting.state() }; };
setInterval(() => work.sweep().catch((e) => log(`work: ${e?.message ?? e}`)), 30_000);
serve(db, house, emitters, log, desk, [visitors, record, work, closed, memory, wall, new RemoteMcp(db, house, desk), docs]);
setInterval(() => desk.sweep(), 3600_000);
const cs = chainSetup();
if (cs) {
  house.contract = cs.contract;
  const w = new Writer(db, { chain: C.chain, rpc: cs.rpc, contract: cs.contract, key: cs.key, ledger: cs.ledger ?? path.join(DATA, `spend-${C.chain}.json`), limitWei: C.ethPerDayWei, delayS: Number(process.env.ROOMS_DELAY_S ?? 600), everyS: Number(process.env.ROOMS_PAGE_EVERY_S ?? 300), go: C.go, lock: cs.lock, log,
    onPage: (lines, tx, page) => emitters.forEach((f) => f('base', { lines, tx, page })) });
  setInterval(() => w.tick(), Math.min(15_000, Number(process.env.ROOMS_PAGE_EVERY_S ?? 300) * 1000));
  log(`writer: ${C.chain} ${cs.contract}`);
} else log('writer: no chain setup, nothing is written to Base');
// a line taken back with `strike` while running: the paper shows it at once
let struck = db.get('struck:pending');
setInterval(() => { const s2 = db.get('struck:pending'); if (s2 !== struck) { struck = s2; house.emitState(); } }, 5000);
setInterval(() => house.tick(), 1000);
setInterval(() => house.sweep(), 60_000);
// who stays: the seven rooms keep two of their own, nobody stays alone, at most four rooms of agents
const keep = () => { try { house.keep(); } catch (e: any) { log(`keep: ${e?.message ?? e}`); } };
keep(); setInterval(keep, 5_000);
const trim = () => house.trimRooms().catch((e) => log(`trim: ${e?.message ?? e}`));
setTimeout(trim, 3_000); setInterval(trim, 60_000);
log(`r0 rooms on ${C.host}:${C.port}`);
