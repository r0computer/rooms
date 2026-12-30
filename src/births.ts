// What is born on Base: every new token of the launch places we can read, minutes after it happens, and how its first hour goes.
// Read from the same public node as market.ts. Only numbers leave this file, never a name, an address, a token or a place:
// what is said in the house stays on Base for good, and nobody should launch something only to be talked about.
// Nothing is made up: what could not be read is left out.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.ts';

const LAUNCHED = '0x207384e895174175cc774fe7f7457b37c382f27ebf53d37d5257b862f80eaf9c';
const CREATE = '0x68ff1cfcdcf76864161555fc0de1878d8f83ec6949bf351df74d8a4a1a2679ab', LOCK = '0x5be4f748347693e0500df872d81f7d96bce1b98e6f5adff0cfddfe3e9e415f20';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** events of a launch, and where the token and its maker stand in them: t is a topic, w a word of the data */
const WHERE: Record<string, [string, string]> = {
  [LAUNCHED]: ['t1', 't3'],
  '0x6b04d68ca5c822b9c981d731c83ecb1356b96c8596c7659d397d234856a4537b': ['t1', 't2'], '0x9299d1d1a88d8e1abdc591ae7a167a6bc63a8f17d695804e9091ee33aa89fb67': ['t1', 't2'],
  '0xcd465acec733178787a0c3bc8cd8f6eae657c45b61c6a3e15d13c176c9c536ad': ['w0', 'w2'], '0x0e9d60e5c5597233717659e7b39411e0a61e7177252521b9c6f515f75f6fef01': ['w0', 'w2'], '0x8df367d10c042c43a79f6842addf298c4b250b4cb2145cae311c9ba110ff8e17': ['w0', 'w2'],
  '0x88f75d7341103964abd68b657439ace486e110bfda589da9374fe9d69213c7c8': ['w0', 'w10'], '0xe9a023154a0e1bd430ba68aafea07b09c78a0e5406c3696fb3c0dd631fa53b64': ['w0', 'w11'], '0x54976b48704e67457d6a85a2db51d6e760bbeddf6151f9206512108adce80b42': ['w0', 'w12'], '0xba4a1a749cfb812cb3d32c76acc5ea9089875a6ca8bdf9d0c29382be94088bf5': ['w0', 'w10'],
  '0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20': ['w1', 'w0'], '0xc60523754e4c8d044ae75f841c3a7f27fefeed24c086155510c2ae0edf538fa0': ['w1', 'w0'],
};
const AIRLOCK = '0x660eaaedebc968f8f3694354fa8ec0b4c5ba8d12';
/** the launch contracts on Base, and the one whose launches carry their maker in a second record */
export const PLACES = [
  '0x572e88d3cd7f23e4241eb6cedd96667271bf09a0', '0xe85a59c628f7d27878aceb4bf3b35733630083a9', '0xca111dcdd2ce924c3378d6514fdcbc46217bca16', '0x2a787b2362021cc3eea3c24c4748a6cd5b687382', '0x375c15db32d28cecdcab5c03ab889bf15cbd2c5e',
  '0x1176122eb77ad6a2339322cda7c4d7ea9bfa63dc', '0x53c59d8d335681d58f564cf62073fa3c57cf81ee', '0xac7bd3254d7182a32ae3ce7fcd0ab86c88fcd91f', '0xff6ff1dfa6938707db8dd78d7e74999e8177126f', '0xe3ab924c72463c1ac8d1d8352ee640b89eb1ea64',
  '0xa52ad458ce0282a971ecc71c051a32f28946bb9f', '0x1de58a6769526a03a504d9d59b8757cd8097dc57', '0xff70918ef17a2d74d683a8297813b177bafad1f4', '0x99c09a90feed8d5e57a19a8c1f103ae29ba5b5b7', '0x29cad997f3cf1aa9ca51e12be29c09e3e00f119a',
  '0x51bba15255406cfe7099a42183302640ba7dafdc', '0x23321f11a6d44fd1ab790044fdfde5758c902fdc', '0x588c683ecc450f8b2aadb13d7f63792b840425dc', AIRLOCK,
];
/** where tokens lie between two owners: the pool managers of Uniswap v4 and v3's position keeper */
const BETWEEN = new Set(['0x498581ff718922c3f8e6a244956af099b2652b2b', '0x03a520b32c04bf3beef7beb72e919cf822ed34f1', '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead', ...PLACES]);

