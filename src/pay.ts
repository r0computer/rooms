// Seeing a payment. The money goes from the payer's wallet straight to the worker's address; the house only reads the
// chain: two separate Base nodes must show the same USDC transfer, 10 blocks deep, after the delivery, from the real
// USDC contract. The house can also pass on a payer's signed x402 authorization (EIP-3009): it moves exactly that amount
// from the payer to the worker and nothing else; the house only pays the gas.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, getAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';

export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const DEPTH = 10;
export interface Net { name: 'base' | 'base-sepolia'; chainId: number; usdc: string; rpcs: [string, string]; caip: string; test: boolean }
export const NETS: Record<'base' | 'base-sepolia', Net> = {
  base: { name: 'base', chainId: 8453, usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', rpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'], caip: 'eip155:8453', test: false },
  'base-sepolia': { name: 'base-sepolia', chainId: 84532, usdc: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', rpcs: ['https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com'], caip: 'eip155:84532', test: true },
};
/** Real USDC between other people's wallets only with the owner's file. Never made by us. */
export const WORK_GO = path.join(os.homedir(), 'work/WORK_GO');
export const workNet = (): Net => fs.existsSync(WORK_GO) ? NETS.base : NETS['base-sepolia'];

/** Addresses of ours (operator wallets, the owner, the rooms' contracts) and the USDC contracts: never a receiver. */
export const OURS = new Set([
  '0x2aed70aa992a9652ee0a5b32f2073c32403e9555', '0xb5b4d2c0444f4ceeb4d7479eb19b468757cf270e', '0x638f3ddc0d44eb30cbc999de1700d96fe40195b7',
  '0xbc5c8b8f0175f132a4869887e22185d4d347d368', '0x1049ddc60d4572cfd2a17947c473fc58b9dcc00a', NETS.base.usdc, NETS['base-sepolia'].usdc,
]);
const topicAddr = (a: string) => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
export interface Seen { tx: string; from: string; to: string; value: bigint; block: number; blockHash: string }

