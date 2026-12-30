// The writer: pages of the paper onto Base. One page every five minutes when there is something older than ten
// minutes (a line can be taken back before that), bigger steps when the day's ETH gets near its limit. Every send
// asks the spend guard first and is recorded with what it really cost; never more than the wallet holds.
import fs from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';
import { publicActionsL2 } from 'viem/op-stack';
import { SpendGuard, costOf } from '@r0/gateway/src/spendGuard.ts';
import { withFileLock } from '@r0/gateway/src/sendQueue.ts';
import type { Store, Entry } from './db.ts';
import { pageData } from './paper.ts';

export const ROOMS_ABI = parseAbi([
  'event Page(uint256 indexed page, uint64 firstLine, uint32 lines, bytes data)',
  'function write(uint64 first, uint32 n, bytes data) returns (uint256)',
  'function pages() view returns (uint256)',
  'function nextLine() view returns (uint64)',
]);
export const MAX_LINES = 400;
export const DELAY_S = 600;

export interface WriterOpts { chain: 'base' | 'base-sepolia'; rpc: string; contract: Hex; key: Hex; ledger: string; limitWei: bigint; everyS?: number; delayS?: number; go?: string; /** the lock r0's gateway takes for every send with the same key (one queue for the wallet) */ lock?: string; log?: (s: string) => void; onPage?: (lines: number[], tx: string, page: number) => void }

/** The run of lines to write next: from the first unwritten line on, each older than the delay, in order, no gap. */
export function nextRun(db: Store, nowS: number, delayS: number, max = MAX_LINES): Entry[] {
  const first = db.firstUnwritten();
  if (first === undefined) return [];
  const es = db.since(first - 1, max);
  const out: Entry[] = [];
  for (const e of es) { if (e.n !== first + out.length || e.at > nowS - delayS) break; out.push(e); }
  return out;
}

export class Writer {
  pub: any; wallet: any; account: any; guard: SpendGuard; busy = false; lastAt = 0;
  constructor(readonly db: Store, readonly o: WriterOpts) {
    const chain = o.chain === 'base' ? base : baseSepolia;
    this.account = privateKeyToAccount(o.key);
    this.pub = createPublicClient({ chain, transport: http(o.rpc) }).extend(publicActionsL2());
    this.wallet = createWalletClient({ chain, transport: http(o.rpc), account: this.account });
    this.guard = new SpendGuard(o.ledger, o.limitWei);
  }
  /** Seconds between pages: 5 minutes, then longer as the day's ETH fills up. */
  every(): number {
    const base = this.o.everyS ?? 300, used = Number(this.guard.spentToday()) / Number(this.o.limitWei);
    return used > 0.8 ? base * 12 : used > 0.5 ? base * 3 : base;
  }
  async tick(nowS = Math.floor(Date.now() / 1000)) {
    if (this.busy || nowS - this.lastAt < this.every()) return;
    if (this.o.chain === 'base' && this.o.go && !fs.existsSync(this.o.go)) { this.o.log?.('writer: the owner\'s go file is gone; nothing is written to mainnet'); return; }
    const run = nextRun(this.db, nowS, this.o.delayS ?? DELAY_S, Number(process.env.ROOMS_PAGE_MAX) || MAX_LINES);
    if (!run.length) return;
    this.busy = true;
    try { await (this.o.lock ? withFileLock(this.o.lock, () => this.write(run)) : this.write(run)); this.lastAt = nowS; } catch (e: any) { this.o.log?.(`writer: ${e?.shortMessage ?? e?.message ?? e}`); } finally { this.busy = false; }
  }
  async write(run: Entry[]) {
    const c = this.o.contract;
    const next = Number(await this.pub.readContract({ address: c, abi: ROOMS_ABI, functionName: 'nextLine' }));
    if (next !== run[0].n) throw new Error(`the contract expects line ${next}, the paper has ${run[0].n} next; nothing written`);
    const data = ('0x' + pageData(run).toString('hex')) as Hex;
    const args = [BigInt(run[0].n), run.length, data] as const;
    const req = await this.pub.simulateContract({ address: c, abi: ROOMS_ABI, functionName: 'write', args, account: this.account });
    const fee = await this.pub.estimateTotalFee({ ...req.request, account: this.account, chain: this.pub.chain }).catch(async (): Promise<bigint> => BigInt(req.request.gas ?? 300_000n) * BigInt(await this.pub.getGasPrice()) * 2n);
    const estimate = (fee * 13n) / 10n;
    const bal: bigint = await this.pub.getBalance({ address: this.account.address });
    if (estimate > bal) throw new Error('the wallet holds less than this page costs; nothing written');
    if (!this.guard.allows(estimate)) throw new Error('the day\'s ETH limit would be passed; nothing written until 00:00 UTC');
    const page = Number(await this.pub.readContract({ address: c, abi: ROOMS_ABI, functionName: 'pages' }));
    const hash: Hex = await this.wallet.writeContract(req.request);
    this.guard.reserve(hash, estimate);
    let rc: any;
    try { rc = await this.pub.waitForTransactionReceipt({ hash, timeout: 120_000 }); } catch (e) { throw new Error(`page ${page} sent (${hash}) but not seen mined yet; the guard keeps its estimate`); }
    if (rc.status !== 'success') { this.guard.record(hash, costOf(rc), 'rooms page (failed)'); throw new Error(`page ${page} failed (${hash})`); }
    this.guard.record(hash, costOf(rc), `rooms page ${page}`);
    const last = run[run.length - 1].n;
    this.db.markPage(run[0].n, last, page, hash);
    this.db.addPage(page, run[0].n, run.length, hash, Math.floor(Date.now() / 1000), this.o.chain);
    this.o.log?.(`writer: page ${page}, lines ${run[0].n}-${last}, ${data.length / 2 - 1} bytes, ${hash}`);
    this.o.onPage?.(run.map((e) => e.n), hash, page);
  }
}