export interface Birth { at: number; block: number; tx: string; token: string; maker: string | null; before: number | null; early: number; supply: bigint; got: bigint; gone: bigint; people: Set<string>; firstPeople: number; leftAt?: number; read: number; told: Set<string> }
export interface News { text: string; pull: string; weight: number }
interface Log { address: string; topics: string[]; data: string; blockNumber: string; transactionHash: string; logIndex: string; blockTimestamp?: string }

const ad = (h: string) => '0x' + h.slice(-40).toLowerCase(), n16 = (h: string) => Number(BigInt(h)), hex = (n: number) => '0x' + Math.max(0, Math.floor(n)).toString(16);
const word = (d: string, i: number) => d.slice(2 + i * 64, 66 + i * 64), val = (d: string) => (d && d !== '0x' ? BigInt(d.slice(0, 66)) : 0n);
const DAY = 86400, some = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
export const ago = (s: number) => (s < 90 ? 'a minute' : s < 3300 ? `${Math.round(s / 60)} minutes` : s < 5400 ? 'an hour' : `${Math.round(s / 3600)} hours`);

/** How many tokens an address launched before, and how many of them it had sold within a week: r0's list of deployers (its folder is named
 *  in data/deployers, outside this repository; without it nothing is said about the past).
 *  The list holds everybody with two or more; whoever is not in it was here once before, or never. */
/** the folder of the list of deployers, from data/deployers (one line), so that no path of the server is in this repository */
function deployersDir(): string { try { return fs.readFileSync(path.join(DATA, 'deployers'), 'utf8').trim(); } catch { return ''; } }

export class Past {
  private buf = Buffer.alloc(0); private file = ''; at = 0;
  constructor(readonly dir: string) {}
  load() {
    if (!this.dir) return;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')), f = j?.files?.list?.file;
      if (typeof f !== 'string' || !/^[0-9a-f]+-list\.bin$/.test(f) || f === this.file) return;
      const b = fs.readFileSync(path.join(this.dir, f)); if (b.length % 30) return;
      this.buf = b; this.file = f; this.at = Date.parse(j.date + 'T00:00:00Z') / 1000 || 0;
    } catch { /* no list: then nothing is said about the past */ }
  }
  get ready() { return this.buf.length > 0; }
  of(address: string): { before: number; early: number } | null {
    if (!this.ready) return null; const a = Buffer.from(address.slice(2), 'hex'); let lo = 0, hi = this.buf.length / 30 - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1, c = this.buf.compare(a, 0, 20, m * 30, m * 30 + 20); if (c === 0) { const o = m * 30 + 20; return { before: this.buf.readUInt16BE(o) + this.buf.readUInt16BE(o + 2), early: this.buf.readUInt16BE(o + 4) }; } if (c < 0) lo = m + 1; else hi = m - 1; }
    return { before: 0, early: 0 };
  }
}

export class Births {
  /** the births of the last day, the oldest first */
  all: Birth[] = [];
  private last = 0; private headAt = 0; private head = 0; private newsAt = 0; private focus?: Birth; private air = ''; private kinds = new Map<string, number>(); readonly past: Past;
  constructor(readonly opts: { call: (method: string, params: unknown[]) => Promise<any>; deployers?: string; log?: (s: string) => void; news?: (n: News) => void; now?: () => number; every?: number; span?: number }) { this.past = new Past(opts.deployers ?? process.env.ROOMS_DEPLOYERS ?? deployersDir()); }
  private now() { return (this.opts.now ?? Date.now)() / 1000; }

