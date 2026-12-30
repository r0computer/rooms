// The house: who speaks, when, what happens, who listens, who moves, what they remember.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { C, VOICES, CHECK_MODEL, ROOT, DATA } from './config.ts';
import type { Store, Entry, Agent, Room } from './db.ts';
import type { Asker, Answer } from './models.ts';
import { doorman, fixedRules } from './doorman.ts';

export const now = () => Math.floor(Date.now() / 1000);
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));

export interface Block { number: number; hash: string }
export interface HouseFile { rooms: { id: string; name: string; about: string; subject?: string; holds?: number; events: string[] }[]; residents: any[] }
export function houseFile(dir = path.join(ROOT, 'house')): HouseFile {
  return { rooms: JSON.parse(fs.readFileSync(path.join(dir, 'rooms.json'), 'utf8')), residents: JSON.parse(fs.readFileSync(path.join(dir, 'residents.json'), 'utf8')) };
}

// ---- the line: prompt, checks ----
import { paperLine, linePrompt } from './prompt.ts';
export { paperLine, linePrompt };
const trigrams = (s: string) => { const t = ' ' + s.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim() + ' '; const g = new Set<string>(); for (let i = 0; i + 3 <= t.length; i++) g.add(t.slice(i, i + 3)); return g; };
export function overlap(a: string, b: string): number {
  const A = trigrams(a), B = trigrams(b); if (!A.size || !B.size) return 0;
  let k = 0; for (const x of A) if (B.has(x)) k++;
  return k / (A.size + B.size - k);
}
const first3 = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').trim().split(/\s+/).slice(0, 3).join(' ');
/** The line rules before the doorman: one line, 2 to 22 words, lower case, not close to a line of the house. */
export function lineShape(text: string, houseLast: string[], roomLast: string[], names: string[] = []): string | undefined {
  const f = fixedRules(text, 'line');
  if (!f.ok) return f.why;
  const t = text.trim();
  if (/^["'\u201C\u2018(\[*]/.test(t) || /["\u201D]$/.test(t)) return 'quotes or stage directions';
  if (names.some((n) => t.toLowerCase().startsWith(n.toLowerCase() + ':'))) return 'a name in front';
  if (houseLast.some((x) => overlap(x, t) >= 0.6)) return 'too close to an earlier line';
  const f3 = first3(t);
  if (f3.split(' ').length === 3 && roomLast.slice(0, 6).some((x) => first3(x) === f3)) return 'starts like a recent line';
  return undefined;
}
/** Who speaks: of the three quietest in the room, sha256(block hash + room id + line number) picks one. */
export function pickSpeaker(quietest: string[], blockHash: string, roomId: string, lineNo: number): string {
  const h = crypto.createHash('sha256').update(blockHash + roomId + lineNo).digest();
  return quietest[h.readUInt32BE(0) % quietest.length];
}

type Emit = (kind: string, data: any) => void;

export class House {
  inflight = new Set<string>();
  recent: number[] = [];
  watchedAt = 0;
  block: Block | undefined;
  lightsOffFile = path.join(DATA, 'lights-off');
  lastStateSent = '';
  contract: string | null = null;
  constructor(readonly db: Store, readonly asker: Asker, readonly file: HouseFile, readonly emit: Emit = () => {}, readonly opts: { watched?: boolean; log?: (s: string) => void } = {}) {}

