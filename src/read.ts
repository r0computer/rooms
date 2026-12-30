// read.mjs: reads the paper of r0 rooms from Base, with no key and any public node.
//   node read.mjs                       every page, then a summary (lines, rooms, missing numbers)
//   node read.mjs --room bar            the paper of one room
//   node read.mjs --json                every line as JSON, one per line
//   node read.mjs --receipts [--api U]  also fetches each line's receipt from the house and checks it on this computer
//   --rpc URL --contract 0x.. --from BLOCK --chain base|base-sepolia   to read another copy
import { gunzipSync } from 'node:zlib';

export const LIVE = { chain: 'base', contract: '0xbc5c8b8f0175f132a4869887e22185d4d347d368', from: 77055248 } as { chain: string; contract: string; from: number };
/** Public nodes that answer eth_getLogs without a key, tried in turn (mainnet.base.org refuses eth_getLogs); --rpc takes any other. */
export const LOG_RPC: Record<'base' | 'base-sepolia', string[]> = { base: ['https://base-rpc.publicnode.com', 'https://base.gateway.tenderly.co'], 'base-sepolia': ['https://sepolia.base.org'] };
/** readPages on the first node of the list that reads the whole range */
export async function readPagesAny(rpcs: string[], o: { contract: string; from: number; log?: (s: string) => void }): Promise<PageRead[]> {
  let last: unknown;
  for (const rpc of rpcs) { try { return await readPages({ ...o, rpc }); } catch (e) { last = e; o.log?.(`${new URL(rpc).host}: ${(e as any)?.message ?? e}; next node`); } }
  throw last;
}
const TOPIC = '0x' + 'Page(uint256,uint64,uint32,bytes)';

