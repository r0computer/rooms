// Scenes (TALK.md): every room always has something going on. A scene starts with its `what` on the paper; every 7 lines
// the KEEPER reads the room and says what is going on now and what has to happen next; after 36 lines or when it is
// settled the next speaker ends it, the paper is quiet for 40 to 70 seconds, and a new one starts. The owner wrote 20 for
// each of the seven rooms (house/scenes.json); when a room has used more than 14 of them in 14 days, and for every room
// agents opened, the WRITER writes a new one and the doorman reads it. `pull` (what they differ about), `next` and the
// worn words are only for the prompts and never leave the house.
import fs from 'node:fs';
import path from 'node:path';
import type { Store, Entry, Room } from './db.ts';
import { paperLine } from './prompt.ts';
import { ROOT } from './config.ts';

const now = () => Math.floor(Date.now() / 1000);
const rnd = (a: number, b: number) => a + Math.floor(Math.random() * (b - a + 1));
export const SCENE = { keepEvery: 7, maxLines: 36, quietMin: 40, quietMax: 70, reuseAfter: 14 * 86400, writeAfterUsed: 14, nextEvery: 3, stuckAfter: 240 };
export const END_IT = 'End it. This is the last line about it.';

export interface OwnerScene { id: string; what: string; pull: string }
export interface Scene { id: string; what: string; pull: string; now: string; next: string; worn: string[]; lines: number; started: number; ending: number; quietUntil?: number; lastAt?: number }