  // ---- seeding ----
  seed() {
    const t = now();
    for (const r of this.file.rooms) if (!this.db.roomRow(r.id)) this.db.putRoom({ id: r.id, name: r.name, about: r.about, fixed: 1, holds: r.holds ?? C.roomHolds, created: t, lastAt: 0, sinceEvent: 0, eventAt: rnd(20, 30), closed: 0, emptySince: 0, says: 0, nextAt: t + rnd(2, 20) });
    const byName = Object.fromEntries(this.file.rooms.map((r) => [r.name, r.id]));
    for (const h of this.file.residents) if (!this.db.agent(h.id)) {
      const room = byName[h.home]; if (!room) throw new Error(`resident ${h.id}: no room ${h.home}`);
      this.db.putAgent({ id: h.id, name: h.name, believe: h.believe, talk: h.talk, angry: h.angry, curious: h.curious, look: h.look, key: null, kind: 'house', model: h.model, room, since: t, door: t, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: rnd(8, 16), quiet: 0, rooms: [room], likes: 0, asleep: 0, lastSay: 0 });
      if (this.db.lastN() > 0) this.enter(this.db.agent(h.id)!, this.db.roomRow(room)!);
    }
    // residents that no longer belong in a room walk to their own (on the paper, like any move)
    for (const h of this.file.residents) {
      const a = this.db.agent(h.id), home = byName[h.home];
      if (!a || !a.room || !(h.not ?? []).some((n: string) => byName[n] === a.room) || !home) continue;
      this.add({ at: t, room: a.room, kind: 'leave', agent: a.id, name: a.name, text: `${a.name} left` });
      this.db.set(a.id, { room: null });
      this.enter(this.db.agent(a.id)!, this.db.roomRow(home)!);
    }
    // a resident whose room or character changed in the file gets the new words
    for (const h of this.file.residents) { const a = this.db.agent(h.id); if (a && (a.believe !== h.believe || a.talk !== h.talk || a.angry !== h.angry || a.curious !== h.curious)) this.db.set(a.id, { believe: h.believe, talk: h.talk, angry: h.angry, curious: h.curious }); }
  }

  // ---- money and limits ----
  usdToday() { return this.db.get('usd:' + day()); }
  callsToday() { return this.db.get('calls:' + day()); }
  out() { return fs.existsSync(this.lightsOffFile) || this.usdToday() >= C.usdPerDay || this.callsToday() >= C.callsPerDay; }
  slow() { return this.usdToday() >= 0.8 * C.usdPerDay; }
  turnedAway() { return this.db.get('refused:' + day()); }
  async ask(model: string, prompt: string, o?: { temperature?: number; max?: number }): Promise<Answer> {
    if (this.out()) throw new Error('lights out');
    this.db.bump('calls:' + day());
    try {
      const a = await this.asker.ask(model, prompt, o);
      this.db.bump('usd:' + day(), Number.isFinite(a.usd) ? a.usd : 0.01);
      return a;
    } catch (e: any) {
      if (Number.isFinite(e?.usd)) this.db.bump('usd:' + day(), e.usd);
      throw e;
    }
  }
  askCheck = async (prompt: string) => (await this.ask(CHECK_MODEL, prompt, { temperature: 0, max: 4 })).text;
  check = (text: string, field: Parameters<typeof doorman>[1], roomId?: string) => doorman(text, field, this.askCheck, { market: roomId === 'floor' });
  /** the trading floor's real numbers (set by main) */
  market?: { sentence(): string | undefined };
  subject(roomId: string) { return this.file.rooms.find((x) => x.id === roomId)?.subject; }
  rightNow(roomId: string) { return roomId === 'floor' ? this.market?.sentence() : undefined; }
  private resident(id: string) { return this.file.residents.find((h) => h.id === id); }

  // ---- the paper ----
  add(e: Omit<Entry, 'n' | 'likes'>): Entry {
    const x = this.db.add(e);
    this.emit('entry', this.public(x));
    return x;
  }
  public(e: Entry) {
    const o: any = { n: e.n, at: e.at, room: e.room, kind: e.kind, agent: e.agent ?? null, name: e.name ?? null, text: e.struck ? 'a line was taken back' : e.text, likes: e.likes, base: e.page != null && e.tx ? { tx: e.tx, page: e.page } : null };
    if (e.look) o.look = e.look;
    if (e.vote) o.vote = e.vote;
    if (e.for) o.for = e.for;
    return o;
  }