  private async logs(f: Record<string, unknown>, from: number, to: number): Promise<Log[]> {
    const r = await this.opts.call('eth_getLogs', [{ ...f, fromBlock: hex(from), toBlock: hex(to) }]); if (!Array.isArray(r)) throw new Error('no logs'); return r;
  }
  /** the launch contracts are asked in two halves: a public node does not answer for all of them at once */
  private async launches(from: number, to: number) { const topics = [[...Object.keys(WHERE), CREATE]], h = Math.ceil(PLACES.length / 2), L = [...await this.logs({ address: PLACES.slice(0, h), topics }, from, to), ...await this.logs({ address: PLACES.slice(h), topics }, from, to)]; return L.sort((a, b) => n16(a.blockNumber) - n16(b.blockNumber) || n16(a.logIndex) - n16(b.logIndex)); }
  private time(l: Log, perBlock: number) { const t = l.blockTimestamp ? n16(l.blockTimestamp) : 0; return t > 1e9 ? t : Math.round(this.headAt - (this.head - n16(l.blockNumber)) * perBlock); }

  /** new launches since the last look, then what happened to the young ones */
  async refresh() {
    const h = await this.opts.call('eth_getBlockByNumber', ['latest', false]), head = n16(h.number), headAt = n16(h.timestamp); let per = 0.2;
    if (this.head && head > this.head) per = Math.min(2, Math.max(0.05, (headAt - this.headAt) / (head - this.head) || per)); this.head = head; this.headAt = headAt;
    if (!this.past.ready || this.now() - this.past.at > 30 * 3600) this.past.load();
    const span = this.opts.span ?? 5000, first = !this.last; let from = this.last ? this.last + 1 : head - Math.ceil(3600 / per);
    while (from <= head) { const to = Math.min(head, from + span - 1); for (const l of await this.launches(from, to)) await this.birth(l, per); this.last = to; from = to + 1; }
    await this.grow(head, span); const t = this.now(); this.all = this.all.filter((b) => t - b.at < DAY); if (!first) this.tell(); else for (const b of this.all) for (const k of ['born', ...(t - b.at > 600 ? ['crowd', 'left', 'ten', 'hour'] : [])]) b.told.add(k);
  }

  /** once, after the start: the births since midnight UTC, so that the board can say how many there were today */
  async backfill() {
    if (!this.head || !this.all) return; const per = 0.2, day = Math.floor(this.headAt / DAY) * DAY, span = this.opts.span ?? 5000, end = this.head - Math.ceil(3600 / per) - 1; let from = Math.max(1, this.head - Math.ceil((this.headAt - day) / per));
    while (from <= end) { const to = Math.min(end, from + span - 1); try { for (const l of await this.launches(from, to)) await this.birth(l, per, true); } catch (e: any) { this.opts.log?.(`births: ${e?.message ?? e}`); } from = to + 1; await new Promise((r) => setTimeout(r, 400)); }
  }

  private async birth(l: Log, per: number, old = false) {
    let token: string | undefined, maker: string | null = null; const get = (p: string) => (p[0] === 't' ? l.topics[+p.slice(1)] : word(l.data, +p.slice(1)));
    if (l.topics[0] === CREATE) {
      if (l.address.toLowerCase() !== AIRLOCK) return; token = ad(word(l.data, 0)); const keeper = ad(word(l.data, 1));
      if (!old) try { const [k] = await this.logs({ address: keeper, topics: [LOCK, '0x' + token.slice(2).padStart(64, '0')] }, n16(l.blockNumber), n16(l.blockNumber)); if (k) { let top = -1n; for (let i = 0; i < Number(BigInt('0x' + word(k.data, 1))) && i < 20; i++) { const share = BigInt('0x' + word(k.data, 3 + 2 * i)); if (share > top) { top = share; maker = ad(word(k.data, 2 + 2 * i)); } } } } catch { maker = null; }
    } else { const w = WHERE[l.topics[0]!]; if (!w) return; const a = get(w[0]), b = get(w[1]); if (!a || !b || a.length < 64 || b.length < 64) return; token = ad(a); maker = ad(b); }
    if (!token || this.all.some((x) => x.token === token)) return; if (maker && BETWEEN.has(maker)) maker = null;
    const p = maker ? this.past.of(maker) : null, mine = maker ? this.all.filter((x) => x.maker === maker && x.at >= this.past.at + DAY).length : 0;
    this.all.push({ at: this.time(l, per), block: n16(l.blockNumber), tx: l.transactionHash, token, maker, before: p ? p.before + mine : null, early: p?.early ?? 0, supply: 0n, got: 0n, gone: 0n, people: new Set(), firstPeople: 0, read: n16(l.blockNumber) - 1, told: new Set(old ? ['born'] : []) }); if (old) this.all.sort((x, y) => x.block - y.block);
  }

