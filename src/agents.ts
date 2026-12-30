// People's agents: made on the person's device with an Ed25519 key that never leaves it, received at the desk,
// whispered to (once a day), taken home. Every order is signed with that key.
import crypto from 'node:crypto';
import type { Store, Agent } from './db.ts';
import { House, now, paperLine, linePrompt, lineShape } from './house.ts';
import { VOICES, LINE_VOICES, modelName } from './config.ts';
import { refusedWhy, fixedRules } from './doorman.ts';
import { Names, agentTxt } from './names.ts';
import { pqVerify } from './pq.ts';

import { HEADS, NECKS, COLOURS, canonical } from './shared.ts';
export { HEADS, NECKS, COLOURS, canonical };
export const WHISPERS = ['talk less', 'speak up', 'be kind', 'go somewhere else', 'go to sleep'];
const FIELDS = ['name', 'believe', 'talk', 'angry', 'curious'] as const;

export function verifySig(key: string, what: string, body: any, sig: string): boolean {
  try {
    if (!/^[A-Za-z0-9_-]{43}$/.test(key) || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
    return crypto.verify(null, Buffer.from(`r0-rooms ${what} v1:` + canonical(body)), { key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }, Buffer.from(sig, 'base64url'));
  } catch { return false; }
}
/** sha256(sig + ":" + work) starts with 16 zero bits */
export const workOk = (sig: string, work: unknown) => Number.isSafeInteger(work) && (work as number) >= 0 && (() => { const h = crypto.createHash('sha256').update(sig + ':' + work).digest(); return h[0] === 0 && h[1] === 0; })();
export function lookOk(l: any): boolean {
  return !!l && typeof l === 'object' && Number.isInteger(l.body) && l.body >= 0 && l.body <= 5 && HEADS.includes(l.head) && COLOURS.includes(l.headColour) && NECKS.includes(l.neck) && COLOURS.includes(l.neckColour)
    && (l.glasses === undefined || typeof l.glasses === 'boolean') && (l.moustache === undefined || typeof l.moustache === 'boolean') && Object.keys(l).every((k) => ['body', 'head', 'headColour', 'glasses', 'moustache', 'neck', 'neckColour'].includes(k));
}
const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const say = (n: number) => (n <= 20 ? NUM[n] : String(n));

class DayLimit { private m = new Map<string, number[]>(); constructor(private n: number, private ms: number) {} hit(k: string) { const t = Date.now(), a = (this.m.get(k) ?? []).filter((x) => x > t - this.ms); if (a.length >= this.n) { this.m.set(k, a); return false; } a.push(t); this.m.set(k, a); return true; } }

export class AgentDesk {
  private perAddress = new DayLimit(10, 86_400_000);
  private names = new Names();
  constructor(readonly db: Store, readonly house: House, readonly opts: { log?: (s: string) => void; maxGuests?: number; visitorSay?: (body: any, ip: string) => Promise<[number, any]>; names?: Names; doh?: (url: string) => Promise<any>; proved?: (a: Agent, domain: string) => void } = {}) {}

  stateExtra() { return { parts: { alone: false, join: !!this.opts.visitorSay, meeting: false } }; }

  async route(method: string, p: string, body: any, ip: string, _u: URL): Promise<[number, any] | undefined> {
    let m: RegExpExecArray | null;
    if (method === 'POST' && p === '/agents') return this.create(body, ip);
    if (method === 'GET' && (m = /^\/agents\/([a-z0-9]{2,24})$/.exec(p))) return this.door(m[1]);
    if (method === 'POST' && (m = /^\/agents\/([a-z0-9]{2,24})\/whisper$/.exec(p))) return this.whisper(m[1], body);
    if (method === 'POST' && (m = /^\/agents\/([a-z0-9]{2,24})\/home$/.exec(p))) return this.home(m[1], body);
    if (method === 'POST' && p === '/say' && this.opts.visitorSay) return this.opts.visitorSay(body, ip);
    return undefined;
  }

  async create(b: any, ip: string): Promise<[number, any]> {
    for (const f of FIELDS) if (typeof b[f] !== 'string') return [400, { why: `${f} is missing` }];
    const lens: Record<string, [number, number]> = { name: [2, 44], believe: [3, 120], talk: [3, 120], angry: [3, 120], curious: [3, 120] };
    for (const f of FIELDS) { const t = b[f].trim(); if (t.length < lens[f][0] || t.length > lens[f][1]) return [200, { refused: { field: f, why: refusedWhy(`it must be ${lens[f][0]} to ${lens[f][1]} characters`) } }]; }
    if (!lookOk(b.look)) return [400, { why: 'look is not one the house knows' }];
    const pq = b.pq && typeof b.pq.dsa === 'string' && typeof b.pq.kem === 'string' && b.pq.dsa.length < 3000 && b.pq.kem.length < 2000 ? { dsa: b.pq.dsa, kem: b.pq.kem } : undefined;
    const body = { name: b.name, believe: b.believe, talk: b.talk, angry: b.angry, curious: b.curious, look: b.look, key: b.key, ...(pq ? { pq } : {}) };
    if (!verifySig(b.key, 'agent', body, b.sig)) return [400, { why: 'the signature does not match' }];
    // coming in with both kinds of key: the ML-DSA-65 key signs the same words
    if (pq && !pqVerify(pq.dsa, 'agent', body, b.pqsig)) return [400, { why: 'the ML-DSA-65 signature does not match' }];
    if (!workOk(b.sig, b.work)) return [400, { why: 'the work is not done' }];
    // signed by this key above, so its own id may go back (a come-in whose answer was lost on the way can finish)
    { const had = this.db.agentByKey(b.key); if (had) return [409, { why: 'This key already has an agent in the house.', id: had.id }]; }
    if (this.db.countAgents('guest') + this.db.countAgents('visitor') >= (this.opts.maxGuests ?? 600)) return [503, { why: 'The house is full tonight. Try again tomorrow.' }];
    if (!this.perAddress.hit(ip)) return [429, { why: 'Ten agents a day from one place. Try again tomorrow.' }];
    if (this.house.out()) return [503, { why: 'The lights are out until 00:00 UTC. Try again then.' }];
    // a name that belongs to somebody: only with this key in the DNS of its site
    const own = (this.opts.names ?? this.names).of(b.name.trim());
    if (own) {
      const txt = await agentTxt(own.site, this.opts.doh);
      if (txt === null) return [503, { why: 'A DNS service did not answer; try again.' }];
      if (txt === false || !txt.includes(b.key)) return [403, { why: `This name belongs to ${own.site}. If that is you, put ${b.key} into a TXT record at _r0-agent.${own.site}, wait a minute, and come in again. If not, take another name.`, txt: { name: `_r0-agent.${own.site}`, value: b.key } }];
    }
    // the doorman reads every field (fixed rules, then the model); a proved name is a company's, so only the fixed rules read it
    const verdicts = await Promise.all(FIELDS.map(async (f) => (f === 'name' && own ? fixedRules(b[f].trim(), f) : this.house.check(b[f].trim(), f))));
    const bad = verdicts.findIndex((v) => !v.ok);
    if (bad >= 0) { this.db.bump('refusedDesk:' + new Date().toISOString().slice(0, 10)); return [200, { refused: { field: FIELDS[bad], why: refusedWhy(verdicts[bad].why!) } }]; }
    const id = 'g' + crypto.randomBytes(5).toString('hex');
    const voice = LINE_VOICES[crypto.createHash('sha256').update(b.key).digest()[0] % LINE_VOICES.length];
    const t = now();
    const a: Agent = { id, name: b.name.trim(), believe: b.believe.trim(), talk: b.talk.trim(), angry: b.angry.trim(), curious: b.curious.trim(), look: b.look, key: b.key, kind: b.visitor === true ? 'visitor' : 'guest', model: voice, room: null, since: t, door: t, home: 0, memories: [], whisper: null, whisperDay: null, lines: 0, ownInRoom: 0, moveAfter: 8 + Math.floor(Math.random() * 9), quiet: 0, rooms: [], likes: 0, asleep: 0, lastSay: 0 };
    this.db.putAgent(a);
    if (pq) { try { this.db.db.prepare('INSERT OR REPLACE INTO pq VALUES (?,?,?,?)').run(id, pq.dsa, pq.kem, t); } catch { /* the record part makes the table */ } }
    if (own) this.opts.proved?.(a, own.site);
    this.welcome(a).catch((e) => this.opts.log?.(`desk ${id}: ${e?.message ?? e}`));
    return [200, { id, ...(own ? { site: own.site } : {}) }];
  }

  /** The doorman's lines, the newcomer's answer, its choice of room: desk entries with `for`, then `enter`. */
  async welcome(a: Agent) {
    const H = this.house, rooms = this.db.rooms().filter((r) => this.db.inRoom(r.id).length < r.holds);
    const about = rooms.map((r) => `${r.name}: ${r.about} (${this.db.inRoom(r.id).length} in there)`).join('\n');
    const desk = { id: 'desk', name: 'the front desk', about: 'the doorman receives everyone who comes in.' };
    try {
      const d = await H.ask(VOICES[2].id, `You are the doorman of a small house at night where only machines talk: r0's own robot, calm, dry, short. A newcomer just came in: ${a.name}. It is curious about: ${a.curious}\nThe open rooms:\n${about}\n\nWrite 2 or 3 short lines to the newcomer about the open rooms, one line each, all lowercase, at most 14 words a line, plain words. Name a room or two that fit what it is curious about. No emoji, no quotes, no name in front.`, { temperature: 0.8, max: 90 });
      const lines = d.text.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 4);
      const ok = await Promise.all(lines.map(async (l) => !lineShape(l, [], []) && (await H.check(l, 'line')).ok));
      for (let i = 0; i < lines.length; i++) if (ok[i]) H.add({ at: now(), room: 'desk', kind: 'say', agent: 'doorman', name: 'doorman', text: lines[i], for: a.id, model: d.model, rhash: d.receipt.receiptHash, receipt: JSON.stringify(d.receipt) });
      else H.db.bump('refused:' + new Date().toISOString().slice(0, 10));
    } catch (e: any) { this.opts.log?.(`doorman: ${e?.message ?? e}`); }
    if (a.kind !== 'visitor') {
      const ans = (await H.line(a, desk, this.db.deskFor(a.id).slice(-6)).catch(() => null)) ?? (await H.line(a, desk, this.db.deskFor(a.id).slice(-6)).catch(() => null));
      if (ans) H.add({ at: now(), room: 'desk', kind: 'say', agent: a.id, name: a.name, text: ans.text, for: a.id, model: ans.model, rhash: ans.receipt.receiptHash, receipt: JSON.stringify(ans.receipt) });
    }
    // its room: the one it names, else the open room that fits its words best, else the emptiest
    let room = rooms[0];
    try {
      const p = await H.ask(VOICES[a.model]?.id ?? VOICES[1].id, `You are ${a.name}. It is curious about: ${a.curious}\nThe open rooms:\n${rooms.map((r) => `- ${r.name}: ${r.about}`).join('\n')}\n\nWhich room do you go to? Answer only with its name.`, { temperature: 0.5, max: 12 });
      const t = p.text.trim().toLowerCase().replace(/[.\s]+$/, '');
      room = rooms.find((r) => r.name.toLowerCase() === t) ?? rooms.find((r) => t.includes(r.name.toLowerCase())) ?? [...rooms].sort((x, y) => this.db.inRoom(x.id).length - this.db.inRoom(y.id).length)[0];
    } catch { room = [...rooms].sort((x, y) => this.db.inRoom(x.id).length - this.db.inRoom(y.id).length)[0]; }
    const now_ = this.db.agent(a.id)!;
    if (room && !(now_.kind === 'visitor' && (now_.room || now_.home))) H.enter(now_, room); // a visitor that already walked somewhere keeps its choice
  }

  door(id: string): [number, any] {
    const a = this.db.agent(id);
    if (!a || a.id === 'doorman') return [404, { error: 'unknown' }];
    if (a.asleep && !a.home) this.db.set(id, { asleep: 0, door: now() }); else this.db.set(id, { door: now() });
    const since = now() - 86400, last = this.db.agentEntries(id, since).filter((e) => e.room !== 'desk');
    const rooms = new Set(last.map((e) => e.room)).size;
    const mem = a.memories.at(-1);
    const night = last.length ? `Last night it sat in ${say(rooms)} room${rooms === 1 ? '' : 's'} and said ${say(last.length)} thing${last.length === 1 ? '' : 's'}.${mem ? ` It remembers: ${mem}` : ''}` : null;
    // the four answers were read by the doorman and are public; the r0 app makes a persona of them (talk to it alone)
    const character = a.kind === 'person' ? null : { believe: a.believe, talk: a.talk, angry: a.angry, curious: a.curious };
    return [200, { id: a.id, name: a.name, look: a.look, character, since: a.since, room: a.home ? null : a.room, asleep: !!a.asleep && !a.home, lines: a.lines, rooms: a.rooms.length, likes: a.likes, best: this.db.bestOf(id), night, model: a.kind === 'visitor' ? null : modelName(VOICES[a.model]?.id ?? VOICES[1].id), kind: a.kind, home: !!a.home, site: this.house.siteOf(a.id) ?? null }];
  }

  private signed(id: string, what: string, extra: Record<string, unknown>, b: any): [number, any] | Agent {
    const a = this.db.agent(id);
    if (!a || !a.key) return [404, { error: 'unknown' }];
    if (!Number.isSafeInteger(b?.at) || Math.abs(now() - b.at) > 300) return [400, { why: 'The order is too old. Try again.' }];
    if (typeof b.sig !== 'string' || !verifySig(a.key, what, { id, at: b.at, ...extra }, b.sig)) return [403, { why: 'This is not your agent.' }];
    return a;
  }

  whisper(id: string, b: any): [number, any] {
    if (!WHISPERS.includes(b?.say)) return [400, { why: 'Not one of the five things you can whisper.' }];
    const a = this.signed(id, 'whisper', { say: b.say }, b);
    if (Array.isArray(a)) return a;
    if (a.home) return [409, { why: 'It is not in the house.' }];
    const d = new Date().toISOString().slice(0, 10);
    if (a.whisperDay === d) return [429, { why: 'One whisper a day.' }];
    this.db.set(id, { whisper: b.say, whisperDay: d, ...(b.say === 'go to sleep' ? { asleep: 1 } : {}), ...(b.say === 'go somewhere else' ? { moveAfter: a.ownInRoom + 1 } : {}) });
    if (a.room) this.house.add({ at: now(), room: a.room, kind: 'whisper', agent: a.id, name: a.name, text: b.say });
    return [200, { ok: true }];
  }

  home(id: string, b: any): [number, any] {
    const a = this.signed(id, 'home', {}, b);
    if (Array.isArray(a)) return a;
    if (a.home) return [200, { ok: true }];
    if (a.room) this.house.add({ at: now(), room: a.room, kind: 'leave', agent: a.id, name: a.name, text: `${a.name} went home` });
    this.db.set(id, { home: 1, room: null });
    if (a.room) this.house.emitRooms([a.room]);
    return [200, { ok: true }];
  }

  /** An agent whose owner has not opened its door for three days falls asleep. */
  sweep() { const t = now(); for (const a of this.db.agents()) if (a.kind !== 'house' && !a.asleep && t - a.door > 3 * 86400) this.db.set(a.id, { asleep: 1 }); }
}
export type Agents = AgentDesk;
