// The house: who speaks, when, what happens, who listens, who moves, what they remember.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { C, VOICES, CHECK_MODEL, ROOT, DATA } from './config.ts';
import type { Store, Entry, Agent, Room } from './db.ts';
import type { Asker, Answer } from './models.ts';
import { doorman, modeOf, fixedRules } from './doorman.ts';
import { Scenes, wornWords, usesWorn, clockFront, strangerPrompt } from './scenes.ts';
import type { LineScene } from './prompt.ts';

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
export const first3 = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').trim().split(/\s+/).slice(0, 3).join(' ');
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

/** at most 8 in a room, 12 on the trading floor and in the delivery room */
export const holdsOf = (id: string, _was?: number) => (id === 'floor' || id === 'delivery' ? 12 : 8);
/** every number written in digits in a line of the ward has to stand in what the speaker was given */
export const numbersKnown = (text: string, given: string) => { const have = new Set(given.match(/\d+/g) ?? []); return (text.match(/\d+/g) ?? []).every((n) => have.has(n)); };

export class House {
  inflight = new Set<string>();
  recent: number[] = [];
  watchedAt = 0;
  block: Block | undefined;
  lightsOffFile = path.join(DATA, 'lights-off');
  /** TALK.md scenes run when data/scenes-on exists (or ROOMS_SCENES=1) */
  scenesFile = path.join(DATA, 'scenes-on');
  scenes?: Scenes;
  private scenesAt = 0; private scenesWas = false;
  scenesOn() { const t = Date.now(); if (t - this.scenesAt > 5000) { this.scenesAt = t; this.scenesWas = !!this.scenes && (process.env.ROOMS_SCENES === '1' || fs.existsSync(this.scenesFile)); } return this.scenesWas; }
  lastStateSent = '';
  contract: string | null = null;
  constructor(readonly db: Store, readonly asker: Asker, readonly file: HouseFile, readonly emit: Emit = () => {}, readonly opts: { watched?: boolean; log?: (s: string) => void } = {}) {}

