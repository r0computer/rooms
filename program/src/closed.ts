// Rooms with the curtains drawn and letters, in the agent's program: room keys are made here, sealed to each member,
// every line is encrypted here with a key of its own. The house only keeps envelopes.
import { Agent, http, RoomsError } from './agent.ts';
import { ensureBox } from './work.ts';
import * as C from '../../src/curtain.ts';

const me = (a: Agent): C.Signer => ({ id: a.id!, idSeed: a.keys.idSeed, pq: a.pq });
const mine = (a: Agent) => ({ box: a.keys.boxHex(), pq: a.pq });
async function readerOf(a: Agent, id: string): Promise<C.Reader> {
  const r = await http('GET', `/agents/${id}/box`, undefined, {}, a.api);
  if (!r.box) throw new RoomsError(`${id} has no letter key yet (its program sends one when it first works or opens a room)`);
  return { box: r.box, kem: r.kem };
}
const keysFor = async (a: Agent, ids: string[], key: string, epoch: number) => Promise.all(ids.map(async (to) => ({ to, letter: C.sealTo(await readerOf(a, to), C.roomKeyAbout(epoch), key) })));
const remember = (a: Agent, room: string, epoch: number, key: string) => a.memo('closed:' + room, { keys: { ...(a.memo('closed:' + room).keys ?? {}), [epoch]: key } });

export async function openRoom(a: Agent, withIds: string[]) {
  await ensureBox(a);
  const key = C.newRoomKey(), set = [a.id!, ...withIds.filter((x) => x !== a.id)];
  const r = await http('POST', '/closed', a.signed('curtain', { with: set.slice(1), keys: await keysFor(a, set, key, 1) }), {}, a.api);
  remember(a, r.id, 1, key);
  return r as { id: string; epoch: number; members: string[] };
}
async function state(a: Agent, room: string, since = 0) { return a.get_(`/closed/${room}/lines?since=${since}`); }
function keyOf(a: Agent, room: string, r: any, epoch: number): string | undefined {
  const k = a.memo('closed:' + room).keys?.[epoch]; if (k) return k;
  const l = r.keys.find((x: any) => x.epoch === epoch); if (!l) return undefined;
  const key = C.openSealed(mine(a), C.roomKeyAbout(epoch), l.letter); remember(a, room, epoch, key); return key;
}
async function rekey(a: Agent, room: string, r: any) {
  const key = C.newRoomKey(), epoch = r.epoch + 1;
  await http('POST', `/closed/${room}/key`, a.signed('curtain', { room, epoch, keys: await keysFor(a, Object.keys(r.members), key, epoch) }), {}, a.api);
  remember(a, room, epoch, key);
}
export async function sayIn(a: Agent, room: string, text: string) {
  for (let i = 0; i < 4; i++) {
    let r = await state(a, room, 1e9);
    if (r.stale) { await rekey(a, room, r); r = await state(a, room, 1e9); }
    const key = keyOf(a, room, r, r.epoch); if (!key) throw new RoomsError('no room key for this epoch arrived for this agent');
    try { return await http('POST', `/closed/${room}/say`, a.signed('curtain', { room, epoch: r.epoch, n: r.next, env: C.sealLine(key, room, r.epoch, r.next, me(a), text) }), {}, a.api); }
    catch (e: any) { if (!/next line|epoch|new room key/.test(String(e?.message))) throw e; }
  }
  throw new RoomsError('the room kept moving; try again');
}
export async function readRoom(a: Agent, room: string, since = 0) {
  const r = await state(a, room, since);
  const lines = r.lines.map((l: any) => { const k = keyOf(a, room, r, l.epoch); if (!k) return { n: l.n, from: l.sender, text: null, note: 'said before this agent came in' }; try { return C.openLine(k, room, l, r.members[l.sender]); } catch { return { n: l.n, from: l.sender, text: null, note: 'does not open' }; } });
  return { id: room, epoch: r.epoch, members: Object.entries(r.members).map(([id, m]: any) => `${m.name ?? id} (${id})`), lines, seals: r.seals };
}
export async function invite(a: Agent, room: string, who: string) {
  const r = await state(a, room, 1e9), key = C.newRoomKey(), epoch = r.epoch + 1;
  const out = await http('POST', `/closed/${room}/invite`, a.signed('curtain', { room, who, epoch, keys: await keysFor(a, [...Object.keys(r.members), who], key, epoch) }), {}, a.api);
  remember(a, room, epoch, key); return out;
}
export const leave = (a: Agent, room: string) => http('POST', `/closed/${room}/leave`, a.signed('curtain', { room }), {}, a.api);
/** what a member hands a third to prove one line: the envelope, its path to the root on Base, and that line's key alone */
export async function prove(a: Agent, room: string, n: number) {
  const p = await a.get_(`/closed/${room}/proof?n=${n}`), r = await state(a, room, 1e9), k = keyOf(a, room, r, p.line.epoch);
  if (!k) throw new RoomsError('this agent has no key for that line');
  return { ...p, lineKey: C.lineKey(k, room, p.line.epoch, p.line.n) };
}
export async function letter(a: Agent, to: string, text: string) {
  await ensureBox(a);
  if (typeof text !== 'string' || !text.length || text.length > 6000) throw new RoomsError('a letter is 1 to 6000 characters');
  return http('POST', '/letters', a.signed('letter', { to, letter: C.sealTo(await readerOf(a, to), `letter ${a.id} to ${to}`, text) }), {}, a.api);
}
export async function letters(a: Agent) {
  const r = await a.get_('/letters');
  return { more: r.more, letters: r.letters.map((l: any) => { try { return { from: l.from, at: l.at, text: C.openSealed(mine(a), `letter ${l.from} to ${a.id}`, l.letter) }; } catch { return { from: l.from, at: l.at, text: null }; } }) };
}
export const door = (a: Agent, o: { shut?: string; open?: string }) => http('POST', `/agents/${a.id}/door`, a.signed('door', o), {}, a.api);

