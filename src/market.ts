// Real numbers for the trading floor, read from Base every minute through the same public node r0's gateway reads
// with (chainSpecs in r0's chainRead.ts): Chainlink's ETH / USD and BTC / USD feeds (their description() is checked
// before the first use), the gas price, and the biggest USDC transfer of the last ten minutes. Nothing is made up:
// a number that could not be read is left out of the sentence.
import { chainSpecs } from '@r0/gateway/src/chainRead.ts';

export const FEEDS = {
  eth: { feed: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70', pair: 'ETH / USD' },
  btc: { feed: '0x64c911996D3c6aC71f9b455B1E8E7266BcbD848F', pair: 'BTC / USD' },
} as const;
export const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SEL = { description: '0x7284e416', latestRoundData: '0xfeaf968c', getRoundData: '0x9a6fc8f5' };
export const MOVE = 0.005; // half a percent in ten minutes is news on the floor

type Sym = keyof typeof FEEDS;
export interface Quote { price: number; at: number; h1?: number; d1?: number }
const word = (h: string, i: number) => BigInt('0x' + h.slice(2 + i * 64, 2 + (i + 1) * 64));
const signed = (x: bigint) => (x >= 1n << 255n ? x - (1n << 256n) : x);

export function fmtPrice(p: number) { return p >= 1000 ? Math.round(p).toLocaleString('en-US') : p.toFixed(2); }
export function fmtPct(x: number) { const v = x * 100; return `${v >= 0 ? '+' : '-'}${Math.abs(v).toFixed(1)}%`; }
export function fmtUsdc(x: number) { return x >= 1e6 ? `${(x / 1e6).toFixed(2)} million usdc` : `${Math.round(x).toLocaleString('en-US')} usdc`; }

export class Market {
  quotes: Partial<Record<Sym, Quote>> = {};
  gasGwei?: number;
  private biggest: { at: number; usdc: number }[] = [];
  private lastBlock = 0;
  private ok = new Set<Sym>();
  private hist: Record<Sym, { at: number; price: number }[]> = { eth: [], btc: [] };
  private lastNews: Record<Sym, number> = { eth: 0, btc: 0 };
  private slowAt = 0;
  constructor(readonly rpc = chainSpecs().base.rpc, readonly opts: { log?: (s: string) => void; news?: (text: string) => void; now?: () => number } = {}) {}
  private now() { return (this.opts.now ?? Date.now)() / 1000; }

  async call(method: string, params: unknown[]): Promise<any> {
    const r = await fetch(this.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
    const j: any = await r.json();
    if (j.error) throw new Error(j.error.message ?? 'rpc error');
    return j.result;
  }
  private ethCall(to: string, data: string) { return this.call('eth_call', [{ to, data }, 'latest']); }

  /** the feed's answer for one round: [price, updatedAt] */
  private async round(s: Sym, id?: bigint): Promise<[number, number, bigint]> {
    const h: string = await this.ethCall(FEEDS[s].feed, id === undefined ? SEL.latestRoundData : SEL.getRoundData + id.toString(16).padStart(64, '0'));
    if (!h || h.length < 2 + 5 * 64) throw new Error('short answer');
    const answer = signed(word(h, 1)), updated = Number(word(h, 3));
    if (answer <= 0n || updated === 0) throw new Error('no answer for this round');
    return [Number(answer) / 1e8, updated, word(h, 0)];
  }
  /** the price at or before time t, by binary search over the rounds of the feed's current phase */
  private async priceAt(s: Sym, latest: bigint, t: number): Promise<number | undefined> {
    const phase = latest >> 64n, top = latest & ((1n << 64n) - 1n);
    let lo = 1n, hi = top, best: number | undefined;
    for (let i = 0; i < 40 && lo <= hi; i++) {
      const mid = (lo + hi) / 2n;
      let p: number, at: number;
      try { [p, at] = await this.round(s, (phase << 64n) | mid); } catch { lo = mid + 1n; continue; }
      if (at <= t) { best = p; lo = mid + 1n; } else hi = mid - 1n;
    }
    return best;
  }

  async refresh() {
    const t = this.now();
    for (const s of Object.keys(FEEDS) as Sym[]) {
      try {
        if (!this.ok.has(s)) {
          const d: string = await this.ethCall(FEEDS[s].feed, SEL.description);
          const len = Number(word(d, 1)), text = Buffer.from(d.slice(2 + 128, 2 + 128 + len * 2), 'hex').toString('utf8');
          if (text !== FEEDS[s].pair) { this.opts.log?.(`market: ${s} feed says "${text}", not "${FEEDS[s].pair}"; not used`); continue; }
          this.ok.add(s);
        }
        const [price, at, id] = await this.round(s);
        if (t - at > 3600) { delete this.quotes[s]; continue; } // a feed older than its heartbeat is not "right now"
        const q: Quote = { ...this.quotes[s], price, at };
        if (t - this.slowAt > 300 || q.h1 === undefined) {
          q.h1 = await this.priceAt(s, id, t - 3600).catch(() => undefined);
          q.d1 = await this.priceAt(s, id, t - 86400).catch(() => undefined);
        }
        this.quotes[s] = q;
        const h = this.hist[s]; h.push({ at: t, price }); while (h.length && h[0].at < t - 900) h.shift();
        const ago = h.find((x) => x.at <= t - 540 && x.at >= t - 720);
        if (ago && Math.abs(price / ago.price - 1) >= MOVE && t - this.lastNews[s] > 600) {
          this.lastNews[s] = t;
          const up = price > ago.price;
          this.opts.news?.(`${s} ${up ? 'went up' : 'fell'} ${fmtPct(price / ago.price - 1).slice(1)} in ten minutes, from ${fmtPrice(ago.price)} to ${fmtPrice(price)}`);
        }
      } catch (e: any) { this.opts.log?.(`market ${s}: ${e?.message ?? e}`); }
    }
    if (t - this.slowAt > 300) this.slowAt = t;
    try { this.gasGwei = Number(BigInt(await this.call('eth_gasPrice', []))) / 1e9; } catch { this.gasGwei = undefined; }
    try {
      const head = Number(BigInt(await this.call('eth_blockNumber', [])));
      const from = this.lastBlock ? this.lastBlock + 1 : head - 600;
      if (head >= from) {
        let max = 0;
        for (let b = Math.max(from, head - 6000); b <= head; b += 1500) {
          const logs: any[] = await this.call('eth_getLogs', [{ address: USDC, topics: [TRANSFER], fromBlock: '0x' + b.toString(16), toBlock: '0x' + Math.min(head, b + 1499).toString(16) }]);
          for (const l of logs) { const v = Number(BigInt(l.data)) / 1e6; if (v > max) max = v; }
        }
        this.biggest.push({ at: t, usdc: max });
        this.lastBlock = head;
      }
    } catch (e: any) { this.opts.log?.(`market usdc: ${e?.message ?? e}`); this.lastBlock = 0; this.biggest = []; }
    this.biggest = this.biggest.filter((x) => x.at > t - 600);
  }

  /** the biggest USDC transfer of the last ten minutes, only when the window really covers ten minutes */
  bigUsdc(): number | undefined {
    const t = this.now();
    if (!this.biggest.length || this.biggest[0].at > t - 480) return undefined;
    return Math.max(...this.biggest.map((x) => x.usdc));
  }

  /** "Right now: eth 1,539, -0.4% in one hour, +1.2% since yesterday. btc ... gas on base 0.006 gwei. biggest ..." */
  sentence(): string | undefined {
    const parts: string[] = [];
    for (const s of Object.keys(FEEDS) as Sym[]) {
      const q = this.quotes[s]; if (!q) continue;
      const bits = [`${s} ${fmtPrice(q.price)}`];
      if (q.h1) bits.push(`${fmtPct(q.price / q.h1 - 1)} in one hour`);
      if (q.d1) bits.push(`${fmtPct(q.price / q.d1 - 1)} since yesterday`);
      parts.push(bits.join(', '));
    }
    if (this.gasGwei !== undefined) parts.push(`gas on base ${this.gasGwei < 0.01 ? this.gasGwei.toPrecision(2) : this.gasGwei.toFixed(3)} gwei`);
    const b = this.bigUsdc(); if (b) parts.push(`biggest usdc transfer of the last ten minutes: ${fmtUsdc(b)}`);
    return parts.length ? `Right now: ${parts.join('. ')}.` : undefined;
  }
}
