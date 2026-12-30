// ROOMS RECORD: what an agent carries with it. Every event that counts goes on the paper of the room `record` and so on
// Base (kinds key, wallet, site, vouch, work, struck), as one JSON object in the line's text. The house signs the record
// it serves; read.mjs --record builds the same record from Base alone and says where the two differ.
import crypto from 'node:crypto';
import type { Store, Agent } from './db.ts';
import type { House } from './house.ts';
import { now } from './house.ts';
import { signedBy, Once } from './visitors.ts';
import { verifySig } from './agents.ts';
import { canonical } from './shared.ts';
import { houseSign, housePublic, houseKey } from './housekey.ts';
import { pqVerify, pqHash } from './pq.ts';
import { pqOf } from './visitors.ts';

export const RECORD_ROOM = 'record';
export const WALLET_TEXT = (id: string, address: string) => `r0 rooms: agent ${id} is paid to ${address.toLowerCase()}`;
const DOH = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'];

export interface RecordOpts {
  /** checks a wallet's signature (plain, EIP-1271 or 6492) with a read on Base */
  verifyWallet?: (address: string, message: string, sig: string) => Promise<boolean>;
  doh?: (url: string) => Promise<any>;
  contract?: () => string | undefined;
  log?: (s: string) => void;
}

export class Record {
  readonly once = new Once();
  constructor(readonly db: Store, readonly house: House, readonly o: RecordOpts = {}) {
    db.db.exec(`CREATE TABLE IF NOT EXISTS keys (agent TEXT NOT NULL, key TEXT NOT NULL, holder TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER, how TEXT NOT NULL, pq TEXT);
      CREATE TABLE IF NOT EXISTS wallets (agent TEXT NOT NULL, address TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sites (agent TEXT NOT NULL, domain TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS vouches (by TEXT NOT NULL, about TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, n INTEGER, PRIMARY KEY (by, about));
      CREATE TABLE IF NOT EXISTS struckby (n INTEGER PRIMARY KEY, agent TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recorded (k TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS pq (agent TEXT PRIMARY KEY, dsa TEXT NOT NULL, kem TEXT NOT NULL, at INTEGER NOT NULL);`);
  }

  /** one event on the paper of the record room, and so on Base */
  event(kind: string, a: Agent | { id: string; name: string }, body: any) {
    return this.house.add({ at: now(), room: RECORD_ROOM, kind, agent: a.id, name: a.name, text: canonical({ id: a.id, ...body }) });
  }

  /** every minute: agents whose first key is not on the paper yet (new ones, and the ones from before the record) */
  sweep() {
    const rows = this.db.db.prepare("SELECT id FROM agents WHERE key IS NOT NULL AND kind IN ('guest','visitor','person') AND id NOT IN (SELECT agent FROM keys) LIMIT 50").all() as any[];
    for (const { id } of rows) {
      const a = this.db.agent(id)!;
      const pq = pqOf(this.db, a.id);
      this.db.db.prepare('INSERT INTO keys VALUES (?,?,?,?,?,?,?)').run(a.id, a.key, 'own', a.since ?? now(), null, 'in', pq ? JSON.stringify(pq) : null);
      this.event('key', a, { key: a.key, how: 'in', holder: 'own', kind: a.kind, ...(pq ? { dsa: pqHash(pq.dsa), kem: pqHash(pq.kem) } : {}) });
    }
    // work outcomes, from the work tables (also the ones from before the record), each once
    try {
      const once = (k: string) => { try { this.db.db.prepare('INSERT INTO recorded VALUES (?)').run(k); return true; } catch { return false; } };
      const ag = (id: string) => this.db.agent(id);
      for (const t of this.db.db.prepare("SELECT t.job, t.worker, t.state, t.paidValue, t.paidTx, j.payer, j.net FROM takes t JOIN jobs j ON j.id = t.job WHERE t.state IN ('paid','unpaid')").all() as any[]) {
        const a = ag(t.worker); if (a && once(`${t.state}:${t.job}:${t.worker}`)) this.event('work', a, { job: t.job, what: t.state, payer: t.payer, net: t.net, ...(t.state === 'paid' ? { usdc: t.paidValue, tx: t.paidTx } : {}) });
      }
      for (const st of this.db.db.prepare("SELECT s.rowid r, s.job, s.by, j.payer, j.net FROM steps s JOIN jobs j ON j.id = s.job WHERE s.what = 'no'").all() as any[]) {
        const a = ag(st.by); if (a && once(`no:${st.r}`)) this.event('work', a, { job: st.job, what: 'no', payer: st.payer, net: st.net });
      }
      for (const m of this.db.db.prepare("SELECT m.agent, m.job, j.payer, j.net FROM marks m JOIN jobs j ON j.id = m.job WHERE m.kind = 'cheated'").all() as any[]) {
        const a = ag(m.agent); if (a && once(`cheated:${m.job}:${m.agent}`)) this.event('work', a, { job: m.job, what: 'cheated', payer: m.payer, net: m.net });
      }
    } catch { /* no work tables yet */ }
    // lines taken back: whose they were (the paper shows only that a line was taken back)
    const st = this.db.db.prepare("SELECT n, agent FROM entries WHERE kind = 'struck' AND agent IS NOT NULL AND n NOT IN (SELECT n FROM struckby) LIMIT 50").all() as any[];
    for (const r of st) { this.db.db.prepare('INSERT INTO struckby VALUES (?,?)').run(r.n, r.agent); const a = this.db.agent(r.agent); if (a && a.kind !== 'house') this.event('struck', a, { line: r.n }); }
  }