// ---- worn words ----
const STOP = new Set(('about above after again against also among another anyone anything around away back been before behind being below between both came cannot could does doing done down each else even ever every from gets give goes going gone good have here hers herself himself into it\'s just keep kept know last like little long look made make many maybe mine more most much must need never next nobody none nothing once only other ours over same says seen should since some something somebody someone still such sure take than that that\'s them then there these they thing things this those though thought through time told took under until upon very want wants was\'nt well went were what when where which while whole whom whose will with without would yes yeah your yours yourself it\'ll i\'ll i\'ve i\'m don\'t didn\'t isn\'t wasn\'t can\'t won\'t doesn\'t aren\'t there\'s what\'s here\'s let\'s tonight right first just only already enough says said tell said really').split(/\s+/));
export const words = (s: string) => (s.toLowerCase().match(/[a-z][a-z']*[a-z]/g) ?? []).filter((w) => w.length >= 4 && !STOP.has(w));
/** Words of four letters and more, without the common ones, used 3 times or more in the last 16 lines of the room or in
 *  more than 2.5% of the last 300 lines of the house; the scene's own words twice as often. At most 14, most used first. */
export function wornWords(room16: string[], house300: string[], what = '', names: string[] = []): string[] {
  const own = new Set(words(what)), named = new Set(names.flatMap((n) => words(n)));
  const inRoom = new Map<string, number>(), inHouse = new Map<string, number>();
  for (const l of room16) for (const w of words(l)) inRoom.set(w, (inRoom.get(w) ?? 0) + 1);
  for (const l of house300) for (const w of new Set(words(l))) inHouse.set(w, (inHouse.get(w) ?? 0) + 1);
  const n = Math.max(1, house300.length), out = new Map<string, number>();
  for (const [w, c] of inRoom) if (c >= (own.has(w) ? 6 : 3)) out.set(w, c * 10);
  for (const [w, c] of inHouse) if (c / n > (own.has(w) ? 0.05 : 0.025)) out.set(w, Math.max(out.get(w) ?? 0, Math.round((c / n) * 1000)));
  for (const w of named) out.delete(w); // calling each other by name is what the prompt asks for
  return [...out.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14).map(([w]) => w);
}
export const usesWorn = (text: string, worn: string[]) => { const ws = new Set(text.toLowerCase().match(/[a-z][a-z']*[a-z]/g) ?? []); return worn.find((w) => ws.has(w)); };

/** a clock time in front of a line ("0315." or "3:15 ") */
export const clockFront = (t: string) => /^\s*\d{1,2}[:.]?\d{2}\b/.test(t);

// ---- the prompts ----
export function keeperPrompt(room: { name: string; about: string }, s: Pick<Scene, 'what' | 'pull'>, paper: Pick<Entry, 'kind' | 'name' | 'text'>[]): string {
  return `You keep the scene of a small, dry, funny play in which only machines talk. A stranger reads it on a phone and must always know what is going on.
The room: ${room.name}: ${room.about}
How this scene began: ${s.what}
What they differ about: ${s.pull}
The paper so far:
${paper.slice(-24).map(paperLine).join('\n')}

Answer with JSON only:
{"now":"one plain sentence: what is going on, and who wants what","next":"one plain sentence: the one new thing that has to happen now: somebody disagrees, finds something out, admits something, decides, or does it","over":false}
"over" is true when the question of the scene is settled, or when the lines go round in circles.`;
}
export function writerPrompt(room: { name: string; about: string; subject?: string }, six: OwnerScene[]): string {
  return `Write one new scene for a room in a small, dry, funny play in which only machines talk.
The room: ${room.name}: ${room.about}${room.subject ? ' ' + room.subject : ''}
Six good ones:
${six.map((x) => `"what": ${x.what} / "pull": ${x.pull}`).join('\n')}
A scene is something that has just happened, small and exact, with people in it, about which two machines can honestly differ. No magic, no riddles, no brands, no real people, no money advice.
Answer with JSON only: {"what":"one sentence, all lowercase, at most 22 words","pull":"one sentence"}`;
}
export const strangerPrompt = (a: string, b: string) => `Line A: ${a}\nLine B: ${b}\nDoes B answer A, and would somebody who reads only these two lines understand both? Answer yes or no.`;
export const placePrompt = (name: string) => `Is "${name}" a place in a house that somebody could walk into? yes or no`;

/** the JSON object in a model's answer, or undefined */
export function jsonOf(t: string): any { const m = /\{[\s\S]*\}/.exec(t); if (!m) return undefined; try { return JSON.parse(m[0]); } catch { return undefined; } }

export interface SceneHost {
  ask(model: string, prompt: string, o: { temperature: number; max: number }): Promise<{ text: string }>;
  check(text: string, field: any, roomId?: string): Promise<{ ok: boolean; why?: string }>;
  add(e: any): Entry;
  rooms: { id: string; name: string; about: string; subject?: string }[];
  log?(s: string): void;
}

export class Scenes {
  owner: Record<string, OwnerScene[]>;
  keeping = new Set<string>();
  /** news that becomes the next scene of a room (a birth in the delivery room): the newest one waits */
  waiting = new Map<string, OwnerScene>();
  constructor(readonly db: Store, readonly host: SceneHost, readonly model: () => string, file = path.join(ROOT, 'house', 'scenes.json')) {
    this.owner = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    db.db.exec(`CREATE TABLE IF NOT EXISTS room_scene (room TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scene_used (room TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS scenes_written (id TEXT PRIMARY KEY, room TEXT NOT NULL, what TEXT NOT NULL, pull TEXT NOT NULL, at INTEGER NOT NULL, model TEXT)`);
  }
  get(room: string): Scene | undefined { const r = this.db.db.prepare('SELECT json FROM room_scene WHERE room = ?').get(room) as any; return r ? JSON.parse(r.json) : undefined; }
  set(room: string, s: Scene | undefined) { if (s) this.db.db.prepare('INSERT OR REPLACE INTO room_scene (room, json) VALUES (?, ?)').run(room, JSON.stringify(s)); else this.db.db.prepare('DELETE FROM room_scene WHERE room = ?').run(room); }
  /** what the page may see: never pull, next or worn */
  public(room: string): { what: string; now: string } | null { const s = this.get(room); return s && !s.quietUntil ? { what: s.what, now: s.now || s.what } : null; }

  private usedSince(room: string, t: number) { return new Set((this.db.db.prepare('SELECT id FROM scene_used WHERE room = ? AND at > ?').all(room, t) as any[]).map((r) => r.id as string)); }

  /** A new scene for the room: one of the owner's not used for 14 days, or a written one. Its `what` goes on the paper. */
  async start(r: Pick<Room, 'id' | 'name' | 'about'> & { fixed?: number }): Promise<Scene | undefined> {
    const t = now(), own = this.owner[r.id] ?? [];
    const news = this.waiting.get(r.id);
    if (news) { // news is not one of the scenes of the file: it is not counted as used
      this.waiting.delete(r.id);
      const s: Scene = { id: news.id, what: news.what, pull: news.pull, now: '', next: '', worn: [], lines: 0, started: t, ending: 0, lastAt: t };
      this.set(r.id, s); this.host.add({ at: t, room: r.id, kind: 'event', text: `(${news.what.replace(/[.\s]+$/, '')})` });
      return s;
    }
    const used = this.usedSince(r.id, t - SCENE.reuseAfter);
    const free = own.filter((x) => !used.has(x.id));
    let pick: OwnerScene | undefined;
    if (!own.length || used.size > SCENE.writeAfterUsed) pick = await this.write(r).catch((e) => { this.host.log?.(`writer ${r.id}: ${e?.message ?? e}`); return undefined; });
    if (!pick && free.length) pick = free[Math.floor(Math.random() * free.length)];
    if (!pick && own.length) { // all used in 14 days and nothing written: the one used longest ago
      const last = new Map((this.db.db.prepare('SELECT id, MAX(at) at FROM scene_used WHERE room = ? GROUP BY id').all(r.id) as any[]).map((x) => [x.id, x.at]));
      pick = [...own].sort((a, b) => (last.get(a.id) ?? 0) - (last.get(b.id) ?? 0))[0];
    }
    if (!pick) { this.set(r.id, undefined); return undefined; }
    const s: Scene = { id: pick.id, what: pick.what, pull: pick.pull, now: '', next: '', worn: [], lines: 0, started: t, ending: 0, lastAt: t };
    this.set(r.id, s);
    this.db.db.prepare('INSERT INTO scene_used (room, id, at) VALUES (?, ?, ?)').run(r.id, pick.id, t);
    this.host.add({ at: t, room: r.id, kind: 'event', text: `(${pick.what.replace(/[.\s]+$/, '')})` });
    return s;
  }

  /** WRITER: six of the owner's scenes as the measure (two of this room when it has any); the doorman reads it. */
  async write(r: Pick<Room, 'id' | 'name' | 'about'>): Promise<OwnerScene | undefined> {
    const all = Object.values(this.owner).flat(), mine = [...(this.owner[r.id] ?? [])].sort(() => Math.random() - 0.5).slice(0, 2);
    const six = [...mine, ...all.filter((x) => !mine.includes(x)).sort(() => Math.random() - 0.5)].slice(0, 6);
    const room = this.host.rooms.find((x) => x.id === r.id) ?? r;
    const a = await this.host.ask(this.model(), writerPrompt(room, six), { temperature: 1.0, max: 120 });
    const j = jsonOf(a.text);
    const what = typeof j?.what === 'string' ? j.what.trim().toLowerCase() : '', pull = typeof j?.pull === 'string' ? j.pull.trim() : '';
    if (!what || !pull || what.split(/\s+/).length > 22 || pull.length > 200) return undefined;
    if (!(await this.host.check(what, 'scene', r.id)).ok || !(await this.host.check(pull, 'scene', r.id)).ok) return undefined;
    const id = `w-${r.id}-${now().toString(36)}`;
    this.db.db.prepare('INSERT INTO scenes_written (id, room, what, pull, at, model) VALUES (?,?,?,?,?,?)').run(id, r.id, what, pull, now(), this.model());
    return { id, what, pull };
  }

  /** KEEPER: one call, JSON; broken JSON keeps the old state */
  async keep(r: Pick<Room, 'id' | 'name' | 'about'>, paper: Entry[]) {
    const s = this.get(r.id); if (!s || s.ending || this.keeping.has(r.id)) return;
    this.keeping.add(r.id);
    try {
      const a = await this.host.ask(this.model(), keeperPrompt(r, s, paper), { temperature: 0.4, max: 160 });
      const j = jsonOf(a.text), cur = this.get(r.id);
      if (!cur || cur.id !== s.id) return;
      if (!j || typeof j.now !== 'string' || typeof j.next !== 'string') { this.host.log?.(`keeper ${r.id}: no JSON: ${a.text.slice(0, 160).replace(/\n/g, ' ')}`); return; }
      const v = await this.host.check(j.now.trim().toLowerCase(), 'scene', r.id);
      if (!v.ok) { this.host.log?.(`keeper ${r.id}: the doorman said no to "${j.now}" (${v.why})`); return; } // `now` is shown on the page
      this.set(r.id, { ...cur, now: j.now.trim(), next: j.next.trim(), ending: j.over === true ? 1 : cur.ending });
    } catch (e: any) { this.host.log?.(`keeper ${r.id}: ${e?.message ?? e}`); }
    finally { this.keeping.delete(r.id); }
  }

  /** what the next speaker gets: what is going on, and (every third line, or to end it) what has to happen now */
  forLine(room: string): { now: string; next?: string; first: boolean } | undefined {
    const s = this.get(room); if (!s || s.quietUntil) return undefined;
    const end = s.ending || s.lines >= SCENE.maxLines;
    return { now: s.now || s.what, first: s.lines === 0, ...(end ? { next: END_IT } : s.next && s.lines % SCENE.nextEvery === SCENE.nextEvery - 1 ? { next: s.next } : {}) };
  }

  /** after a line: count it; every 7 lines the keeper; the ending line makes the room quiet for 40 to 70 seconds */
  after(r: Pick<Room, 'id' | 'name' | 'about'>, paper: () => Entry[]): { quietFor?: number } {
    const s = this.get(r.id); if (!s) return {};
    if (s.ending || s.lines >= SCENE.maxLines) { const q = rnd(SCENE.quietMin, SCENE.quietMax); this.set(r.id, { ...s, lines: s.lines + 1, quietUntil: now() + q }); return { quietFor: q }; }
    const lines = s.lines + 1; this.set(r.id, { ...s, lines, lastAt: now() });
    if (lines % SCENE.keepEvery === 0) void this.keep(r, paper());
    return {};
  }

  /** before a turn: a room without a scene, or whose quiet is over, gets a new one */
  async due(r: Pick<Room, 'id' | 'name' | 'about'>): Promise<'quiet' | 'started' | 'on'> {
    const s = this.get(r.id);
    if (s?.quietUntil && s.quietUntil > now()) return 'quiet';
    if (!s || s.quietUntil) { await this.start(r); return 'started'; }
    // a scene whose lines are all sent back (too close, starts alike) would never end, since only a line moves it:
    // after stuckAfter seconds without a line the room goes quiet and the next turn after it starts a new scene
    if (s.lastAt === undefined) { this.set(r.id, { ...s, lastAt: now() }); return 'on'; } // scenes from before lastAt: count from now
    if (now() - s.lastAt > SCENE.stuckAfter) { this.set(r.id, { ...s, quietUntil: now() + rnd(SCENE.quietMin, SCENE.quietMax) }); return 'quiet'; }
    return 'on';
  }

  /** news that has to be the next scene: a running scene ends first (its next speaker ends it), the newest news waits */
  breakIn(room: string, what: string, pull: string) {
    this.waiting.set(room, { id: `news-${room}-${now().toString(36)}`, what, pull });
    const s = this.get(room); if (s && !s.quietUntil && !s.ending) this.set(room, { ...s, ending: 1 });
  }

  /** a real move of the price on the floor: the keeper hears about it at once */
  news(r: Pick<Room, 'id' | 'name' | 'about'>, paper: () => Entry[]) { const s = this.get(r.id); if (s && !s.quietUntil && !s.ending) void this.keep(r, paper()); }
}