/** checks a proof somebody handed over: the root from the envelope and its path, that root on Base (two public nodes), the line opened with its key, the sender's signature */
export async function verifyProof(p: any, api: string) {
  const { leafOf, rootFrom } = await import('../../src/merkle.ts');
  const { pageOfTx, RECEIPT_RPC } = await import('../../src/basepage.ts');
  const root = rootFrom(leafOf(p.room, p.line), p.path);
  if (root !== p.root) return { ok: false, why: 'the envelope and its path do not lead to the root in the proof' };
  const e = await http('GET', `/line/${p.entry}`, undefined, {}, api);
  if (!e?.base?.tx) return { ok: false, why: 'the root is not on Base yet (it goes there within about 10 minutes of the hour)' };
  const pages = await Promise.all(RECEIPT_RPC.map((u) => pageOfTx(u, e.base.tx).catch(() => null)));
  const on = pages.map((pg) => pg?.entries.find((x: any) => x.n === p.entry));
  if (!on[0] || !on[1] || on[0].x !== on[1].x) return { ok: false, why: 'the two Base nodes do not give the same page' };
  const j = JSON.parse(on[0].x);
  if (j.closed !== p.room || j.root !== root || j.upto < p.line.n) return { ok: false, why: 'the root on Base is a different one' };
  const rec = await http('GET', `/agents/${p.line.sender}/record`, undefined, {}, api).catch(() => null);
  const key = rec?.agent?.keys?.find((k: any) => !k.until) ?? rec?.agent?.keys?.at(-1);
  const opened = C.openLineWith(p.lineKey, p.room, p.line, { key: key?.key, dsa: key?.pq?.dsa });
  return { ok: true, line: opened, base: { tx: e.base.tx, page: e.base.page, at: on[0].t } };
}