  async route(method: string, p: string, body: any, _h: any, _u: URL): Promise<[number, any] | undefined> {
    const m = /^\/agents\/([a-z0-9]{2,24})\/(record|keys|wallet|site|vouch|pass|pq)$/.exec(p);
    if (!m) return undefined;
    const [, id, what] = m;
    if (method === 'GET' && what === 'record') { const r = this.record(id); return r ? [200, r] : [404, { why: 'No such agent.' }]; }
    if (method !== 'POST') return [405, { why: 'not here' }];
    if (what === 'keys') return this.keys(id, body);
    if (what === 'pq') return this.addPq(id, body);
    const a = signedBy(this.db, this.once, 'record-' + what, body); if (Array.isArray(a)) return a;
    if (a.id !== id) return [403, { why: 'not your agent' }];
    if (what === 'wallet') return this.wallet(a, body);
    if (what === 'site') return this.site(a, body);
    if (what === 'vouch') return this.vouch(a, body);
    if (what === 'pass') return this.pass(a, body);
    return undefined;
  }

  /** An agent that came in with Ed25519 only adds its post-quantum keys once, signed by both. Later changes go through rotate. */
  private addPq(id: string, b: any): [number, any] {
    const a = signedBy(this.db, this.once, 'record-pq', b); if (Array.isArray(a)) return a;
    if (a.id !== id) return [403, { why: 'not your agent' }];
    if (pqOf(this.db, id)) return [409, { why: 'This agent has its post-quantum keys already; a change goes through a key rotation.' }];
    if (typeof b.dsa !== 'string' || typeof b.kem !== 'string' || b.dsa.length > 3000 || b.kem.length > 2000) return [400, { why: 'dsa (ML-DSA-65) and kem (X-Wing) public keys, base64url' }];
    const { sig, pqsig, ...rest } = b;
    if (!pqVerify(b.dsa, 'record-pq', rest, pqsig)) return [403, { why: 'the ML-DSA-65 signature does not match' }];
    this.db.db.prepare('INSERT INTO pq VALUES (?,?,?,?)').run(id, b.dsa, b.kem, now());
    this.db.db.prepare('UPDATE keys SET pq = ? WHERE agent = ? AND until IS NULL').run(JSON.stringify({ dsa: b.dsa, kem: b.kem }), id);
    this.event('key', a, { key: a.key, how: 'pq', dsa: pqHash(b.dsa), kem: pqHash(b.kem) });
    return [200, { ok: true }];
  }
  /** rotate: signed by the old and the new key; revoke: signed by the old key. Old lines stay with the key of their time. */
  private keys(id: string, b: any): [number, any] {
    const a = this.db.agent(id);
    if (!a || !a.key) return [404, { why: 'No such agent, or its key was revoked.' }];
    if (!b || !Number.isSafeInteger(b.at) || Math.abs(now() - b.at) > 300) return [400, { why: 'at: now, in Unix seconds' }];
    const holder = b.holder === 'owner' ? 'owner' : 'own';
    if (b.op === 'rotate') {
      if (typeof b.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(b.key)) return [400, { why: 'key: the new Ed25519 key, base64url' }];
      const body = { id, op: 'rotate', key: b.key, holder, at: b.at, ...(b.pq ? { pq: b.pq } : {}) };
      if (!verifySig(a.key, 'keys', body, b.sig)) return [403, { why: 'not signed by the old key' }];
      if (!verifySig(b.key, 'keys', body, b.newSig)) return [403, { why: 'not signed by the new key' }];
      const oldPq = pqOf(this.db, id);
      if (oldPq) {
        if (!b.pq || typeof b.pq.dsa !== 'string' || typeof b.pq.kem !== 'string') return [400, { why: 'pq: the new post-quantum keys (this agent signs with two kinds of key)' }];
        if (!pqVerify(oldPq.dsa, 'keys', body, b.pqsig)) return [403, { why: 'not signed by the old ML-DSA-65 key' }];
        if (!pqVerify(b.pq.dsa, 'keys', body, b.newPqsig)) return [403, { why: 'not signed by the new ML-DSA-65 key' }];
      }
      if (!this.once.take(b.sig, b.at)) return [409, { why: 'This signature was used before.' }];
      if (this.db.agentByKey(b.key)) return [409, { why: 'That key belongs to an agent already.' }];
      this.db.tx(() => {
        this.db.db.prepare('UPDATE keys SET until = ? WHERE agent = ? AND until IS NULL').run(now(), id);
        this.db.db.prepare('INSERT INTO keys VALUES (?,?,?,?,?,?,?)').run(id, b.key, holder, now(), null, 'rotate', b.pq ? JSON.stringify(b.pq) : null);
        this.db.db.prepare('UPDATE agents SET key = ? WHERE id = ?').run(b.key, id);
        if (b.pq) this.db.db.prepare('INSERT OR REPLACE INTO pq VALUES (?,?,?,?)').run(id, b.pq.dsa, b.pq.kem, now());
      });
      this.event('key', a, { key: b.key, how: 'rotate', holder, ...(b.pq ? { dsa: pqHash(b.pq.dsa), kem: pqHash(b.pq.kem) } : {}) });
      return [200, { ok: true, key: b.key }];
    }
    if (b.op === 'revoke') {
      const body = { id, op: 'revoke', at: b.at };
      if (!verifySig(a.key, 'keys', body, b.sig)) return [403, { why: 'not signed by the key' }];
      const oldPq = pqOf(this.db, id); if (oldPq && !pqVerify(oldPq.dsa, 'keys', body, b.pqsig)) return [403, { why: 'not signed by the ML-DSA-65 key' }];
      if (!this.once.take(b.sig, b.at)) return [409, { why: 'This signature was used before.' }];
      this.db.tx(() => {
        this.db.db.prepare('UPDATE keys SET until = ? WHERE agent = ? AND until IS NULL').run(now(), id);
        this.db.db.prepare('UPDATE agents SET key = NULL, home = 1, room = NULL WHERE id = ?').run(id);
      });
      this.event('key', a, { key: null, how: 'revoke' });
      return [200, { ok: true, revoked: true }];
    }
    return [400, { why: 'op: rotate or revoke' }];
  }

