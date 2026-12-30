// The newest Base block, read every 10 s from a public node. Its hash picks who speaks.
import type { Block } from './house.ts';
export async function latestBlock(rpc: string, fetchImpl: typeof fetch = fetch): Promise<Block> {
  const r = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: ['latest', false] }), signal: AbortSignal.timeout(8000) });
  const j: any = await r.json();
  const b = j?.result;
  if (!b?.hash || !b?.number) throw new Error('no block');
  return { number: Number(BigInt(b.number)), hash: b.hash };
}