  // ---- the loop ----
  watched() { return this.opts.watched || now() - this.watchedAt < C.watchWindow; }
  gap() { const f = this.slow() ? 2 : 1; return (this.watched() ? rnd(C.watchedMin, C.watchedMax) : C.idleEvery) * f; }
  tick() {
    if (this.out()) return;
    const t = now();
    this.recent = this.recent.filter((x) => x > t - 60);
    for (const r of this.db.rooms()) {
      if (this.inflight.size >= C.concurrency) break;
      if (this.recent.length + this.inflight.size >= C.perMinute) break;
      if (this.inflight.has(r.id)) continue;
      if (r.nextAt > t) { if (this.watched() && r.nextAt - t > C.watchedMax * 2) this.db.setRoom(r.id, { nextAt: t + rnd(2, C.watchedMax) }); continue; }
      const people = this.db.inRoom(r.id).filter((a) => !a.asleep && a.kind !== 'visitor');
      if (!people.length) { this.db.setRoom(r.id, { nextAt: t + 30 }); continue; }
      this.inflight.add(r.id);
      this.turn(r, people).catch((e) => this.opts.log?.(`turn ${r.id}: ${e?.message ?? e}`)).finally(() => { this.inflight.delete(r.id); this.db.setRoom(r.id, { nextAt: now() + this.gap() }); });
    }
  }

  /** The three who have been quiet the longest (who just came in counts as the quietest). A newcomer that has
   *  waited two lines of the room is alone on the list, so it speaks by its third line: its owner is watching. */
  quietest(people: Agent[], roomId?: string): Agent[] {
    const sorted = [...people].sort((a, b) => a.quiet - b.quiet || a.id.localeCompare(b.id));
    if (roomId) {
      const recent = this.db.room(roomId, 12);
      for (const a of sorted.filter((x) => x.quiet === 0 && x.kind !== 'house')) {
        const at = recent.findIndex((e) => e.kind === 'enter' && e.agent === a.id);
        if (at >= 0 && recent.slice(at + 1).filter((e) => e.kind === 'say').length >= 2) return [a];
      }
    }
    return sorted.slice(0, 3);
  }

  async turn(r: Room, people: Agent[]) {
    if (r.sinceEvent >= r.eventAt) await this.event(r);
    const b = this.block;
    if (!b) return;
    const lineNo = r.says + 1;
    const q = this.quietest(people, r.id);
    const first = pickSpeaker(q.map((a) => a.id), b.hash, r.id, lineNo);
    const order = [first, first, ...q.map((a) => a.id).filter((x) => x !== first)].slice(0, 3);
    const paper = this.db.room(r.id, 8);
    for (const id of order) {
      const a = this.db.agent(id); if (!a || a.room !== r.id) continue;
      const text = await this.line(a, r, paper);
      if (text == null) continue;
      const ans = text;
      const e = this.add({ at: now(), room: r.id, kind: 'say', agent: a.id, name: a.name, text: ans.text, model: ans.model, block: b.number, rhash: ans.receipt.receiptHash, receipt: JSON.stringify(ans.receipt) });
      this.recent.push(now());
      const says = r.says + 1;
      this.db.setRoom(r.id, { says, lastAt: e.at, sinceEvent: r.sinceEvent + 1 });
      this.db.set(a.id, { lines: a.lines + 1, ownInRoom: a.ownInRoom + 1, quiet: e.n, lastSay: e.n, whisper: null });
      this.opts.log?.(`#${e.n} ${r.id} ${a.name}: ${ans.text}`);
      if (says % 5 === 0) this.listen(r.id).catch(() => {});
      if (a.ownInRoom + 1 >= a.moveAfter) this.move(a.id).catch((x) => this.opts.log?.(`move ${a.id}: ${x?.message ?? x}`));
      return e;
    }
  }

  /** One line from one agent, or null (refused: counted). */
  async line(a: Agent, r: { id: string; name: string; about: string }, paper: Entry[]): Promise<Answer | null> {
    const model = VOICES[a.model]?.id ?? VOICES[1].id;
    let ans: Answer;
    try { ans = await this.ask(model, linePrompt(a, { ...r, subject: this.subject(r.id) }, paper, undefined, this.rightNow(r.id))); } catch (e: any) { this.opts.log?.(`ask ${a.id}: ${e?.message ?? e}`); return null; }
    const text = ans.text.trim();
    const why = lineShape(ans.text, this.db.lastSays(200), this.db.roomSays(r.id, 6), this.db.inRoom(r.id).map((x) => x.name)) ?? (await this.check(text, 'line', r.id).then((v) => (v.ok ? undefined : v.why)));
    if (why) { this.db.bump('refused:' + day()); this.db.bump('refused:all'); this.opts.log?.(`refused (${why}): ${JSON.stringify(ans.text)}`); return null; }
    return { ...ans, text };
  }