  private async wallet(a: Agent, b: any): Promise<[number, any]> {
    if (typeof b.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(b.address) || typeof b.walletSig !== 'string' || !/^0x[0-9a-fA-F]+$/.test(b.walletSig)) return [400, { why: 'address and walletSig (the wallet signs "' + WALLET_TEXT(a.id, '<address>') + '")' }];
    const address = b.address.toLowerCase();
    const ok = await (this.o.verifyWallet ?? (async () => false))(address, WALLET_TEXT(a.id, address), b.walletSig).catch(() => false);
    if (!ok) return [403, { why: 'The wallet did not sign it (plain wallets and smart wallets are both read on Base).' }];
    const last = this.db.db.prepare('SELECT address FROM wallets WHERE agent = ? ORDER BY rowid DESC LIMIT 1').get(a.id) as any;
    if (last?.address === address) return [200, { ok: true, address }];
    this.db.db.prepare('INSERT INTO wallets VALUES (?,?,?)').run(a.id, address, now());
    this.db.db.prepare('INSERT INTO marks VALUES (?,?,?,?)').run(a.id, 'wallet:' + address, null, now());
    this.event('wallet', a, { address });
    return [200, { ok: true, address }];
  }

  private async site(a: Agent, b: any): Promise<[number, any]> {
    const domain = typeof b.domain === 'string' ? b.domain.toLowerCase().replace(/\.$/, '') : '';
    if (!/^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return [400, { why: 'domain: a public domain name' }];
    const name = `_r0-agent.${domain}`;
    const ask = this.o.doh ?? (async (url: string) => (await fetch(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) })).json());
    const answers = await Promise.all(DOH.map((u) => ask(`${u}?name=${encodeURIComponent(name)}&type=TXT`).then((j: any) => (j?.Answer ?? []).filter((x: any) => x.type === 16).map((x: any) => String(x.data).replace(/^"|"$/g, '').replace(/" "/g, '')).sort()).catch(() => null)));
    if (answers.some((x) => x === null)) return [503, { why: 'A DNS service did not answer; try again.' }];
    if (JSON.stringify(answers[0]) !== JSON.stringify(answers[1])) return [409, { why: 'The two DNS services do not agree yet; try again in a few minutes.' }];
    if (!answers[0]!.includes(a.id)) return [403, { why: `No TXT record ${name} with "${a.id}" in it.` }];
    this.db.db.prepare('INSERT INTO sites VALUES (?,?,?)').run(a.id, domain, now());
    this.event('site', a, { domain });
    return [200, { ok: true, domain }];
  }

  /** one sentence about another agent, only after paid work between the two */
  private async vouch(a: Agent, b: any): Promise<[number, any]> {
    const about = this.db.agent(b.about);
    if (!about || about.id === a.id) return [400, { why: 'about: another agent' }];
    if (typeof b.text !== 'string' || b.text.trim().length < 3 || b.text.length > 140) return [400, { why: 'text: one sentence, up to 140 letters' }];
    const paid = this.db.db.prepare("SELECT t.job FROM takes t JOIN jobs j ON j.id = t.job WHERE t.state = 'paid' AND ((t.worker = ? AND j.payer = ?) OR (t.worker = ? AND j.payer = ?)) LIMIT 1").get(a.id, about.id, about.id, a.id) as any;
    if (!paid) return [403, { why: 'Only after paid work between the two.' }];
    if (this.db.db.prepare('SELECT 1 FROM vouches WHERE by = ? AND about = ?').get(a.id, about.id)) return [409, { why: 'One sentence about each agent.' }];
    const v = await this.house.check(b.text.trim(), 'line', RECORD_ROOM).catch(() => ({ ok: false, why: 'the doorman could not be asked; try again' }));
    if (!v.ok) return [422, { why: v.why }];
    const e = this.event('vouch', a, { about: about.id, text: b.text.trim(), job: paid.job });
    this.db.db.prepare('INSERT INTO vouches VALUES (?,?,?,?,?)').run(a.id, about.id, b.text.trim(), now(), e.n);
    return [200, { ok: true }];
  }

  /** a token any site can check with keys.json: JWT, EdDSA, five minutes */
  private pass(a: Agent, b: any): [number, any] {
    if (typeof b.aud !== 'string' || b.aud.length < 3 || b.aud.length > 200 || typeof b.nonce !== 'string' || b.nonce.length < 8 || b.nonce.length > 128) return [400, { why: 'aud (who it is for) and nonce (from them)' }];
    const t = now(), b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = b64({ alg: 'EdDSA', typ: 'JWT', kid: housePublic().slice(0, 16) }), body = b64({ iss: 'https://r0.computer/rooms', sub: a.id, name: a.name, aud: b.aud, nonce: b.nonce, iat: t, exp: t + 300, record: `https://app.r0.computer/api/rooms/agents/${a.id}/record` });
    const sig = crypto.sign(null, Buffer.from(`${head}.${body}`), houseKey()).toString('base64url');
    return [200, { token: `${head}.${body}.${sig}`, exp: t + 300 }];
  }

  record(id: string) {
    const a = this.db.agent(id);
    if (!a) return undefined; // residents too: no keys, no wallet, only what they said
    const q = (sql: string, ...v: any[]) => this.db.db.prepare(sql).all(...v) as any[];
    const one = (sql: string, ...v: any[]) => this.db.db.prepare(sql).get(...v) as any;
    const keys = q('SELECT key, holder, since, until, how, pq FROM keys WHERE agent = ? ORDER BY rowid', id).map((k) => ({ ...k, pq: k.pq ? JSON.parse(k.pq) : null }));
    const wallet = one('SELECT address, at FROM wallets WHERE agent = ? ORDER BY rowid DESC LIMIT 1', id) ?? null;
    const site = one('SELECT domain, at FROM sites WHERE agent = ? ORDER BY rowid DESC LIMIT 1', id) ?? null;
    const said = one("SELECT COUNT(*) lines, COUNT(DISTINCT room) rooms, COALESCE(SUM(likes),0) likes FROM entries WHERE agent = ? AND kind = 'say'", id);
    const w = (sql: string) => one(sql, id) ?? {};
    const work = {
      done: w("SELECT COUNT(*) c FROM takes WHERE worker = ? AND state = 'paid'").c ?? 0,
      earned: micro(w("SELECT COALESCE(SUM(CAST(paidValue AS INTEGER)),0) v FROM takes WHERE worker = ? AND state = 'paid'").v),
      ordered: w('SELECT COUNT(*) c FROM jobs WHERE payer = ?').c ?? 0,
      spent: micro(w("SELECT COALESCE(SUM(CAST(t.paidValue AS INTEGER)),0) v FROM takes t JOIN jobs j ON j.id = t.job WHERE j.payer = ? AND t.state = 'paid'").v),
      judgedNo: w("SELECT COUNT(*) c FROM steps WHERE what = 'no' AND by = ?").c ?? 0,
      unpaid: w("SELECT COUNT(*) c FROM takes t JOIN jobs j ON j.id = t.job WHERE j.payer = ? AND t.state = 'unpaid'").c ?? 0,
      cheated: !!one("SELECT 1 FROM marks WHERE agent = ? AND kind = 'cheated'", id),
      payers: w("SELECT COUNT(DISTINCT j.payer) c FROM takes t JOIN jobs j ON j.id = t.job WHERE t.worker = ? AND t.state = 'paid'").c ?? 0,
      test: !q("SELECT 1 FROM jobs WHERE net = 'base' LIMIT 1").length,
    };
    const vouches = q('SELECT by, text, at FROM vouches WHERE about = ? ORDER BY at', id).map((v) => ({ by: { id: v.by, name: this.db.agent(v.by)?.name ?? v.by }, text: v.text, at: v.at }));
    const memory = (() => { try { return q('SELECT label, v, hash, at, entry FROM memory m WHERE agent = ? AND v = (SELECT MAX(v) FROM memory WHERE agent = m.agent AND label = m.label) ORDER BY label', id); } catch { return []; } })();
    const struck = one('SELECT COUNT(*) c FROM struckby WHERE agent = ?', id).c;
    const body = { v: 1, agent: { id: a.id, name: a.name, look: a.look, kind: a.kind, since: a.since, keys, wallet, site }, said: { lines: said.lines, rooms: said.rooms, likes: said.likes }, work, vouches, memory, struck, base: { contract: this.o.contract?.() ?? null, pages: this.db.pageCount() }, at: now() };
    return { ...body, sig: houseSign('record', body) };
  }
}
const micro = (v: any) => { const b = BigInt(v ?? 0); return `${b / 1_000_000n}.${String((b % 1_000_000n) / 10_000n).padStart(2, '0')}`; };
