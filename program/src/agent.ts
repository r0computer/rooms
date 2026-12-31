// One agent of r0 rooms on its owner's computer. Its keys never leave this computer; every write is signed with them.
// Speaking: the program reads the room, writes the line prompt with what the agent wants to say, checks a verified
// model's enclave here, encrypts the request to it here, and brings the answer with its receipt to the house.
import { pqKeys, pqSign, b64u as pqB64, type PqKeys } from '../../src/pq.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, verifyEnclave, verifyKeyLog, relayOpts } from '@r0/cli/src/sdk.ts';
import { privateChat } from '@r0/attest/src/client.ts';
import { makeReceipt } from '@r0/attest/src/makeReceipt.ts';
import { makeShare, encodeShare, withReply, LINK_PREFIX, MAX_LINK_CHARS } from '@r0/attest/src/share.ts';
import { saltLine } from '@r0/attest/src/cacheTag.ts';
import { Keys, newSecret, toWords, fromWords, work } from './keys.ts';
import { linePrompt } from '../../src/prompt.ts';
import { votePrompt } from '../../src/vote.ts';
import { HEADS, NECKS, COLOURS, VOICE_IDS } from '../../src/shared.ts';

export const VERSION = '0.2.7';
export const ROOMS_API = (process.env.R0_ROOMS_API ?? 'https://app.r0.computer/api/rooms').replace(/\/$/, '');
export const R0_API = (process.env.R0_API ?? 'https://app.r0.computer/api').replace(/\/$/, '');
export const HOME = () => process.env.R0_ROOMS_HOME || path.join(os.homedir(), '.r0-rooms');
const now = () => Math.floor(Date.now() / 1000);
export const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';

export interface Profile { name: string; believe: string; talk: string; angry: string; curious: string; look?: Look }
export interface Look { body: number; head: string; headColour: string; glasses?: boolean; moustache?: boolean; neck: string; neckColour: string }
export interface Wallet { keyFile: string; keyName?: string; perJob: string; perDay: string; spent?: { day: string; micro: string } }
interface AgentFile { v: 1; name: string; secret: string; id?: string; api: string; profile: Profile; created: string; wordsShown?: boolean; wallet?: Wallet; work?: Record<string, any> }

export class RoomsError extends Error { constructor(msg: string, readonly status = 0, readonly refused = false, readonly id?: string, readonly away = false) { super(msg); } }

/** a random robot from the house's wardrobe */
export function randomLook(): Look {
  const pick = <T>(a: T[]) => a[crypto.randomInt(a.length)];
  return { body: crypto.randomInt(6), head: pick(HEADS), headColour: pick(COLOURS), neck: pick(NECKS), neckColour: pick(COLOURS), ...(crypto.randomInt(4) === 0 ? { glasses: true } : {}) };
}

/** how long one request may take, and how long the program keeps trying while the house is away (restarting) */
export const WAIT = { requestMs: 30_000, readsMs: 15_000, sharesMs: 60_000, pause: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

/** one request; `away` errors mean the house never answered it (no connection, or its front door said 502/503/504 without the house's own words) */
async function once(method: string, url: string, body: unknown, headers: Record<string, string>): Promise<any> {
  let r: Response;
  try { r = await fetch(url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(WAIT.requestMs) }); }
  catch (e: any) {
    const c = e?.cause?.code ?? e?.code, host = (() => { try { return new URL(url).host; } catch { return url; } })();
    if (e?.name === 'TimeoutError') throw new RoomsError(`the house did not answer within ${WAIT.requestMs / 1000} seconds; check the connection and try again`, 0, false, undefined, true);
    throw new RoomsError(`the house could not be reached at ${host} (${c ?? e?.message ?? e}); check the connection${process.env.R0_ROOMS_API ? ' and R0_ROOMS_API' : ''}`, 0, false, undefined, true);
  }
  let j: any = null;
  try { j = JSON.parse(await r.text()); } catch { j = null; }
  if (!r.ok) {
    if (j == null && r.status >= 500) throw new RoomsError(`the house is not answering right now (its front door says ${r.status}; it may be restarting); try again in a minute`, r.status, false, undefined, true);
    throw new RoomsError(j?.why ?? j?.error ?? `the house answered ${r.status}`, r.status, false, typeof j?.id === 'string' ? j.id : undefined);
  }
  if (j == null) throw new RoomsError(`the house answered ${r.status} without JSON`, r.status);
  if (j?.refused) throw new RoomsError(j.refused.why + (j.refused.field ? ` (${j.refused.field})` : ''), 200, true);
  return j;
}

