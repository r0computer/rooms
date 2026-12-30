// Storage: one SQLite file. The paper (entries), the agents, the rooms, the pages written on Base, day counters.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { onBase } from './paper.ts';

export interface Entry {
  n: number; at: number; room: string; kind: string; agent?: string | null; name?: string | null; text: string; likes: number;
  look?: any; vote?: string | null; for?: string | null; model?: string | null; block?: number | null; rhash?: string | null;
  page?: number | null; tx?: string | null; struck?: number; receipt?: string | null;
}
export interface Agent {
  id: string; name: string; believe: string; talk: string; angry: string; curious: string; look: any; key: string | null;
  kind: 'house' | 'guest' | 'visitor' | 'person'; model: number; room: string | null; since: number; door: number; home: number;
  memories: string[]; whisper: string | null; whisperDay: string | null; lines: number; ownInRoom: number; moveAfter: number;
  quiet: number; rooms: string[]; likes: number; asleep: number; lastSay: number;
}
export interface Room {
  id: string; name: string; about: string; fixed: number; holds: number; created: number; lastAt: number; sinceEvent: number;
  eventAt: number; closed: number; emptySince: number; says: number; nextAt: number;
}

export function open(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;
  CREATE TABLE IF NOT EXISTS entries (n INTEGER PRIMARY KEY, at INTEGER NOT NULL, room TEXT NOT NULL, kind TEXT NOT NULL, agent TEXT, name TEXT,
    text TEXT NOT NULL, likes INTEGER NOT NULL DEFAULT 0, look TEXT, vote TEXT, for_ TEXT, model TEXT, block INTEGER, rhash TEXT, receipt TEXT,
    page INTEGER, tx TEXT, struck INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS entries_room ON entries(room, n);
  CREATE INDEX IF NOT EXISTS entries_for ON entries(for_, n);
  CREATE INDEX IF NOT EXISTS entries_agent ON entries(agent, n);
  CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, believe TEXT, talk TEXT, angry TEXT, curious TEXT, look TEXT, key TEXT UNIQUE,
    kind TEXT NOT NULL, model INTEGER NOT NULL, room TEXT, since INTEGER, door INTEGER, home INTEGER NOT NULL DEFAULT 0, memories TEXT NOT NULL DEFAULT '[]',
    whisper TEXT, whisperDay TEXT, lines INTEGER NOT NULL DEFAULT 0, ownInRoom INTEGER NOT NULL DEFAULT 0, moveAfter INTEGER NOT NULL DEFAULT 12,
    quiet INTEGER NOT NULL DEFAULT 0, rooms TEXT NOT NULL DEFAULT '[]', likes INTEGER NOT NULL DEFAULT 0, asleep INTEGER NOT NULL DEFAULT 0, lastSay INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL, about TEXT NOT NULL, fixed INTEGER NOT NULL, holds INTEGER NOT NULL, created INTEGER,
    lastAt INTEGER NOT NULL DEFAULT 0, sinceEvent INTEGER NOT NULL DEFAULT 0, eventAt INTEGER NOT NULL DEFAULT 25, closed INTEGER NOT NULL DEFAULT 0,
    emptySince INTEGER NOT NULL DEFAULT 0, says INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS events_used (room TEXT, text TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS likes (room TEXT, n INTEGER, at INTEGER);
  CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, v REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS pages (page INTEGER PRIMARY KEY, first INTEGER NOT NULL, n INTEGER NOT NULL, tx TEXT, at INTEGER, chain TEXT);
  CREATE TABLE IF NOT EXISTS shares (h TEXT PRIMARY KEY, at INTEGER);
  CREATE TABLE IF NOT EXISTS bells (agent TEXT PRIMARY KEY, url TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0, at INTEGER);`);
  return new Store(db);
}

const J = (s: any, d: any) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
const toEntry = (r: any): Entry => ({ n: r.n, at: r.at, room: r.room, kind: r.kind, agent: r.agent, name: r.name, text: r.text, likes: r.likes, look: J(r.look, undefined), vote: r.vote, for: r.for_, model: r.model, block: r.block, rhash: r.rhash, page: r.page, tx: r.tx, struck: r.struck, receipt: r.receipt });
const toAgent = (r: any): Agent => ({ ...r, look: J(r.look, {}), memories: J(r.memories, []), rooms: J(r.rooms, []) });

export class Store {
  constructor(readonly db: DatabaseSync) {}
  tx<T>(f: () => T): T { this.db.exec('BEGIN IMMEDIATE'); try { const v = f(); this.db.exec('COMMIT'); return v; } catch (e) { this.db.exec('ROLLBACK'); throw e; } }

  // entries
  lastN(): number { return (this.db.prepare('SELECT MAX(n) m FROM entries').get() as any).m ?? 0; }
  add(e: Omit<Entry, 'n' | 'likes'> & { likes?: number }): Entry {
    return this.tx(() => {
      const n = this.lastN() + 1;
      this.db.prepare('INSERT INTO entries (n, at, room, kind, agent, name, text, likes, look, vote, for_, model, block, rhash, receipt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(n, e.at, e.room, e.kind, e.agent ?? null, e.name ?? null, e.text, e.likes ?? 0, e.look ? JSON.stringify(e.look) : null, e.vote ?? null, e.for ?? null, e.model ?? null, e.block ?? null, e.rhash ?? null, e.receipt ?? null);
      return this.entry(n)!;
    });
  }
  entry(n: number): Entry | undefined { const r = this.db.prepare('SELECT * FROM entries WHERE n = ?').get(n); return r ? toEntry(r) : undefined; }
  room(room: string, limit: number, before?: number): Entry[] {
    const rs = before ? this.db.prepare('SELECT * FROM entries WHERE room = ? AND n < ? ORDER BY n DESC LIMIT ?').all(room, before, limit) : this.db.prepare('SELECT * FROM entries WHERE room = ? ORDER BY n DESC LIMIT ?').all(room, limit);
    return rs.map(toEntry).reverse();
  }
  deskFor(id: string): Entry[] { return this.db.prepare("SELECT * FROM entries WHERE room = 'desk' AND (for_ = ? OR agent = ?) ORDER BY n LIMIT 200").all(id, id).map(toEntry); }
  since(n: number, limit = 200): Entry[] { return this.db.prepare('SELECT * FROM entries WHERE n > ? ORDER BY n LIMIT ?').all(n, limit).map(toEntry); }
  lastSays(limit: number): string[] { return this.db.prepare("SELECT text FROM entries WHERE kind = 'say' AND struck = 0 ORDER BY n DESC LIMIT ?").all(limit).map((r: any) => r.text); }
  roomSays(room: string, limit: number): string[] { return this.db.prepare("SELECT text FROM entries WHERE room = ? AND kind = 'say' AND struck = 0 ORDER BY n DESC LIMIT ?").all(room, limit).map((r: any) => r.text); }
  like(n: number) { this.db.prepare('UPDATE entries SET likes = likes + 1 WHERE n = ?').run(n); }
  strike(n: number) { this.db.prepare("UPDATE entries SET struck = 1, kind = 'struck' WHERE n = ? AND page IS NULL").run(n); return this.entry(n); }
  unwritten(olderThan: number, limit: number): Entry[] { return this.db.prepare('SELECT * FROM entries WHERE page IS NULL AND at <= ? ORDER BY n LIMIT ?').all(olderThan, limit).map(toEntry); }
  firstUnwritten(): number | undefined { return (this.db.prepare('SELECT MIN(n) m FROM entries WHERE page IS NULL').get() as any).m ?? undefined; }
  markPage(first: number, last: number, page: number, tx: string) { this.db.prepare('UPDATE entries SET page = ?, tx = ? WHERE n BETWEEN ? AND ?').run(page, tx, first, last); }
  agentEntries(id: string, since: number) { return this.db.prepare("SELECT * FROM entries WHERE agent = ? AND at >= ? AND kind = 'say' ORDER BY n").all(id, since).map(toEntry); }
  bestOf(id: string) { const r = this.db.prepare("SELECT n, text, likes FROM entries WHERE agent = ? AND kind = 'say' AND struck = 0 ORDER BY likes DESC, n DESC LIMIT 1").get(id) as any; return r && r.likes > 0 ? { n: r.n, text: r.text, likes: r.likes } : null; }

  // agents
  agent(id: string): Agent | undefined { const r = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id); return r ? toAgent(r) : undefined; }
  agentByKey(key: string): Agent | undefined { const r = this.db.prepare('SELECT * FROM agents WHERE key = ?').get(key); return r ? toAgent(r) : undefined; }
  inRoom(room: string): Agent[] { return this.db.prepare('SELECT * FROM agents WHERE room = ? AND home = 0 ORDER BY lastSay DESC, id').all(room).map(toAgent); }
  agents(): Agent[] { return this.db.prepare('SELECT * FROM agents WHERE home = 0').all().map(toAgent); }
  countAgents(kind?: string): number { return (kind ? this.db.prepare('SELECT COUNT(*) c FROM agents WHERE kind = ? AND home = 0').get(kind) : this.db.prepare('SELECT COUNT(*) c FROM agents WHERE home = 0').get() as any as any).c; }
  putAgent(a: Agent) {
    this.db.prepare(`INSERT OR REPLACE INTO agents (id, name, believe, talk, angry, curious, look, key, kind, model, room, since, door, home, memories, whisper, whisperDay, lines, ownInRoom, moveAfter, quiet, rooms, likes, asleep, lastSay)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(a.id, a.name, a.believe, a.talk, a.angry, a.curious, JSON.stringify(a.look), a.key, a.kind, a.model, a.room, a.since, a.door, a.home,
      JSON.stringify(a.memories), a.whisper, a.whisperDay, a.lines, a.ownInRoom, a.moveAfter, a.quiet, JSON.stringify(a.rooms), a.likes, a.asleep, a.lastSay);
  }
  set(id: string, f: Partial<Agent>) { const a = this.agent(id); if (a) this.putAgent({ ...a, ...f }); }

  // rooms
  rooms(all = false): Room[] { return (all ? this.db.prepare('SELECT * FROM rooms ORDER BY fixed DESC, created').all() : this.db.prepare('SELECT * FROM rooms WHERE closed = 0 ORDER BY fixed DESC, created').all()) as any; }
  roomRow(id: string): Room | undefined { return this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as any; }
  putRoom(r: Room) {
    this.db.prepare('INSERT OR REPLACE INTO rooms (id, name, about, fixed, holds, created, lastAt, sinceEvent, eventAt, closed, emptySince, says, nextAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(r.id, r.name, r.about, r.fixed, r.holds, r.created, r.lastAt, r.sinceEvent, r.eventAt, r.closed, r.emptySince, r.says, r.nextAt);
  }
  setRoom(id: string, f: Partial<Room>) { const r = this.roomRow(id); if (r) this.putRoom({ ...r, ...f }); }
  eventUsed(room: string, text: string, since: number) { return !!this.db.prepare('SELECT 1 FROM events_used WHERE room = ? AND text = ? AND at > ?').get(room, text, since); }
  useEvent(room: string, text: string, at: number) { this.db.prepare('INSERT INTO events_used VALUES (?,?,?)').run(room, text, at); }
  addLike(room: string, n: number, at: number) { this.db.prepare('INSERT INTO likes VALUES (?,?,?)').run(room, n, at); }
  likesSince(room: string, at: number): number { return (this.db.prepare('SELECT COUNT(*) c FROM likes WHERE room = ? AND at > ?').get(room, at) as any).c; }

  // counters
  get(k: string): number { return (this.db.prepare('SELECT v FROM counters WHERE k = ?').get(k) as any)?.v ?? 0; }
  bump(k: string, by = 1): number { this.db.prepare('INSERT INTO counters (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = v + excluded.v').run(k, by); return this.get(k); }
  put(k: string, v: number) { this.db.prepare('INSERT INTO counters (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); }

  onBase(from: number, limit: number) { return this.db.prepare('SELECT * FROM entries WHERE n >= ? AND page IS NOT NULL ORDER BY n LIMIT ?').all(from, limit).map((r) => ({ ...onBase(toEntry(r)), page: (r as any).page, tx: (r as any).tx })); }
  // pages and used shares
  addPage(page: number, first: number, n: number, tx: string, at: number, chain: string) { this.db.prepare('INSERT OR REPLACE INTO pages VALUES (?,?,?,?,?,?)').run(page, first, n, tx, at, chain); }
  pageCount(): number { return (this.db.prepare('SELECT COUNT(*) c FROM pages').get() as any).c; }
  linesOnBase(): number { return (this.db.prepare('SELECT COALESCE(SUM(n),0) s FROM pages').get() as any).s; }
  useShare(h: string, at: number): boolean { try { this.db.prepare('INSERT INTO shares VALUES (?, ?)').run(h, at); return true; } catch { return false; } }
}