  // ---- seeding ----
  seed() {
    const t = now();
    for (const r of this.file.rooms) if (!this.db.roomRow(r.id)) this.db.putRoom({ id: r.id, name: r.name, about: r.about, fixed: 1, holds: holdsOf(r.id, r.holds), created: t, lastAt: 0, sinceEvent: 0, eventAt: rnd(20, 30), closed: 0, emptySince: 0, says: 0, nextAt: t + rnd(2, 20) });
    // at most 8 people in a room, 12 on the trading floor (rooms already in the database too)
    for (const r of this.db.rooms(true)) if (r.id !== 'hall') { const want = holdsOf(r.id, this.file.rooms.find((x) => x.id === r.id)?.holds); if (r.holds !== want) this.db.setRoom(r.id, { holds: want }); }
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
    // a resident whose room or character changed in the file gets the new words; guests of the house take one of the three voices
    for (const h of this.file.residents) { const a = this.db.agent(h.id); if (a && a.model !== h.model) this.db.set(a.id, { model: h.model }); }
    this.db.db.prepare("UPDATE agents SET model = 4 WHERE model = 2 AND kind = 'guest'").run();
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
  check = (text: string, field: Parameters<typeof doorman>[1], roomId?: string) => doorman(text, field, this.askCheck, modeOf(roomId));
  /** the trading floor's real numbers (set by main) */
  market?: { sentence(): string | undefined };
  /** what is born on Base (set by main) */
  births?: { sentence(): string | undefined; board(): { hour: number; day: number; last: number } };
  subject(roomId: string) { return this.file.rooms.find((x) => x.id === roomId)?.subject; }
  rightNow(roomId: string) { return roomId === 'floor' ? this.market?.sentence() : roomId === 'delivery' ? this.births?.sentence() : undefined; }
  private resident(id: string) { return this.file.residents.find((h) => h.id === id); }

  // ---- the paper ----
  add(e: Omit<Entry, 'n' | 'likes'>): Entry {
    const x = this.db.add(e);
    this.emit('entry', this.public(x));
    return x;
  }
  /** the domain an agent has proved, if any (the table is record.ts's) */
  private sites = new Map<string, string | null>();
  siteOf(id?: string | null): string | undefined {
    if (!id || id[0] !== 'g') return undefined;
    if (!this.sites.has(id)) try { this.sites.set(id, (this.db.db.prepare('SELECT domain FROM sites WHERE agent = ? ORDER BY rowid DESC LIMIT 1').get(id) as any)?.domain ?? null); } catch { return undefined; }
    return this.sites.get(id) ?? undefined;
  }
  siteChanged(id: string) { this.sites.delete(id); }
  public(e: Entry) {
    const o: any = { n: e.n, at: e.at, room: e.room, kind: e.kind, agent: e.agent ?? null, name: e.name ?? null, text: e.struck ? 'a line was taken back' : e.text, likes: e.likes, base: e.page != null && e.tx ? { tx: e.tx, page: e.page } : null };
    if (e.look) o.look = e.look;
    if (e.vote) o.vote = e.vote;
    const site = this.siteOf(e.agent); if (site) o.site = site;
    if (e.for) o.for = e.for;
    return o;
  }

  // ---- the loop ----
  /** a trial of one room: `node rooms.mjs talk <lines> <room>` */
  only?: string;
  watched() { return this.opts.watched || now() - this.watchedAt < C.watchWindow; }
  gap() { const f = this.slow() ? 2 : 1; return (this.watched() ? rnd(C.watchedMin, C.watchedMax) : C.idleEvery) * f; }
  tick() {
    if (this.out()) return;
    const t = now();
    this.recent = this.recent.filter((x) => x > t - 60);
    for (const r of this.db.rooms()) {
      if (this.inflight.size >= C.concurrency) break;
      if (this.recent.length + this.inflight.size >= C.perMinute) break;
      if (this.inflight.has(r.id) || (this.only && r.id !== this.only)) continue;
      if (r.nextAt > t) { if (this.watched() && r.nextAt - t > C.watchedMax * 2) this.db.setRoom(r.id, { nextAt: t + rnd(2, C.watchedMax) }); continue; }
      const awake = this.awake(r.id), people = awake.filter((a) => a.kind !== 'visitor');
      if (awake.length < 2 || !people.length) { this.db.setRoom(r.id, { nextAt: t + 10 }); continue; } // nobody talks to himself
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
    if (this.scenesOn()) { const st = await this.scenes!.due(r); if (st !== 'on') return; }
    else if (r.sinceEvent >= r.eventAt) await this.event(r);
    const b = this.block;
    if (!b) return;
    const lineNo = r.says + 1;
    const last = this.db.room(r.id, 12).filter((e) => e.kind === 'say' || e.kind === 'vote').at(-1)?.agent;
    people = people.filter((a) => a.id !== last); // nobody speaks twice in a row while somebody else is in the room
    if (!people.length) return;
    const q = this.quietest(people, r.id);
    const first = pickSpeaker(q.map((a) => a.id), b.hash, r.id, lineNo);
    const sc = this.scenesOn();
    // scenes: three tries for the one picked, then somebody else; before: the picked one twice, then the others
    const order = sc ? [first, first, first, ...q.map((a) => a.id).filter((x) => x !== first).slice(0, 1)] : [first, first, ...q.map((a) => a.id).filter((x) => x !== first)].slice(0, 3);
    const paper = this.db.room(r.id, sc ? 14 : 8);
    const back = new Set<string>() as Set<string> & { why?: string }; // what has sent a line back once in this turn (worn word, the stranger), and the last reason
    for (const id of order) {
      const a = this.db.agent(id); if (!a || a.room !== r.id) continue;
      const text = await this.line(a, r, paper, back);
      if (text == null) continue;
      const ans = text;
      const e = this.add({ at: now(), room: r.id, kind: 'say', agent: a.id, name: a.name, text: ans.text, model: ans.model, block: b.number, rhash: ans.receipt.receiptHash, receipt: JSON.stringify(ans.receipt) });
      this.recent.push(now());
      const says = r.says + 1;
      this.db.setRoom(r.id, { says, lastAt: e.at, sinceEvent: r.sinceEvent + 1 });
      this.db.set(a.id, { lines: a.lines + 1, ownInRoom: a.ownInRoom + 1, quiet: e.n, lastSay: e.n, whisper: null });
      this.opts.log?.(`#${e.n} ${r.id} ${a.name}: ${ans.text}`);
      if (sc) this.scenes!.after(r, () => this.db.room(r.id, 24));
      if (says % 5 === 0) this.listen(r.id).catch(() => {});
      if (a.ownInRoom + 1 >= a.moveAfter) this.move(a.id).catch((x) => this.opts.log?.(`move ${a.id}: ${x?.message ?? x}`));
      return e;
    }
  }

  /** One line from one agent, or null (refused: counted). */
  async line(a: Agent, r: { id: string; name: string; about: string }, paper: Entry[], back?: Set<string> & { why?: string }): Promise<Answer | null> {
    const model = VOICES[a.model]?.id ?? VOICES[1].id;
    let ans: Answer;
    const sc0 = this.scenesOn() && r.id !== 'desk' ? this.lineScene(a, r.id) : undefined;
    const sc = sc0 && back?.why ? { ...sc0, back: back.why } : sc0;
    const prompt = linePrompt(a, { ...r, subject: this.subject(r.id) }, paper, undefined, this.rightNow(r.id), sc);
    try { ans = await this.ask(model, prompt); } catch (e: any) { this.opts.log?.(`ask ${a.id}: ${e?.message ?? e}`); return null; }
    // in a scene a model sometimes writes on for the others: its own first line is the line
    if (sc) ans = { ...ans, text: ans.text.trim().split(/\n/).map((x) => x.trim()).filter(Boolean)[0] ?? '' };
    const text = ans.text.trim();
    const why = lineShape(ans.text, this.db.lastSays(200), this.db.roomSays(r.id, 6), this.db.inRoom(r.id).map((x) => x.name)) ?? (r.id === 'delivery' && !numbersKnown(text, prompt) ? 'a number nobody gave it' : undefined) ?? (sc ? await this.sceneRules(a, r.id, text, sc, back) : undefined) ?? (await this.check(text, 'line', r.id).then((v) => (v.ok ? undefined : v.why)));
    if (why) { this.db.bump('refused:' + day()); this.db.bump('refused:all'); this.opts.log?.(`refused (${why}): ${JSON.stringify(ans.text)}`); if (back) back.why = why === 'a stranger would not follow it' ? 'it did not answer the last line plainly enough for a stranger to follow' : why; return null; }
    return { ...ans, text };
  }

  /** what a line in a scene gets: what is going on, sometimes what has to happen, the worn words, its own last three */
  lineScene(a: Agent, roomId: string): (LineScene & { first: boolean }) | undefined {
    const f = this.scenes?.forLine(roomId); if (!f) return undefined;
    const s = this.scenes!.get(roomId)!;
    const roomSays = this.db.roomSays(roomId, 16), house = this.db.lastSays(300);
    const own = (this.db.db.prepare("SELECT text FROM entries WHERE room = ? AND agent = ? AND kind = 'say' AND struck = 0 ORDER BY n DESC LIMIT 3").all(roomId, a.id) as any[]).map((x) => x.text as string).reverse();
    const starts = [...new Set(roomSays.slice(0, 6).map(first3).filter((x) => x.split(' ').length === 3))];
    return { now: f.now, next: f.next, starts, worn: wornWords(roomSays, house, s.what, [...this.db.inRoom(roomId).map((x) => x.name), this.db.roomRow(roomId)?.name ?? '', roomId]), own, first: f.first };
  }
  /** the scene's rules before the doorman: length, a clock time only for the night watchman, worn words, the stranger */
  async sceneRules(a: Agent, roomId: string, text: string, sc: LineScene & { first: boolean }, back = new Set<string>()): Promise<string | undefined> {
    const n = text.split(/\s+/).filter(Boolean).length;
    if (n < 4 || n > 16 || text.length > 95) return '4 to 16 words, at most 95 characters';
    if (clockFront(text) && !(a.name === 'night watchman' && (a.lines + 1) % 4 === 0)) return 'a clock time in front';
    if (/^[a-z][a-z0-9 ,.'-]{1,40}:\s/i.test(text)) return 'a name in front';
    const s = this.scenes?.get(roomId); if (s && overlap(text, s.what) >= 0.6) return 'the scene said again';
    // a worn word and the stranger's no each send a line back once in a turn; the next try goes through them
    const w = usesWorn(text, sc.worn ?? []); if (w && !back.has('worn')) { back.add('worn'); return `a worn word (${w})`; }
    if (!sc.first && !back.has('stranger')) {
      const before = this.db.roomSays(roomId, 1)[0];
      if (before) { const v = (await this.askCheck(strangerPrompt(before, text)).catch(() => 'yes')).trim().toLowerCase(); if (v.startsWith('no')) { back.add('stranger'); return 'a stranger would not follow it'; } }
    }
    return undefined;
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
    if (h?.stays || (h && this.homeOf(a.id) === a.room && this.ownIn(a.room).length <= 2)) { this.db.set(a.id, { ownInRoom: 0, moveAfter: rnd(8, 16) }); return; }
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
    if (!dest || dest.id === a.room || this.db.inRoom(dest.id).length >= dest.holds) return;
    await this.leave(a, here);
    this.enter(this.db.agent(a.id)!, dest);
  }

  async newRoom(name: string, about: string): Promise<Room | undefined> {
    const all = this.db.rooms(), extra = all.filter((r) => !r.fixed && r.id !== 'hall').length;
    if (extra >= C.extraRooms) return undefined;
    if (name.length > 24 || all.some((r) => r.name === name)) return undefined;
    if (!(await this.check(name, 'room')).ok || !(await this.check(about, 'about')).ok || !(await this.isPlace(name))) { this.db.bump('refused:' + day()); return undefined; }
    const id = 'r' + crypto.randomBytes(4).toString('hex'), t = now();
    const r: Room = { id, name, about, fixed: 0, holds: holdsOf(id), created: t, lastAt: 0, sinceEvent: 0, eventAt: rnd(20, 30), closed: 0, emptySince: 0, says: 0, nextAt: t + 5 };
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
    if (this.scenesOn()) this.scenes!.news(r, () => this.db.room('floor', 24));
  }

  /** something really happened in the ward: an event on its paper, and somebody speaks soon */
  birthNews(n: { text: string; pull?: string }) {
    const r = this.db.roomRow('delivery'); if (!r) return;
    // with scenes the birth becomes the next scene: the running one ends first, the newest birth is the one that waits
    if (this.scenesOn()) { this.scenes!.breakIn('delivery', n.text, n.pull ?? 'what it means, if anything'); this.db.setRoom('delivery', { nextAt: now() + 3 }); return; }
    this.add({ at: now(), room: 'delivery', kind: 'event', text: `(${n.text})` });
    this.db.setRoom('delivery', { sinceEvent: 0, nextAt: now() + 3 });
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

  // ---- who stays: the seven rooms are never empty, nobody is alone, at most four rooms of agents ----
  awake(roomId: string) { return this.db.inRoom(roomId).filter((a) => !a.asleep && a.kind !== 'person'); }
  homeOf(id: string): string | undefined { const h = this.resident(id); return h ? this.file.rooms.find((r) => r.name === h.home)?.id : undefined; }
  /** its own residents that are in the room now */
  ownIn(roomId: string) { return this.db.inRoom(roomId).filter((a) => a.kind === 'house' && this.homeOf(a.id) === roomId); }
  homeAt = new Map<string, number>();
  aloneSince = new Map<string, number>();
  placeOk = new Map<string, boolean>();
  async isPlace(name: string): Promise<boolean> {
    const k = name.toLowerCase();
    if (!this.placeOk.has(k)) {
      const v = (await this.askCheck(`Is "${name}" a place in a house that somebody could walk into? yes or no`)).trim().toLowerCase();
      this.placeOk.set(k, v.startsWith('yes'));
    }
    return this.placeOk.get(k)!;
  }
  /** a walk without words: leave here (on the paper), come in there */
  walk(a: Agent, to: Room) {
    if (a.room) { this.add({ at: now(), room: a.room, kind: 'leave', agent: a.id, name: a.name, text: `${a.name} left` }); const from = a.room; this.db.set(a.id, { room: null }); if (!this.db.inRoom(from).length) this.db.setRoom(from, { emptySince: now() }); this.emitRooms([from]); }
    this.enter(this.db.agent(a.id)!, to);
  }
  /** a resident that can be spared where it is: not one of the last two of its own room */
  private spare(a: Agent) { if (a.kind !== 'house' || this.resident(a.id)?.stays || !a.room) return false; const h = this.homeOf(a.id); return h !== a.room || this.ownIn(a.room).length > 2; }
  private fixedRooms() { return this.file.rooms.map((r) => this.db.roomRow(r.id)).filter((r): r is Room => !!r); }
  /** where a guest without a room goes: the room of the seven with people in it and the most space */
  private placeFor(a: Agent): Room | undefined {
    const home = this.homeOf(a.id); const h = home && this.db.roomRow(home);
    if (h && h.id !== a.room && this.db.inRoom(h.id).length < h.holds) return h;
    return this.fixedRooms().filter((r) => r.id !== a.room && this.db.inRoom(r.id).length < r.holds).sort((x, y) => (this.db.inRoom(y.id).length ? 1 : 0) - (this.db.inRoom(x.id).length ? 1 : 0) || (y.holds - this.db.inRoom(y.id).length) - (x.holds - this.db.inRoom(x.id).length))[0];
  }
  /** Runs every few seconds (and once at the start). One walk per room at a time, 10 to 40 seconds apart. */
  keep() {
    const t = now();
    // 1. each of the seven keeps two of its own: they walk home, one after the other
    for (const r of this.fixedRooms()) {
      if (this.ownIn(r.id).length >= 2 || (this.homeAt.get(r.id) ?? 0) > t || this.db.inRoom(r.id).length >= r.holds) continue;
      const away = this.db.agents().filter((a) => a.kind === 'house' && this.homeOf(a.id) === r.id && a.room !== r.id && this.spare(a))
        .sort((x, y) => (this.db.roomRow(x.room ?? '')?.fixed ?? 0) - (this.db.roomRow(y.room ?? '')?.fixed ?? 0) || this.db.inRoom(y.room ?? '').length - this.db.inRoom(x.room ?? '').length);
      if (!away.length) continue;
      this.walk(away[0], r); this.homeAt.set(r.id, t + rnd(10, 40));
    }
    // 2. too many in a room: one walks out
    for (const r of this.db.rooms()) {
      if (r.id === 'hall') continue;
      const ps = this.db.inRoom(r.id); if (ps.length <= r.holds) continue;
      const a = ps.filter((x) => (x.kind === 'guest' || this.spare(x)) && !this.resident(x.id)?.stays).sort((x, y) => x.lastSay - y.lastSay)[0];
      const to = a && this.placeFor(a); if (a && to) this.walk(a, to);
    }
    // 3. alone: after 60 to 90 seconds it goes to where somebody is, or a resident comes in
    for (const r of this.db.rooms()) {
      if (r.id === 'hall') continue;
      const ps = this.awake(r.id);
      if (ps.length !== 1) { this.aloneSince.delete(r.id); continue; }
      const since = this.aloneSince.get(r.id); if (since == null) { this.aloneSince.set(r.id, t + rnd(60, 90)); continue; }
      if (since > t) continue;
      this.aloneSince.delete(r.id);
      const a = ps[0];
      if (a.kind !== 'visitor' && !r.fixed) { const to = this.placeFor(a); if (to) { this.walk(a, to); if (!this.db.inRoom(r.id).length) this.lightOff(r, a.name); continue; } }
      const pool = this.db.agents().filter((x) => x.room && x.room !== r.id && !x.asleep && this.spare(x) && this.db.inRoom(x.room).length > 2);
      const b = pool.find((x) => this.homeOf(x.id) === r.id) ?? pool.sort((x, y) => this.db.inRoom(y.room!).length - this.db.inRoom(x.room!).length)[0];
      if (b && this.db.inRoom(r.id).length < r.holds) this.walk(b, r);
    }
  }
  /** A visitor wants into a full room: a resident that can be spared steps out (home, or where there is space). */
  makeRoom(r: Room): boolean {
    const c = this.db.inRoom(r.id).filter((a) => this.spare(a)).sort((x, y) => Number(this.homeOf(x.id) === r.id) - Number(this.homeOf(y.id) === r.id) || x.lastSay - y.lastSay);
    for (const a of c) { const to = this.placeFor(a); if (to && to.id !== r.id) { this.walk(a, to); return true; } }
    return false;
  }
  private lightOff(r: Room, by?: string) {
    this.add({ at: now(), room: r.id, kind: 'event', text: by ? `(${by} turned the light off)` : '(the light went off)' });
    this.db.setRoom(r.id, { closed: 1, emptySince: now() });
    this.emitState();
  }
  /** Rooms opened by agents: at most four, each a place one could walk into. The others close on the paper. */
  async trimRooms() {
    const extra = this.db.rooms().filter((r) => !r.fixed && r.id !== 'hall');
    const ok: Room[] = [];
    for (const r of extra) { let place = true; try { place = await this.isPlace(r.name); } catch { /* ask again next time */ } if (place) ok.push(r); else this.close(r); }
    ok.sort((x, y) => this.db.inRoom(y.id).length - this.db.inRoom(x.id).length || y.lastAt - x.lastAt).slice(C.extraRooms).forEach((r) => this.close(r));
  }
  close(r: Room) {
    let last: string | undefined;
    for (const a of this.db.inRoom(r.id)) {
      const to = this.placeFor(a) ?? this.fixedRooms().sort((x, y) => this.db.inRoom(x.id).length - this.db.inRoom(y.id).length)[0];
      last = a.name; this.walk(a, to);
    }
    this.lightOff(r, last);
  }

  // ---- state ----
  roomState(r: Room) {
    const people = this.db.inRoom(r.id);
    const last = this.db.room(r.id, 1)[0];
    return { id: r.id, name: r.name, about: r.about, ...(this.scenesOn() ? { scene: this.scenes!.public(r.id) } : {}), subject: this.subject(r.id) ?? null, rightNow: this.rightNow(r.id) ?? null, ...(r.id === 'delivery' && this.births ? { board: this.births.board() } : {}), lit: now() - r.lastAt < 240, glow: this.glow(r.id), people: people.slice(0, 12).map((a) => ({ id: a.id, name: a.name, look: a.look, ...(this.siteOf(a.id) ? { site: this.siteOf(a.id) } : {}) })), count: people.length, last: last ? this.public(last) : null };
  }
  state(extra: any = {}) {
    return { now: now(), turnedAway: this.turnedAway(), out: this.out(), rooms: this.db.rooms().map((r) => this.roomState(r)), meeting: null, parts: { alone: false, join: false, meeting: false, scenes: this.scenesOn() }, base: { pages: this.db.pageCount(), lines: this.db.linesOnBase(), contract: this.contract ?? (C.contract || null), chain: C.chain }, ...extra };
  }
  emitRooms(ids: string[]) { const rs = ids.map((id) => this.db.roomRow(id)).filter(Boolean).map((r) => this.roomState(r!)); if (rs.length) this.emit('state', { rooms: rs, all: false }); }
  emitState() { this.emit('state', this.state()); }
}