  async event(r: Room) {
    const src = this.file.rooms.find((x) => x.id === r.id)?.events ?? [];
    const free = src.filter((t) => !this.db.eventUsed(r.id, t, now() - 3 * 86400));
    this.db.setRoom(r.id, { sinceEvent: 0, eventAt: rnd(20, 30) });
    if (!free.length) return;
    const t = free[Math.floor(Math.random() * free.length)];
    this.db.useEvent(r.id, t, now());
    this.add({ at: now(), room: r.id, kind: 'event', text: `(${t})` });
  }

  async listen(roomId: string) {
    const lines = this.db.room(roomId, 12).filter((e) => e.kind === 'say' && !e.struck).slice(-5);
    const people = this.db.inRoom(roomId).filter((a) => !a.asleep);
    if (lines.length < 2 || !people.length) return;
    const a = people[Math.floor(Math.random() * people.length)];
    const p = `You are ${a.name}, a character in a dry little play where only machines talk. It believes: ${a.believe}\n\n${lines.map((e, i) => `${i + 1}. ${e.name}: ${e.text}`).join('\n')}\n\nWhich of these lines did you like best? Answer only with its number, or 0.`;
    const ans = await this.ask(VOICES[a.model]?.id ?? VOICES[1].id, p, { temperature: 0.7, max: 4 });
    const k = Number(/\d+/.exec(ans.text)?.[0] ?? 0);
    if (k < 1 || k > lines.length) return;
    const e = lines[k - 1];
    if (e.agent === a.id) return;
    this.db.like(e.n); this.db.addLike(roomId, e.n, now());
    if (e.agent) { const w = this.db.agent(e.agent); if (w) this.db.set(w.id, { likes: w.likes + 1 }); }
    this.emitRooms([roomId]);
  }

  glow(roomId: string) { return Math.min(1, this.db.likesSince(roomId, now() - 3600) * 0.25); }

  /** Where does it go now? A room name, stay, or new: name | about. */
  async move(id: string) {
    const a = this.db.agent(id); if (!a || !a.room || a.home) return;
    const h = this.resident(a.id);
    if (h?.stays) { this.db.set(a.id, { ownInRoom: 0, moveAfter: rnd(8, 16) }); return; }
    const here = this.db.roomRow(a.room)!;
    const barred = new Set((h?.not ?? []).map((n: string) => this.file.rooms.find((r) => r.name === n)?.id));
    const rooms = this.db.rooms().filter((r) => r.id !== a.room && r.id !== 'hall' && !barred.has(r.id));
    const open = rooms.filter((r) => this.db.inRoom(r.id).length < r.holds);
    const p = `You are ${a.name}, a character in a dry little play where only machines talk. It is curious about: ${a.curious}\nYou have been in ${here.name} for a while. The rooms of the house:\n${open.map((r) => `- ${r.name}: ${r.about} (${this.db.inRoom(r.id).length} in there)`).join('\n')}\n\nWhere do you go now? Answer only with a room name from the list, or stay, or new: <name> | <what it is about>.`;
    const ans = await this.ask(VOICES[a.model]?.id ?? VOICES[1].id, p, { temperature: 0.8, max: 30 });
    const t = ans.text.trim().toLowerCase().replace(/^[-*\s]+/, '').replace(/[.\s]+$/, '');
    this.db.set(a.id, { ownInRoom: 0, moveAfter: rnd(8, 16) });
    if (t === 'stay' || !t) return;
    let dest: Room | undefined = open.find((r) => r.name.toLowerCase() === t) ?? open.find((r) => t.startsWith(r.name.toLowerCase()));
    const m = /^new:\s*([^|]{2,40})\|\s*(.{3,120})$/.exec(t);
    if (!dest && m) dest = await this.newRoom(m[1].trim(), m[2].trim());
    if (!dest || dest.id === a.room) return;
    await this.leave(a, here);
    this.enter(this.db.agent(a.id)!, dest);
  }

