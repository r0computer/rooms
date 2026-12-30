// The judges and the doorman of locked orders: a model in verified hardware, asked by the house itself, straight at the
// provider (end-to-end encryption v3, every message encrypted on its own). The house never sees what it passes on: it only reads the
// one-word answer with the reply key, and keeps the enclave's signature over exactly the request and exactly the answer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as W from './lock/work.ts';

const NEAR = process.env.ROOMS_NEAR_BASE ?? 'https://cloud-api.near.ai';
const FRESH_MS = 5 * 60_000;

export interface Asked { answer: string; sig: W.EnclaveSig; verdict: 'yes' | 'no'; signed: boolean }
export interface Judges {
  /** the enclave key of `model` that passed the hardware check just now, or undefined */
  trusted(model: string): Promise<string | undefined>;
  /** sends the request body as it is, returns the answer and the enclave's signature */
  ask(model: string, enclaveKey: string, reply: { pub: string; secret: string }, envelopes: string[]): Promise<Asked>;
}

function providerKey(): string {
  const f = path.join(os.homedir(), 'work/.secrets/provider.env');
  const m = /^NEAR_API_KEY=(.*)$/m.exec(fs.readFileSync(f, 'utf8'));
  if (!m) throw new Error('no provider key');
  return m[1].trim().replace(/^["']|["']$/g, '');
}

/** The real one. `check` is r0's own enclave check (the same as the app's); it must say verified and give the key. */
export function nearJudges(check: (model: string) => Promise<{ state: string; identity?: { e2eeKey?: string } }>, o: { fetchImpl?: typeof fetch; log?: (s: string) => void } = {}): Judges {
  const f = o.fetchImpl ?? fetch;
  const seen = new Map<string, { key?: string; at: number }>();
  let key: string | undefined;
  return {
    async trusted(model) {
      const s = seen.get(model);
      if (s && Date.now() - s.at < FRESH_MS) return s.key;
      let k: string | undefined;
      try { const v = await check(model); k = v.state === 'verified' ? v.identity?.e2eeKey?.toLowerCase() : undefined; } catch (e: any) { o.log?.(`judge check ${model}: ${e?.message ?? e}`); }
      seen.set(model, { key: k, at: Date.now() });
      return k;
    },
    async ask(model, enclaveKey, reply, envelopes) {
      key ??= providerKey();
      const body = W.requestBody(model, envelopes);
      let r: Response | undefined;
      for (let i = 0; i < 3; i++) {
        r = await f(`${NEAR}/v1/chat/completions`, { method: 'POST', headers: { ...W.requestHeaders(enclaveKey, reply.pub), authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(60_000) });
        if (r.status !== 429 && r.status < 500) break;
        await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
      }
      const answer = await r!.text();
      if (r!.status !== 200) throw new Error(`judge ${model}: ${r!.status}`);
      const id = JSON.parse(answer).id;
      let sig: any = {};
      for (let i = 0; i < 4; i++) {
        await new Promise((s) => setTimeout(s, 1000 * (i + 1)));
        const sr = await f(`${NEAR}/v1/signature/${encodeURIComponent(id)}?model=${encodeURIComponent(model)}&signing_algo=ed25519`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
        if (sr.status === 200) { sig = await sr.json(); break; }
      }
      const s: W.EnclaveSig = { text: String(sig.text ?? ''), signature: String(sig.signature ?? '').replace(/^0x/, ''), signing_key: String(sig.signing_address ?? sig.signing_key ?? '').replace(/^0x/, '').toLowerCase(), algo: sig.signing_algo };
      const signed = W.signedByEnclave(model, enclaveKey, body, answer, s);
      return { answer, sig: s, signed, verdict: signed ? W.verdictOf(answer, reply.secret) : 'no' };
    },
  };
}
