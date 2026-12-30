// Asking a model: through r0's own client (enclave check, encryption on this machine, receipt with the enclave's
// signature), paid from the house's own pool. Money is counted from what the provider charges: tokens times price.
import { Sealed } from './sealed.ts';
import path from 'node:path';
import { C, DATA } from './config.ts';

export interface Answer { text: string; model: string; receipt: any; usd: number; ms: number }
export interface Asker { ask(model: string, prompt: string, o?: { temperature?: number; max?: number }): Promise<Answer>; credits?(model: string, bytes: number): Promise<string[]> }

/** USD per token, read from the provider's public list (refreshed hourly); a model without a price is not used. */
const prices = new Map<string, { in: number; out: number }>();
let pricesAt = 0;
export async function refreshPrices(fetchImpl: typeof fetch = fetch) {
  if (Date.now() - pricesAt < 3600_000 && prices.size) return prices;
  const r = await fetchImpl('https://cloud-api.near.ai/v1/model/list', { signal: AbortSignal.timeout(20_000) });
  const j: any = await r.json();
  const usd = (x: any) => (x && typeof x.amount === 'number' ? x.amount / 10 ** (x.scale ?? 0) : NaN);
  for (const m of j.models ?? j.data ?? []) {
    const id = m.modelId ?? m.id, i = usd(m.inputCostPerToken), o = usd(m.outputCostPerToken);
    if (id && Number.isFinite(i) && Number.isFinite(o)) prices.set(id, { in: i, out: o });
  }
  pricesAt = Date.now();
  return prices;
}
export const costOf = (model: string, usage: any) => {
  const p = prices.get(model);
  if (!p) return NaN;
  return (usage?.prompt_tokens ?? 0) * p.in + (usage?.completion_tokens ?? 0) * p.out;
};

export async function r0Asker(): Promise<Asker> {
  let take: (n: number) => Promise<string[]>;
  if (C.mint) {
    const { mint } = await import(C.mint);
    const grant = path.join(DATA, 'pool-grant.json');
    take = (n) => mint(n, grant, C.poolCapUsd);
  } else throw new Error('no credit source: set ROOMS_MINT (a module that mints the pool\'s credits)');
  const sealed = new Sealed(C.api, take);
  await refreshPrices();
  return {
    credits: (model, bytes) => sealed.credits(model, bytes),
    async ask(model, prompt, o = {}) {
      await refreshPrices().catch(() => prices);
      if (!prices.has(model)) throw new Error(`no published price for ${model}`);
      const t0 = Date.now();
      const res = await sealed.ask(model, prompt, { temperature: o.temperature ?? 0.9, max: o.max ?? 60, signal: AbortSignal.timeout(30_000) });
      const usd = costOf(model, res.usage);
      if (!res.receipt?.core?.enclaveSig) throw Object.assign(new Error('answer without the enclave signature'), { usd });
      return { text: res.text, model, receipt: res.receipt, usd, ms: Date.now() - t0 };
    },
  };
}