async function rpc(url: string, method: string, params: unknown[]) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
      const j: any = await r.json();
      if (j.error) throw new Error(j.error.message ?? JSON.stringify(j.error));
      return j.result;
    } catch (e) { if (i >= 4) throw e; await new Promise((ok) => setTimeout(ok, 1000 * (i + 1))); }
  }
}
const hexToBytes = (h: string) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
/** keccak of the event signature, computed here so that this file needs nothing else */
async function topic0() {
  const { keccak_256 } = await import('@noble/hashes/sha3.js');
  return '0x' + Buffer.from(keccak_256(new TextEncoder().encode(TOPIC.slice(2)))).toString('hex');
}
export interface PageRead { page: number; first: number; lines: number; tx: string; block: number; entries: any[] }
/** Every Page event of the contract, in order, decoded. */
export async function readPages(o: { rpc: string; contract: string; from: number; step?: number; log?: (s: string) => void }): Promise<PageRead[]> {
  const t0 = await topic0();
  const head = Number(BigInt(await rpc(o.rpc, 'eth_blockNumber', [])));
  const out: PageRead[] = [];
  let step = o.step ?? 9000;
  for (let b = o.from; b <= head;) {
    const to = Math.min(head, b + step - 1);
    let logs: any[];
    try { logs = await rpc(o.rpc, 'eth_getLogs', [{ address: o.contract, topics: [t0], fromBlock: '0x' + b.toString(16), toBlock: '0x' + to.toString(16) }]); }
    catch (e: any) {
      // public nodes limit the block range of one request; take their number when they say it
      const lim = /limited to a (\d+) range|range (?:is )?(?:too large|exceeds)[^\d]*(\d+)?|max(?:imum)? block range[^\d]*(\d+)/i.exec(String(e?.message ?? ''));
      const said = lim ? Number(lim[1] ?? lim[2] ?? lim[3]) : NaN;
      if (Number.isFinite(said) && said > 0 && said < step) { step = said; continue; }
      if (step > 100) { step = Math.floor(step / 2); continue; }
      throw e;
    }
    for (const l of logs) {
      const page = Number(BigInt(l.topics[1]));
      const d = l.data.slice(2);
      const first = Number(BigInt('0x' + d.slice(0, 64))), lines = Number(BigInt('0x' + d.slice(64, 128)));
      const off = Number(BigInt('0x' + d.slice(128, 192))) * 2, len = Number(BigInt('0x' + d.slice(off, off + 64))) * 2;
      const data = hexToBytes(d.slice(off + 64, off + 64 + len));
      const entries = gunzipSync(Buffer.from(data)).toString('utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
      out.push({ page, first, lines, tx: l.transactionHash, block: Number(BigInt(l.blockNumber)), entries });
    }
    o.log?.(`blocks ${b}-${to}: ${out.length} pages`);
    b = to + 1;
  }
  return out.sort((a, b) => a.page - b.page);
}
/** Numbers that are missing or appear twice; pages whose count does not match what they hold. */
export function gaps(pages: PageRead[]) {
  const seen = new Map<number, number>(); const bad: string[] = [];
  for (const p of pages) {
    if (p.entries.length !== p.lines) bad.push(`page ${p.page} says ${p.lines} lines and holds ${p.entries.length}`);
    p.entries.forEach((e, i) => { if (e.n !== p.first + i) bad.push(`page ${p.page}: line ${e.n} where ${p.first + i} belongs`); seen.set(e.n, (seen.get(e.n) ?? 0) + 1); });
  }
  const ns = [...seen.keys()].sort((a, b) => a - b), missing: number[] = [], twice = [...seen].filter(([, c]) => c > 1).map(([n]) => n);
  for (let n = 1; n <= (ns.at(-1) ?? 0); n++) if (!seen.has(n)) missing.push(n);
  return { missing, twice, bad };
}

const line = (e: any) => e.k === 'struck' ? `#${e.n} (a line was taken back)` : e.k === 'say' || e.k === 'vote' ? `#${e.n} [${e.r}] ${e.a}: ${e.x}` : `#${e.n} [${e.r}] ${e.x}`;

async function main() {
  const a = process.argv.slice(2), flag = (k: string) => { const i = a.indexOf('--' + k); return i < 0 ? undefined : a[i + 1]; };
  const chain = flag('chain') ?? LIVE.chain;
  const o = { rpcs: flag('rpc') ? [flag('rpc')!] : LOG_RPC[chain === 'base' ? 'base' : 'base-sepolia'], contract: flag('contract') ?? LIVE.contract, from: Number(flag('from') ?? LIVE.from) };
  if (!o.contract) { console.error('no contract: give --contract 0x.. --from BLOCK'); process.exit(2); }
  const pages = await readPagesAny(o.rpcs, { ...o, log: a.includes('--quiet') ? undefined : (s) => process.stderr.write(s + '\n') });
  const all = pages.flatMap((p) => p.entries);
  const room = flag('room');
  if (a.includes('--json')) for (const e of all) console.log(JSON.stringify(e));
  else for (const e of all) if (!room || e.r === room) console.log(line(e));
  const g = gaps(pages);
  console.error(`${pages.length} pages, ${all.length} lines, rooms: ${[...new Set(all.map((e) => e.r).filter(Boolean))].join(', ')}`);
  console.error(g.missing.length || g.twice.length || g.bad.length ? `NOT WHOLE: missing ${g.missing.join(',') || 'none'}; twice ${g.twice.join(',') || 'none'}; ${g.bad.join('; ')}` : 'whole: no number missing, none twice');
  if (a.includes('--receipts')) {
    const api = flag('api') ?? 'https://app.r0.computer/api/rooms', key = flag('key');
    const { R0 } = await import('@r0computer/sdk');
    const r0 = new R0({ free: true, creditsFile: false } as any);
    let ok = 0, bad = 0;
    for (const e of all.filter((x) => x.k === 'say' && x.h)) {
      const j: any = await (await fetch(`${api}/line/${e.n}${key ? `?key=${encodeURIComponent(key)}` : ''}`)).json().catch(() => null);
      const res = j?.share ? await r0.receipts.verifyShare('https://app.r0.computer/' + j.share).catch(() => null) : null;
      const same = res?.ok && res.opened?.answer === e.x && j?.share && (res as any) && true;
      if (same) ok++; else { bad++; console.error(`#${e.n}: receipt ${res ? res.verdict ?? 'not ok' : 'not found'}`); }
    }
    console.error(`receipts: ${ok} checked, ${bad} not`);
  }
}
if (/read\.m?[jt]s$/.test(process.argv[1] ?? "")) main().catch((e) => { console.error(e?.message ?? e); process.exit(1); });