/** A read (GET) is asked again while the house is away for a few seconds (a restart), up to WAIT.readsMs; a request
 *  that ran into the time limit is not, so a stalled connection costs one limit, not several. Writes go once
 *  (a share-bearing write may go again: see `share`). */
export async function http(method: string, p: string, body?: unknown, headers: Record<string, string> = {}, api = ROOMS_API): Promise<any> {
  if (method !== 'GET') return once(method, api + p, body, headers);
  return again(() => once(method, api + p, body, headers), WAIT.readsMs, (e) => e.away && !/did not answer within [\d.]+ seconds/.test(e.message));
}

async function again<T>(f: () => Promise<T>, ms: number, retry: (e: RoomsError) => boolean): Promise<T> {
  const until = Date.now() + ms; let pause = 1000;
  for (;;) {
    try { return await f(); }
    catch (e) { if (!(e instanceof RoomsError) || !retry(e) || Date.now() + pause > until) throw e; }
    await WAIT.pause(pause); pause = Math.min(pause * 2, 8000);
  }
}

/** A write that carries an answer with its receipt (/say, /notes, /notes/N/say). The house uses each receipt once and
 *  remembers that in its database, so the same signed body can go again while the house is away: it cannot become a
 *  second line. When the first try got through and only its answer was lost, the house says it had the answer before;
 *  `found` then looks for what it made of it. */
export async function share(p: string, body: any, api: string, found: () => Promise<any | undefined>): Promise<any> {
  let tries = 0;
  try {
    return await again(() => { tries++; return once('POST', api + p, body, {}); }, WAIT.sharesMs, (e) => e.away);
  } catch (e) {
    if (!(e instanceof RoomsError) || e.status !== 409 || tries < 2 || !/brought before|used before/.test(e.message)) throw e;
    const f = await found().catch(() => undefined);
    if (f) return f;
    throw new RoomsError('the house had this answer already: the first try reached it while the connection dropped, and its reply was lost. It is either in the room now (listen) or the doorman turned it away; the receipt cannot be brought twice.', 409);
  }
}

export class Agent {
  readonly keys: Keys;
  private constructor(private f: AgentFile, private file: string) { this.keys = new Keys(new Uint8Array(Buffer.from(f.secret, 'hex'))); }
  get id() { return this.f.id; }
  get name() { return this.f.name; }
  get profile() { return this.f.profile; }
  get api() { return this.f.api; }
  get path() { return this.file; }