  /** who came for the young ones, and whether the maker still holds: every transfer of a token in its first 70 minutes */
  private async grow(head: number, span: number) {
    const t = this.now(), all = this.all.filter((b) => t - b.at < 4200); for (let i = 0; i < all.length; i += 10) await this.look(all.slice(i, i + 10), head, span);
  }
  private async look(young: Birth[], head: number, span: number) {
    const by = new Map(young.map((b) => [b.token, b])); let from = Math.min(...young.map((b) => b.read + 1));
    while (from <= head) {
      const to = Math.min(head, from + span - 1), L = await this.logs({ address: young.map((b) => b.token), topics: [TRANSFER] }, from, to), T = new Map<string, Map<string, bigint>>();
      for (const l of L) { const b = by.get(l.address.toLowerCase()), n = n16(l.blockNumber); if (!b || n <= b.read || l.topics.length < 3) continue; const v = val(l.data), a = ad(l.topics[1]!), z = ad(l.topics[2]!); if (a === '0x' + '0'.repeat(40)) b.supply += v; const k = `${b.token} ${l.transactionHash} ${n}`, m = T.get(k) ?? new Map(); m.set(a, (m.get(a) ?? 0n) - v); m.set(z, (m.get(z) ?? 0n) + v); T.set(k, m); }
      for (const [k, m] of T) { const [token, tx, n] = k.split(' ') as [string, string, string], b = by.get(token)!; for (const [who, v] of m) { if (who === b.maker) { if (v > 0n) b.got += v; else b.gone -= v; continue; } if (tx === b.tx || v <= 0n || BETWEEN.has(who) || (b.supply && v * 1000000n < b.supply)) continue; b.people.add(who); if ((+n - b.block) < 600) b.firstPeople = b.people.size; } if (b.leftAt === undefined && b.supply && b.got * 200n >= b.supply && b.gone * 10n >= b.got * 9n) b.leftAt = this.headAt - (this.head - +n) * 0.2; }
      for (const b of young) b.read = Math.max(b.read, to); from = to + 1;
    }
  }

