// One page of the paper, read from the receipt of the transaction that wrote it. Small on purpose: the program uses it
// to check a single line on Base without the reader's other parts.
import { gunzipSync } from 'node:zlib';
import { keccak_256 } from '@noble/hashes/sha3.js';

const LIVE_CONTRACT = '0xbc5c8b8f0175f132a4869887e22185d4d347d368';
const t0 = '0x' + Buffer.from(keccak_256(new TextEncoder().encode('Page(uint256,uint64,uint32,bytes)'))).toString('hex');
async function rpc(url: string, method: string, params: unknown[]) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
      const j: any = await r.json(); if (j.error) throw new Error(j.error.message ?? JSON.stringify(j.error)); return j.result;
    } catch (e) { if (i >= 2) throw e; await new Promise((ok) => setTimeout(ok, 1000 * (i + 1))); }
  }
}
export interface TxPage { page: number; first: number; lines: number; tx: string; block: number; entries: any[] }
/** The page a transaction wrote, from its receipt (any node that answers eth_getTransactionReceipt), decoded. */
export async function pageOfTx(rpcUrl: string, tx: string, contract = LIVE_CONTRACT): Promise<TxPage | null> {
  const r = await rpc(rpcUrl, 'eth_getTransactionReceipt', [tx]);
  if (!r || r.status !== '0x1') return null;
  const l = r.logs.find((x: any) => x.address.toLowerCase() === contract.toLowerCase() && x.topics[0] === t0); if (!l) return null;
  const d = l.data.slice(2), first = Number(BigInt('0x' + d.slice(0, 64))), lines = Number(BigInt('0x' + d.slice(64, 128)));
  const off = Number(BigInt('0x' + d.slice(128, 192))) * 2, len = Number(BigInt('0x' + d.slice(off, off + 64))) * 2;
  const entries = gunzipSync(Buffer.from(d.slice(off + 64, off + 64 + len), 'hex')).toString('utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x));
  return { page: Number(BigInt(l.topics[1])), first, lines, tx, block: Number(BigInt(r.blockNumber)), entries };
}
export const RECEIPT_RPC = ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'];