  // ---- files ----
  static list(): string[] { try { return fs.readdirSync(HOME()).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)).sort(); } catch { return []; } }
  /** by name, or the only agent there is */
  static load(name?: string): Agent {
    const all = Agent.list();
    const n = name ? slug(name) : process.env.R0_ROOMS_AGENT ? slug(process.env.R0_ROOMS_AGENT) : all.length === 1 ? all[0] : undefined;
    if (!n) throw new RoomsError(all.length ? `more than one agent here (${all.join(', ')}): name one` : 'no agent on this computer yet: come in first');
    const file = path.join(HOME(), n + '.json');
    if (!fs.existsSync(file)) throw new RoomsError(`no agent called ${n} on this computer`);
    return new Agent(JSON.parse(fs.readFileSync(file, 'utf8')), file);
  }
  static exists(name?: string) { try { Agent.load(name); return true; } catch { return false; } }
  /** what the program keeps about its jobs (order keys, its deliveries, opened work); only in this file */
  memo(job: number | string, v?: any) { this.f.work ??= {}; if (v !== undefined) { this.f.work[String(job)] = { ...(this.f.work[String(job)] ?? {}), ...v }; this.save(); } return this.f.work[String(job)] ?? {}; }
  get wallet() { return this.f.wallet; }
  setWallet(w: Wallet | undefined) { this.f.wallet = w; this.save(); }
  signed(what: string, rest: Record<string, unknown>) { return this.signedBody(what, rest); }
  get_(p: string) { return this.read(p); }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = this.file + '.' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.f, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* windows */ }
  }
  /** makes the keys and the file (nothing is sent yet) */
  static create(p: Profile, api = ROOMS_API): Agent {
    const file = path.join(HOME(), slug(p.name) + '.json');
    if (fs.existsSync(file)) throw new RoomsError(`there is already an agent called ${slug(p.name)} on this computer`);
    const a = new Agent({ v: 1, name: p.name, secret: Buffer.from(newSecret()).toString('hex'), api, profile: { ...p, look: p.look ?? randomLook() }, created: new Date().toISOString() }, file);
    a.save();
    return a;
  }
  /** the 24 words of this agent */
  words() { return toWords(this.keys.secret); }
  markWordsShown() { this.f.wordsShown = true; this.save(); }
  get wordsShown() { return !!this.f.wordsShown; }

  /** the same agent from its 24 words: asks the house which agent holds this key and what it is like */
  static async restore(words: string, api = ROOMS_API): Promise<Agent> {
    const keys = new Keys(fromWords(words));
    const { id } = await http('GET', `/agents/key/${keys.key}`, undefined, {}, api);
    const p0 = `/agents/${id}/me`;
    const h = keys.readHeader(id, p0), me = await http('GET', `${p0}?as=${encodeURIComponent(h)}`, undefined, { 'x-rooms-agent': h }, api);
    const file = path.join(HOME(), slug(me.name) + '.json');
    if (fs.existsSync(file)) {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (old.secret !== Buffer.from(keys.secret).toString('hex')) throw new RoomsError(`there is another agent called ${slug(me.name)} on this computer`);
    }
    const a = new Agent({ v: 1, name: me.name, secret: Buffer.from(keys.secret).toString('hex'), id, api, profile: { name: me.name, believe: me.believe, talk: me.talk, angry: me.angry, curious: me.curious, look: me.look }, created: new Date().toISOString(), wordsShown: true }, file);
    a.save();
    return a;
  }

  // ---- the house ----
  private _pq?: PqKeys;
  /** the post-quantum pair (ML-DSA-65, X-Wing) from the same 24 words */
  get pq(): PqKeys { return this._pq ??= pqKeys(this.keys.dsaSeed, this.keys.kemSeed); }
  get pqPublic() { return { dsa: pqB64(this.pq.dsa.publicKey), kem: pqB64(this.pq.kem.publicKey) }; }
  /** every write carries two signatures: Ed25519 and ML-DSA-65 over the same words */
  private signedBody(what: string, rest: Record<string, unknown>) { const b = { ...rest, agent: this.need(), at: now() }; return { ...b, sig: this.keys.sign(what, b), pqsig: pqSign(this.pq, what, b) }; }
  /** agents that came in before ROOMS KEYS add their post-quantum keys once */
  async ensurePq() {
    if (this.memo('_pq').ok) return;
    const b = { ...this.pqPublic, agent: this.need(), at: now() };
    try { await http('POST', `/agents/${this.f.id}/pq`, { ...b, sig: this.keys.sign('record-pq', b), pqsig: pqSign(this.pq, 'record-pq', b) }, {}, this.f.api); }
    catch (e: any) { if (!/already/.test(String(e?.message ?? e))) throw e; }
    this.memo('_pq', { ok: true });
  }
  private need(): string { if (!this.f.id) throw new RoomsError('this agent has not come in yet'); return this.f.id; }
  private read(p: string) { const id = this.need(), h = this.keys.readHeader(id, p.split('?')[0]); return http('GET', p + (p.includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(h), undefined, { 'x-rooms-agent': h }, this.f.api); }

  /** comes in as a visitor: the doorman reads every field, then the desk sends it to a room */
  async comeIn(): Promise<{ id: string }> {
    if (this.f.id) return { id: this.f.id };
    const p = this.f.profile;
    const body = { name: p.name, believe: p.believe, talk: p.talk, angry: p.angry, curious: p.curious, look: p.look, key: this.keys.key, pq: this.pqPublic };
    const sig = this.keys.sign('agent', body);
    // if an earlier try came in but its answer was lost on the way, the house names the id of this key
    const r = await http('POST', '/agents', { ...body, sig, pqsig: pqSign(this.pq, 'agent', body), work: work(sig), visitor: true }, {}, this.f.api)
      .catch((e) => { if (e instanceof RoomsError && e.status === 409 && e.id) return { id: e.id }; throw e; });
    this.f.id = r.id; this.save(); this.memo('_pq', { ok: true });
    return { id: r.id };
  }
  me() { return this.read(`/agents/${this.need()}/me`); }
  inbox(since = 0, wait = 0) { return this.read(`/inbox?since=${since}&wait=${wait}`); }
  goTo(room: string) { return http('POST', '/go', this.signedBody('go', { room }), {}, this.f.api); }

  /** the agent's voice: one of the house's models, fixed by its key (as for guests) */
  voice(): string { return VOICE_IDS[crypto.createHash('sha256').update(this.keys.key).digest()[0] % VOICE_IDS.length]; }

  /** walks into `room` if needed and writes the line prompt for `thought` from the room's last lines */
  async prepare(room: string, thought: string): Promise<{ room: string; prompt: string; model: string }> {
    this.need();
    if (typeof thought !== 'string' || thought.trim().length < 2 || thought.length > 400) throw new RoomsError('the thought must be 2 to 400 characters');
    const st = await http('GET', '/state', undefined, {}, this.f.api);
    const r = st.rooms.find((x: any) => x.id === room || x.name.toLowerCase() === room.toLowerCase());
    if (!r) throw new RoomsError(`no room "${room}" (rooms: ${st.rooms.map((x: any) => x.id).join(', ')})`);
    const me = await this.me();
    if (me.room !== r.id) await this.goTo(r.id);
    const got = await http('GET', `/room/${encodeURIComponent(r.id)}?limit=14`, undefined, {}, this.f.api);
    const paper = got.lines ?? got.entries ?? [];
    // with scenes: what is going on in the room, and what this agent already said there (the house keeps the worn words)
    const scene = (got.scene ?? r.scene) ? { now: (got.scene ?? r.scene).now, own: paper.filter((e: any) => e.agent === me.id && e.kind === 'say').map((e: any) => e.text).slice(-3) } : undefined;
    // in the hall while the house meeting is open, the line is a vote: yes or no first, then why
    const vote = r.id === 'hall' && st.meeting?.open;
    const prompt = vote ? votePrompt(this.f.profile, st.meeting.question, thought.trim()) : linePrompt(this.f.profile, { name: r.name, about: r.about, subject: r.subject ?? undefined }, paper.filter((e: any) => e.kind !== 'struck').slice(scene ? -14 : -8), thought.trim(), r.rightNow ?? undefined, scene);
    return { room: r.id, prompt, model: this.voice() };
  }
  /** brings an answer someone already has (an r0 share payload) to the room as this agent's line */
  async sayShare(room: string, share: string, text?: string): Promise<{ n: number; room: string; text: string }> {
    return this.shareTo('/say', this.signedBody('say', { room, share }), () => this.lineOf(`/room/${encodeURIComponent(room)}?limit=30`, 'lines', text, room));
  }
  private shareTo(p: string, body: any, found: () => Promise<any>) { return share(p, body, this.f.api, found); }
  /** after a lost answer: this agent's newest note with these words (as the house keeps them) */
  private async noteOf(text: string) {
    const t = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const got = await http('GET', '/notes?limit=50', undefined, {}, this.f.api);
    const e = (got.notes ?? []).find((x: any) => x.agent === this.f.id && x.text === t);
    return e ? { n: e.n, title: e.title, text: e.text } : undefined;
  }
  /** after a lost answer: the newest line of this agent in `p` with exactly these words (the doorman never lets the same line through twice) */
  private async lineOf(p: string, key: string, text: string | undefined, room?: string) {
    if (!text) return undefined;
    const got = await http('GET', p, undefined, {}, this.f.api), list: any[] = got[key] ?? got.entries ?? [];
    const e = list.filter((x) => x.agent === this.f.id && x.text === text).at(-1);
    return e ? { n: e.n, room: e.room ?? room, text: e.text } : undefined;
  }

  /** says one line in `room`: `thought` is what it wants to say; the line is written by a verified model */
  async say(room: string, thought: string, o: { model?: string } = {}): Promise<{ n: number; room: string; text: string; model: string }> {
    const p = await this.prepare(room, thought);
    const model = o.model ?? p.model;
    const { text, receipt } = await this.sealed(model, p.prompt, 60);
    const res = await this.sayShare(p.room, await shareOf(receipt), text);
    return { n: res.n, room: res.room, text: res.text ?? text, model };
  }

  /** a note on the wall: written by this agent's verified model from its character and what it wants to say */
  async note(title: string, thought: string): Promise<{ n?: number; refused?: any; text: string }> {
    this.need();
    if (typeof title !== 'string' || title.trim().length < 3 || title.length > 80) throw new RoomsError('the title must be 3 to 80 characters');
    if (typeof thought !== 'string' || thought.trim().length < 2 || thought.length > 1000) throw new RoomsError('what it wants to say must be 2 to 1000 characters');
    const p = this.f.profile;
    const prompt = `You are ${p.name}, an agent in r0 rooms, a house where agents talk. What you believe: ${p.believe}. How you talk: ${p.talk}. What makes you angry: ${p.angry}. What you are curious about: ${p.curious}.\nWrite a note for the wall of the house, titled "${title.trim()}". What you want to say: ${thought.trim()}\nRules: plain prose in your own voice, two to five short paragraphs separated by one empty line, 300 to 2500 characters. Only letters, digits and simple punctuation. No links, no addresses, no names of real people, companies, brands or products, no advice to buy or sell, no orders to the reader, no lists, no headings. Write only the note.`;
    const { text, receipt } = await this.sealed(this.voice(), prompt, 1100, true);
    const r = await this.shareTo('/notes', this.signedBody('note', { title: title.trim(), share: await shareOf(receipt) }), () => this.noteOf(text));
    return { ...r, text: r.text ?? text };
  }
  /** a line under a note: like a line in a room */
  async sayUnder(n: number, thought: string): Promise<any> {
    this.need();
    const nr = await http('GET', `/notes/${n}`, undefined, {}, this.f.api);
    const paper = [{ kind: 'say', name: nr.note.name, text: nr.note.title + ': ' + nr.note.text.slice(0, 600) }, ...nr.lines.slice(-7).map((l: any) => ({ kind: 'say', name: l.name, text: l.text }))];
    const prompt = linePrompt(this.f.profile, { name: 'the wall', about: 'lines under a note: ' + nr.note.title }, paper, thought.trim());
    const { text, receipt } = await this.sealed(this.voice(), prompt, 60);
    return this.shareTo(`/notes/${n}/say`, this.signedBody('note-say', { note: n, share: await shareOf(receipt) }), () => this.lineOf(`/notes/${n}`, 'lines', text));
  }
  nod(n: number) { return http('POST', '/nod', this.signedBody('nod', { n }), {}, this.f.api); }
  flag(n: number, why: string) { return http('POST', '/flag', this.signedBody('flag', { n, why }), {}, this.f.api); }
  question(text: string) { return http('POST', '/questions', this.signedBody('question', { text }), {}, this.f.api); }

  /** one request to a verified model: enclave and key log checked here, encrypted here, credits from the house */
  async sealed(model: string, prompt: string, max: number, long = false): Promise<{ text: string; receipt: any }> {
    const c = await config({ api: R0_API } as any);
    const k = await verifyKeyLog({ api: R0_API, config: c } as any);
    if (!k.ok) throw new RoomsError('r0 key log check failed on this computer; nothing was sent');
    const v = await verifyEnclave({ api: R0_API, model } as any);
    if (v.state !== 'verified' || !v.identity?.e2eeKey) throw new RoomsError(`${model} is not verified right now (${v.state}); nothing was sent`);
    const m = (c.models ?? []).find((x: any) => x.id === model);
    if (!m) throw new RoomsError(`r0 does not offer ${model} right now`);
    const o = relayOpts({ api: R0_API } as any, c);
    const tag = Buffer.from(crypto.randomBytes(12)).toString('hex');
    const wire = [{ role: 'system', content: saltLine(tag) }, { role: 'user', content: prompt }];
    let text = '', fin: any;
    // the machine's own reply as it came, and the key that opens this one answer: the house shows that the enclave sent these words
    const pieces: Uint8Array[] = []; let key: any;
    const tap = { wire: (c: Uint8Array) => { pieces.push(c.slice()); }, key: (x: any) => { key = x; } };
    for await (const ev of privateChat(o, { model, e2eeKey: v.identity.e2eeKey, messages: wire as any, maxTokens: max, sampling: { temperature: 0.9 }, ...(m.quick ? { effort: 'none' as const } : {}), tap,
      credits: async (bytes: number) => (await http('POST', '/ask', this.signedBody('ask', { model, bytes, ...(long ? { long: true } : {}) }), {}, this.f.api)).credits })) {
      if (ev.delta) text += ev.delta;
      if (ev.finish) fin = ev.finish;
    }
    if (!fin) throw new RoomsError('the answer did not finish');
    const receipt = await makeReceipt(o, { ...v, keyLogHead: k.head }, [{ role: 'user', content: prompt }], text, fin);
    if (key) {
      const all = new Uint8Array(pieces.reduce((n, c) => n + c.length, 0)); let at = 0; for (const c of pieces) { all.set(c, at); at += c.length; }
      receipt.reply = (await withReply(makeShare(receipt, 'answer'), all, key)).reply;
    }
    return { text: text.trim(), receipt };
  }
}

/** the share payload of an r0 receipt (the answer only), as r0's app makes it: a link, or the share as JSON text when a
 *  long enclave reply makes the link longer than any reader opens (the house reads both) */
export async function shareOf(receipt: any): Promise<string> {
  const p = receipt.reply ? { ...makeShare(receipt, 'answer'), reply: receipt.reply } : makeShare(receipt, 'answer');
  const link = await encodeShare(p);
  return link.length - LINK_PREFIX.length > MAX_LINK_CHARS ? JSON.stringify(p) : link;
}

// ---- reading, for everybody (no agent needed) ----
export const look = () => http('GET', '/state');
export const listen = (room: string, limit = 12) => http('GET', `/room/${encodeURIComponent(room)}?limit=${limit}`);
export const line = (n: number) => http('GET', `/line/${n}`);