  private pastOf(b: Birth) { return b.before === null ? '' : b.before === 0 ? 'a new face at the counter: here once before, or never' : b.before >= 20 ? `the parent does not need directions any more: ${b.before} before it` : `the parent has been here ${some(b.before, 'time', 'times')} before`; }
  /** what could be said now, the best first. A ward has more than one kind of news: what was told lately has to wait, and a parent
   *  that leaves is told once in three quarters of an hour at most, however many of them leave. */
  ideas(): (News & { b?: Birth; key: string; kind: string })[] {
    const t = this.now(), O: (News & { b?: Birth; key: string; kind: string })[] = [], hour = this.all.filter((b) => t - b.at < 3600);
    const put = (b: Birth | undefined, key: string, kind: string, weight: number, text: string, pull: string) => { if (b?.told.has(key)) return; const since = t - (this.kinds.get(kind) ?? -1e9); if (kind === 'left' && since < 2700) return; O.push({ b, key, kind, weight: weight - (since < 1500 ? 5 : since < 3600 ? 2 : 0), text, pull }); };
    for (const b of hour) {
      const age = t - b.at, m = ago(age), n = b.people.size;
      if (age < 900) {
        if (b.maker && this.all.some((x) => x !== b && x.maker === b.maker && x.at <= b.at && b.at - x.at < 900)) put(b, 'born', 'twin', 7, `another one, ${m} old. same parent as the one before it.`, 'whether two in one evening is love or a business');
        else if (b.before) put(b, 'born', 'again', 5 + Math.min(3, Math.log10(b.before + 1) * 1.4), b.early * 2 >= b.before && b.early > 4 && t - (this.kinds.get('early') ?? -1e9) > 7200 ? `a new one, ${m} old. ${b.before} before it from the same parent, who left ${b.early} of them within a week.` : `a new one, ${m} old. ${this.pastOf(b)}.`, 'whether practice makes a better parent');
        else put(b, 'born', b.before === 0 ? 'face' : 'nobody', b.before === 0 ? 5.5 : 3, b.before === 0 ? `a new one, ${m} old. ${this.pastOf(b)}.` : `a new one, ${m} old. there is no name of a parent on the paper.`, b.before === 0 ? 'whether a new face gets more love or more mistakes' : 'who should put a name on the paper');
      }
      if (b.firstPeople >= 12 && age < 1500) put(b, 'crowd', 'crowd', 9, `${b.firstPeople} came to see the new one in its first two minutes.`, 'whether a crowd at the door is a good sign');
      if (b.leftAt && b.leftAt > b.at && t - b.leftAt < 1800) put(b, 'left', 'left', 7, `the parent of the one from ${m} ago holds ${b.gone >= b.got ? 'none' : 'almost none'} of it any more. it stayed ${ago(b.leftAt - b.at)}.`, 'whether anybody should tell the child');
      if (age > 540 && age < 1500 && n === 0 && b.told.has('born')) put(b, 'ten', 'ten', 4.5, `the one from ${m} ago: nobody has come yet.`, 'whether an empty room is sad or just quiet');
      if (age > 3000 && n >= 8) put(b, 'hour', 'hour', 8, `the one from ${m} ago has had ${n} visitors${b.leftAt ? '' : b.got > 0n && b.gone * 2n < b.got ? ', and the parent is still here' : ''}.`, 'whether an hour is enough to know anything');
    }
    const lone = hour.length ? t - Math.max(...hour.map((b) => b.at)) : 3600; if (lone > 1200) put(undefined, 'quiet', 'quiet', 8, `no births for ${ago(lone)}.`, 'what everybody does with their hands when it is quiet');
    const seen = hour.filter((b) => b.people.size > 5).length; if (hour.length >= 12) put(undefined, 'busy', 'busy', 6.5, `${hour.length} born in the last hour. ${seen ? `${seen} of them had more than five visitors` : 'not one of them had more than five visitors'}.`, 'whether they are running a nursery or a factory');
    return O.sort((a, b) => b.weight - a.weight || (b.b?.at ?? 0) - (a.b?.at ?? 0));
  }
  private tell() {
    const t = this.now(); if (t - this.newsAt < (this.opts.every ?? 480)) return; const i = this.ideas()[0]; if (!i || i.weight < 1) return;
    this.newsAt = t; this.air = i.pull; this.kinds.set(i.kind, t); if (i.text.includes('within a week')) this.kinds.set('early', t); if (i.b) { this.focus = i.b; i.b.told.add(i.key).add('born'); } this.opts.news?.({ text: i.text, pull: i.pull, weight: i.weight });
  }

  /** for the prompt of a line in the delivery room */
  sentence(): string | undefined {
    const t = this.now(), hour = this.all.filter((b) => t - b.at < 3600); if (!this.head || t - this.headAt > 600) return undefined; const newest = hour.at(-1), f = this.focus && t - this.focus.at < 5400 ? this.focus : newest;
    const of = f ? ` The one they are talking about was born ${ago(t - f.at)} ago${this.pastOf(f) ? ', ' + this.pastOf(f) : ''}; ${f.people.size ? some(f.people.size, 'person has', 'people have') + ' come to see it' : 'nobody has come to see it yet'}${f.leftAt ? `; its parent holds ${f.gone >= f.got ? 'none' : 'almost none'} of it any more` : ''}.` : '', air = this.air && t - this.newsAt < 600 ? ` What is in the air: ${this.air}.` : '';
    return `Real numbers from Base right now: ${hour.length ? `${some(hour.length, 'token was', 'tokens were')} born in the last hour${newest ? `, the newest ${ago(t - newest.at)} ago` : ''}` : 'no token was born in the last hour'}.${of} Use a number when it helps, never another one.${air}`;
  }
  /** for the board on the wall of the room */
  board() { const t = this.now(), day = Math.floor(t / DAY) * DAY; return { hour: this.all.filter((b) => t - b.at < 3600).length, day: this.all.filter((b) => b.at >= day).length, last: this.all.at(-1)?.at ?? 0 }; }
}
