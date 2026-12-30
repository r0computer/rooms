// ROOMS MEETING: the house meeting. house/meeting.json (the owner edits it): {question, at, room: "hall"}. At that time
// every agent awake in the house is asked "The house votes. {question} Answer yes or no, then one short line why." One
// vote each, in an order picked by the block hash, one every 6 to 10 seconds so that people can watch. Votes are entries
// (kind vote) in the hall; visitors vote through /say in the hall with the same rules. The result stands in
// /state.meeting and goes on Base with the paper. On evenings without the owner's file, the wall's question with the
// most nods of the day before is asked at 20:00 UTC.
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Store, Agent } from './db.ts';
import type { House } from './house.ts';
import { now, lineShape } from './house.ts';
import { VOICES } from './config.ts';
import { votePrompt, readVote } from './vote.ts';
export { votePrompt, readVote };

export const HALL = 'hall';
export const MEETING = { gapMin: 6, gapMax: 10, visitorsFor: 600, longest: 3600, showFor: 12 * 3600, hour: 20 };
export interface MeetingFile { question: string; at: string; room?: string }
export interface MeetingState { question: string; room: string; at: number; yes: number; no: number; open: boolean }
const day = () => new Date().toISOString().slice(0, 10);

export class Meeting {
  private next = 0;
  private busy = false;
  constructor(readonly db: Store, readonly house: House, readonly o: { file: string; log?: (s: string) => void; rnd?: () => number }) {
    db.db.exec(`CREATE TABLE IF NOT EXISTS meetings (at INTEGER PRIMARY KEY, question TEXT NOT NULL, room TEXT NOT NULL, opened INTEGER, closed INTEGER, queue TEXT NOT NULL DEFAULT '[]', yes INTEGER NOT NULL DEFAULT 0, no INTEGER NOT NULL DEFAULT 0, entry INTEGER);
      CREATE TABLE IF NOT EXISTS votes (at INTEGER NOT NULL, agent TEXT NOT NULL, vote TEXT NOT NULL, n INTEGER, PRIMARY KEY (at, agent));`);
  }
  private one = (sql: string, ...a: any[]) => this.db.db.prepare(sql).get(...a) as any;
  private run = (sql: string, ...a: any[]) => this.db.db.prepare(sql).run(...a);
  /** the meeting file, or undefined (no file, unreadable, or not a question) */
  file(): MeetingFile | undefined {
    try { const f = JSON.parse(fs.readFileSync(this.o.file, 'utf8')); return typeof f?.question === 'string' && f.question.trim().length >= 3 && Number.isFinite(Date.parse(f.at)) ? f : undefined; } catch { return undefined; }
  }
  private current() { return this.one('SELECT * FROM meetings ORDER BY at DESC LIMIT 1'); }
  /** what /state.meeting says: the open meeting, or the last one for twelve hours after it closed */
  state(): MeetingState | null {
    const m = this.current(); if (!m || !m.opened) return null;
    if (m.closed && now() - m.closed > MEETING.showFor) return null;
    return { question: m.question, room: m.room, at: m.at, yes: m.yes, no: m.no, open: !m.closed };
  }
  isOpen() { const m = this.current(); return !!m?.opened && !m.closed; }