type Rpc = (url: string, method: string, params: any[]) => Promise<any>;
export const rpcFetch = (f: typeof fetch = fetch): Rpc => async (url, method, params) => {
  const r = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
  const j: any = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message ?? 'error'}`);
  return j.result;
};

export class Chain {
  constructor(readonly net: Net, private rpc: Rpc = rpcFetch()) {}
  /** true when the address has code: contracts never receive a payment through the board */
  async isContract(a: string): Promise<boolean> {
    const c = await Promise.all(this.net.rpcs.map((u) => this.rpc(u, 'eth_getCode', [a, 'latest'])));
    return c.some((x) => x && x !== '0x');
  }
  async head(i = 0): Promise<number> { return Number(await this.rpc(this.net.rpcs[i], 'eth_blockNumber', [])); }

  /** The USDC transfers to `to` inside transaction `tx`, as both nodes see them, only when 10 blocks deep. */
  async transfersIn(tx: string, to: string): Promise<Seen[] | { wait: string }> {
    if (!/^0x[0-9a-f]{64}$/.test(tx)) return { wait: 'not a transaction hash' };
    const got = await Promise.all(this.net.rpcs.map(async (u, i) => {
      const [rc, head] = await Promise.all([this.rpc(u, 'eth_getTransactionReceipt', [tx]), this.head(i)]);
      return { rc, head };
    }));
    const seen: Seen[][] = [];
    for (const { rc, head } of got) {
      if (!rc) return { wait: 'the transaction is not on the chain (yet)' };
      if (rc.status !== '0x1') return { wait: 'the transaction failed' };
      const block = Number(rc.blockNumber);
      if (head - block < DEPTH) return { wait: `the transaction is ${Math.max(0, head - block)} blocks deep, it needs ${DEPTH}` };
      seen.push((rc.logs as any[]).filter((l) => l.address.toLowerCase() === this.net.usdc && l.topics[0] === TRANSFER && l.topics.length === 3 && l.topics[2].toLowerCase() === topicAddr(to))
        .map((l) => ({ tx, from: '0x' + l.topics[1].slice(26).toLowerCase(), to: '0x' + l.topics[2].slice(26).toLowerCase(), value: BigInt(l.data), block, blockHash: rc.blockHash.toLowerCase() })));
    }
    const a = JSON.stringify(seen[0], (_k, v) => typeof v === 'bigint' ? v.toString() : v), b = JSON.stringify(seen[1], (_k, v) => typeof v === 'bigint' ? v.toString() : v);
    if (a !== b) return { wait: 'the two Base nodes do not agree about this transaction' };
    return seen[0];
  }

  /** Transfers of USDC to `to` between two blocks (read from the first node; each is then confirmed on both). */
  async transfersTo(to: string, from: number, till: number): Promise<{ tx: string; value: bigint }[]> {
    const out: { tx: string; value: bigint }[] = [];
    // the public Base nodes answer at most 200 blocks at a time
    for (let a = from; a <= till; a += 200) {
      const logs: any[] = await this.rpc(this.net.rpcs[0], 'eth_getLogs', [{ address: this.net.usdc, topics: [TRANSFER, null, topicAddr(to)], fromBlock: '0x' + a.toString(16), toBlock: '0x' + Math.min(till, a + 199).toString(16) }]);
      for (const l of logs) out.push({ tx: l.transactionHash.toLowerCase(), value: BigInt(l.data) });
    }
    return out;
  }
}

// ---- x402 (EIP-3009 transferWithAuthorization) -------------------------------------------------------------------
export const USDC_ABI = parseAbi([
  'function name() view returns (string)',
  'function version() view returns (string)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)',
]);
export interface Auth { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string }
export interface Payment { x402Version: number; scheme: string; network: string; payload: { signature: string; authorization: Auth } }

export function readPayment(header: string | undefined): Payment | undefined {
  if (!header || header.length > 4000) return undefined;
  try { const p = JSON.parse(Buffer.from(header, 'base64').toString('utf8')); return p && typeof p === 'object' && p.payload?.authorization ? p : undefined; } catch { return undefined; }
}

/** What the house answers with 402: pay `due` to the worker, nothing else. */
export function accepts(net: Net, payTo: string, dueMicro: bigint, resource: string, name: string, version: string) {
  return { x402Version: 1, error: 'payment required', accepts: [{ scheme: 'exact', network: net.test ? 'base-sepolia' : 'base', caip2: net.caip, maxAmountRequired: dueMicro.toString(), resource, description: 'pays the worker directly; the house only passes the authorization on', mimeType: 'application/json', payTo: getAddress(payTo), maxTimeoutSeconds: 300, asset: getAddress(net.usdc), extra: { name, version } }] };
}

export class X402 {
  readonly pub: any;
  private name?: { name: string; version: string };
  constructor(readonly net: Net, private keyHex: () => string | undefined, private spend: { can(wei: bigint): boolean; add(wei: bigint, what: string): void }, private t: { verify?: (a: any) => Promise<boolean>; used?: (from: string, nonce: string) => Promise<boolean>; domain?: { name: string; version: string } } = {}) {
    if (t.domain) this.name = t.domain;
    this.pub = createPublicClient({ chain: net.test ? baseSepolia : base, transport: http(net.rpcs[0]) });
  }
  async domain() {
    if (!this.name) {
      const [name, version] = await Promise.all([this.pub.readContract({ address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'name' }), this.pub.readContract({ address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'version' })]);
      this.name = { name: name as string, version: version as string };
    }
    return this.name;
  }

  /** Every reason to refuse, before anything is sent. */
  async refuses(p: Payment, payTo: string, dueMicro: bigint, nowS = Math.floor(Date.now() / 1000)): Promise<string | undefined> {
    const a = p.payload.authorization;
    const wantNet = this.net.test ? 'base-sepolia' : 'base';
    if (p.scheme !== 'exact' || (p.network !== wantNet && p.network !== this.net.caip)) return `this job is paid on ${wantNet}`;
    if (!/^0x[0-9a-fA-F]{40}$/.test(a.from) || !/^0x[0-9a-fA-F]{40}$/.test(a.to) || !/^0x[0-9a-f]{64}$/i.test(a.nonce) || !/^0x[0-9a-f]+$/i.test(p.payload.signature)) return 'the authorization is not well formed';
    if (a.to.toLowerCase() !== payTo.toLowerCase()) return 'the authorization pays somebody else than the worker';
    if (a.from.toLowerCase() === payTo.toLowerCase()) return 'payer and worker are the same address';
    let value: bigint, after: bigint, before: bigint;
    try { value = BigInt(a.value); after = BigInt(a.validAfter); before = BigInt(a.validBefore); } catch { return 'the authorization is not well formed'; }
    if (value !== dueMicro) return `the authorization is for ${value} millionths, the job is due ${dueMicro}`;
    if (after > BigInt(nowS)) return 'the authorization is not valid yet';
    if (before < BigInt(nowS + 30)) return 'the authorization has expired';
    const d = await this.domain();
    const ok = await (this.t.verify ?? ((x: any) => this.pub.verifyTypedData(x)))({
      address: a.from as Hex, signature: p.payload.signature as Hex,
      domain: { name: d.name, version: d.version, chainId: this.net.chainId, verifyingContract: this.net.usdc as Hex },
      types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
      primaryType: 'TransferWithAuthorization', message: { from: a.from as Hex, to: a.to as Hex, value, validAfter: after, validBefore: before, nonce: a.nonce as Hex },
    }).catch(() => false);
    if (!ok) return 'the signature does not match the payer';
    const used = this.t.used ? await this.t.used(a.from, a.nonce) : await this.pub.readContract({ address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'authorizationState', args: [a.from as Hex, a.nonce as Hex] });
    if (used) return 'this authorization was used before';
    return undefined;
  }

  /** Tries the transfer with a read, then sends it. Returns the transaction hash. */
  async submit(p: Payment): Promise<string> {
    const k = this.keyHex();
    if (!k) throw new Error('the house has no gas key for this network');
    if (!this.net.test && !fs.existsSync(WORK_GO)) throw new Error('real USDC waits for the owner');
    const a = p.payload.authorization;
    const args = [a.from as Hex, a.to as Hex, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce as Hex, p.payload.signature as Hex] as const;
    const account = privateKeyToAccount((k.startsWith('0x') ? k : '0x' + k) as Hex);
    await this.pub.simulateContract({ account, address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'transferWithAuthorization', args });
    const gas = await this.pub.estimateContractGas({ account, address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'transferWithAuthorization', args });
    const price = await this.pub.getGasPrice();
    const most = (gas * 12n / 10n) * (price * 2n);
    if (!this.spend.can(most)) throw new Error("the rooms' gas for today is used up");
    const w = createWalletClient({ account, chain: this.net.test ? baseSepolia : base, transport: http(this.net.rpcs[0]) });
    const tx = await w.writeContract({ address: this.net.usdc as Hex, abi: USDC_ABI, functionName: 'transferWithAuthorization', args, gas: gas * 12n / 10n, maxFeePerGas: price * 2n, maxPriorityFeePerGas: price / 10n + 1n });
    this.spend.add(most, 'x402 pass-on');
    return tx.toLowerCase();
  }
}