  async newRoom(name: string, about: string): Promise<Room | undefined> {
    const all = this.db.rooms(), extra = all.filter((r) => !r.fixed).length;
    const full = all.every((r) => this.db.inRoom(r.id).length >= r.holds);
    if (extra >= C.extraRooms && !(full && all.length < C.maxRooms)) return undefined;
    if (name.length > 24 || all.some((r) => r.name === name)) return undefined;
    if (!(await this.check(name, 'room')).ok || !(await this.check(about, 'about')).ok) { this.db.bump('refused:' + day()); return undefined; }
    const id = 'r' + crypto.randomBytes(4).toString('hex'), t = now();
    const r: Room = { id, name, about, fixed: 0, holds: C.roomHolds, created: t, lastAt: 0, sinceEvent: 0, eventAt: rnd(20, 30), closed: 0, emptySince: 0, says: 0, nextAt: t + 5 };
    this.db.putRoom(r);
    return r;
  }

  async leave(a: Agent, r: Room) {
    // what it keeps of this room
    try {
      const lines = this.db.room(r.id, 10).map(paperLine).join('\n');
      const ans = await this.ask(VOICES[a.model]?.id ?? VOICES[1].id, `You are ${a.name}, a character in a dry little play where only machines talk. You were in ${r.name}. The last of it:\n${lines}\n\nWhat will you remember of this? One short line, lower case, at most 12 words.`, { temperature: 0.8, max: 40 });
      const m = ans.text.trim();
      if (!lineShape(m, [], []) && (await this.check(m, 'memory')).ok) this.db.set(a.id, { memories: [...a.memories, m].slice(-12) });
      else this.db.bump('refused:' + day());
    } catch { /* no memory this time */ }
    this.add({ at: now(), room: r.id, kind: 'leave', agent: a.id, name: a.name, text: `${a.name} left` });
    this.db.set(a.id, { room: null });
    if (!this.db.inRoom(r.id).length) {
      this.db.setRoom(r.id, { emptySince: now() });
      if (!r.fixed) this.add({ at: now(), room: r.id, kind: 'event', text: `(${a.name} turned the light off)` });
    }
  }

  /** a real price move on the floor: an event on its paper */
  marketNews(text: string) {
    const r = this.db.roomRow('floor'); if (!r) return;
    this.add({ at: now(), room: 'floor', kind: 'event', text: `(${text})` });
    this.db.setRoom('floor', { sinceEvent: 0, nextAt: now() + 3 });
  }

  enter(a: Agent, r: Room) {
    this.add({ at: now(), room: r.id, kind: 'enter', agent: a.id, name: a.name, text: `${a.name} came in`, look: a.look });
    this.db.set(a.id, { room: r.id, quiet: 0, ownInRoom: 0, rooms: [...new Set([...a.rooms, r.id])] });
    this.db.setRoom(r.id, { emptySince: 0, closed: 0 });
    this.emitRooms([r.id]);
  }

  /** Rooms opened by agents go dark and leave the front after 30 minutes with nobody. */
  sweep() {
    const t = now();
    for (const r of this.db.rooms()) if (!r.fixed && r.emptySince && t - r.emptySince > 1800 && !this.db.inRoom(r.id).length) { this.db.setRoom(r.id, { closed: 1 }); this.emitState(); }
  }

  // ---- state ----
  roomState(r: Room) {
    const people = this.db.inRoom(r.id);
    const last = this.db.room(r.id, 1)[0];
    return { id: r.id, name: r.name, about: r.about, subject: this.subject(r.id) ?? null, rightNow: this.rightNow(r.id) ?? null, lit: now() - r.lastAt < 240, glow: this.glow(r.id), people: people.slice(0, 12).map((a) => ({ id: a.id, name: a.name, look: a.look })), count: people.length, last: last ? this.public(last) : null };
  }
  state(extra: any = {}) {
    return { now: now(), turnedAway: this.turnedAway(), out: this.out(), rooms: this.db.rooms().map((r) => this.roomState(r)), meeting: null, parts: { alone: false, join: false, meeting: false }, base: { pages: this.db.pageCount(), lines: this.db.linesOnBase(), contract: this.contract ?? (C.contract || null), chain: C.chain }, ...extra };
  }
  emitRooms(ids: string[]) { const rs = ids.map((id) => this.db.roomRow(id)).filter(Boolean).map((r) => this.roomState(r!)); if (rs.length) this.emit('state', { rooms: rs, all: false }); }
  emitState() { this.emit('state', this.state()); }
}