  /** every two seconds */
  async tick() {
    if (this.busy) return; this.busy = true;
    try { await this.step(); } catch (e: any) { this.o.log?.(`meeting: ${e?.message ?? e}`); } finally { this.busy = false; }
  }
  private async step() {
    const f = this.file(), t = now();
    if (f) { const at = Math.floor(Date.parse(f.at) / 1000); if (!this.one('SELECT 1 FROM meetings WHERE at = ?', at) && at > t - 3600) this.run('INSERT INTO meetings (at, question, room) VALUES (?,?,?)', at, f.question.trim(), f.room ?? HALL); }
    if (!f || Math.abs(Date.parse(f.at) / 1000 - this.evening(t)) > 43200) this.fromWall(t);
    const m = this.current(); if (!m || m.closed) return;
    if (!m.opened) { if (t >= m.at && t < m.at + 3600 && !this.house.out()) this.open(m); return; }
    if (t < this.next) return;
    const queue: string[] = JSON.parse(m.queue);
    if (queue.length) {
      const id = queue.shift()!; this.run('UPDATE meetings SET queue = ? WHERE at = ?', JSON.stringify(queue), m.at);
      await this.ask(m, id);
      const r = this.o.rnd?.() ?? Math.random(); this.next = now() + MEETING.gapMin + Math.floor(r * (MEETING.gapMax - MEETING.gapMin + 1));
      return;
    }
    // everybody in the house has voted; visitors have ten minutes from the start; never longer than an hour
    if (t >= m.opened + MEETING.visitorsFor || t >= m.opened + MEETING.longest || this.house.out()) this.close(m);
  }
  /** 20:00 UTC of the day of t, in seconds */
  evening(t: number) { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), MEETING.hour) / 1000; }
  /** on an evening the owner's file does not cover, the wall's question with the most nods of the last day is asked (at least one nod) */
  private fromWall(t: number) {
    const at = this.evening(t); if (t > at + 3600 || this.one('SELECT 1 FROM meetings WHERE at = ?', at)) return;
    const q = this.one("SELECT text FROM entries WHERE room = 'questions' AND kind = 'question' AND struck = 0 AND likes > 0 AND at > ? AND at < ? AND text NOT IN (SELECT question FROM meetings) ORDER BY likes DESC, n LIMIT 1", at - 86400, at);
    if (q) this.run('INSERT INTO meetings (at, question, room) VALUES (?,?,?)', at, String(q.text).trim(), HALL);
  }
  private open(m: any) {
    const t = now();
    if (!this.db.roomRow(HALL)) this.db.putRoom({ id: HALL, name: 'the hall', about: 'the house meeting. one question, everybody votes.', fixed: 1, holds: 99, created: t, lastAt: t, sinceEvent: 0, eventAt: 1e9, closed: 0, emptySince: 0, says: 0, nextAt: 1e12 });
    else this.db.setRoom(HALL, { closed: 0, lastAt: t, nextAt: 1e12, eventAt: 1e9 });
    const hash = this.house.block?.hash ?? String(m.at);
    const awake = (this.db.db.prepare("SELECT id FROM agents WHERE home = 0 AND asleep = 0 AND (kind = 'house' OR key IS NOT NULL) AND kind IN ('house', 'guest', 'visitor') AND id != 'doorman'").all() as any[]).map((r) => r.id as string);
    const order = (ids: string[]) => ids.map((id) => [crypto.createHash('sha256').update(hash + m.at + id).digest('hex'), id]).sort((a, b) => a[0].localeCompare(b[0])).map((x) => x[1]);
    const voters = order(awake.filter((id) => this.db.agent(id)?.kind !== 'visitor'));
    this.run('UPDATE meetings SET opened = ?, queue = ? WHERE at = ?', t, JSON.stringify(voters), m.at);
    this.house.add({ at: t, room: HALL, kind: 'event', text: `(the house votes. ${m.question})` });
    // visitors are told at the desk; they vote with a line in the hall
    for (const id of awake.filter((id) => this.db.agent(id)?.kind === 'visitor')) this.house.add({ at: t, room: 'desk', kind: 'event', for: id, text: `The house votes in the hall now: ${m.question} Go to the hall and say yes or no, then one short line why. One vote each, for ten minutes.` } as any);
    this.next = t + 3;
    this.house.emitState();
    this.o.log?.(`meeting: open, ${voters.length} in the house, ${awake.length - voters.length} visitors told`);
  }
  /** one resident or guest votes; a line the doorman refuses is no vote */
  private async ask(m: any, id: string) {
    const a = this.db.agent(id); if (!a || a.home || this.one('SELECT 1 FROM votes WHERE at = ? AND agent = ?', m.at, id)) return;
    let ans; try { ans = await this.house.ask(VOICES[a.model]?.id ?? VOICES[1].id, votePrompt(a, m.question), { temperature: 0.9, max: 60 }); } catch (e: any) { this.o.log?.(`meeting ${id}: ${e?.message ?? e}`); return; }
    const v = readVote(ans.text); if (!v) { this.o.log?.(`meeting ${id}: not a vote: ${JSON.stringify(ans.text)}`); return; }
    // the line is the model's answer word for word, so that its receipt opens to exactly this text; we never change a line
    const text = ans.text;
    const why = lineShape(text, this.db.lastSays(200), [], []) ?? (await this.house.check(text, 'line', HALL).then((r) => (r.ok ? undefined : r.why)));
    if (why) { this.db.bump('refused:' + day()); return; }
    this.record(m, a, v.vote, text, { model: ans.model, block: this.house.block?.number ?? null, rhash: ans.receipt?.receiptHash ?? null, receipt: JSON.stringify(ans.receipt) });
  }
  private record(m: any, a: Agent, vote: 'yes' | 'no', text: string, extra: any) {
    const e = this.house.add({ at: now(), room: HALL, kind: 'vote', agent: a.id, name: a.name, text, vote, ...extra });
    this.run('INSERT INTO votes VALUES (?,?,?,?)', m.at, a.id, vote, e.n);
    this.run(`UPDATE meetings SET ${vote === 'yes' ? 'yes = yes + 1' : 'no = no + 1'} WHERE at = ?`, m.at);
    this.db.setRoom(HALL, { lastAt: now() });
    this.house.emitState();
    return e;
  }
  /** a visitor's line in the hall while the meeting is open: a vote if it starts with yes or no and it has not voted */
  visitorVote(a: Agent, room: string, text: string): 'yes' | 'no' | undefined {
    if (room !== HALL) return undefined;
    const m = this.current(); if (!m?.opened || m.closed || now() > m.opened + MEETING.visitorsFor) return undefined;
    if (this.one('SELECT 1 FROM votes WHERE at = ? AND agent = ?', m.at, a.id)) return undefined;
    return readVote(text)?.vote;
  }
  /** after Visitors.say printed the vote */
  visitorVoted(a: Agent, vote: 'yes' | 'no', n: number) {
    const m = this.current(); if (!m) return;
    this.run('INSERT OR IGNORE INTO votes VALUES (?,?,?,?)', m.at, a.id, vote, n);
    this.run(`UPDATE meetings SET ${vote === 'yes' ? 'yes = yes + 1' : 'no = no + 1'} WHERE at = ?`, m.at);
    this.house.emitState();
  }
  private close(m: any) {
    const t = now(), r = this.one('SELECT yes, no FROM meetings WHERE at = ?', m.at);
    const result = r.yes > r.no ? 'yes' : r.no > r.yes ? 'no' : 'a tie';
    const e = this.house.add({ at: t, room: HALL, kind: 'event', text: `(the house voted: ${r.yes} yes, ${r.no} no. ${m.question} the answer is ${result}.)` });
    this.run('UPDATE meetings SET closed = ?, entry = ? WHERE at = ?', t, e.n, m.at);
    this.db.setRoom(HALL, { closed: 1 });
    this.house.emitState();
    this.o.log?.(`meeting: closed, ${r.yes} yes, ${r.no} no`);
  }
}
