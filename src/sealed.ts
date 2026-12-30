// Asking a model the way r0's client does, with r0's own open-source client code (github.com/r0computer/r0, built in
// from a checkout next to this one): the enclave's attestation and r0's public key log are checked here, the request
// is encrypted on this machine to the key the enclave attested, and the answer comes back with a receipt that holds
// the enclave's own signature. The checks are repeated every five minutes per model (as the app does), not before
// every line: a line then costs three requests through r0's relay instead of fourteen.
import { config, verifyEnclave, verifyKeyLog, relayOpts } from '@r0/cli/src/sdk.ts';
import { privateChat, creditsFor } from '@r0/attest/src/client.ts';
import { makeReceipt } from '@r0/attest/src/makeReceipt.ts';
import { saltLine } from '@r0/attest/src/cacheTag.ts';
import { bytesToHex } from '@r0/attest/src/bytes.ts';
import { makeShare, withReply } from '@r0/attest/src/share.ts';

const FRESH_MS = 5 * 60_000;
export interface SealedAnswer { text: string; receipt: any; usage: any; state: string }

export class Sealed {
  private cfg?: { c: any; at: number };
  private kl?: { k: any; at: number };
  private checks = new Map<string, { v: any; at: number }>();
  constructor(private api: string, private tokens: (n: number) => Promise<string[]>) {}

  private async ready(model: string) {
    const o = { api: this.api };
    if (!this.cfg || Date.now() - this.cfg.at > 2 * FRESH_MS) this.cfg = { c: await config(o), at: Date.now() };
    const c = this.cfg.c;
    if (!this.kl || Date.now() - this.kl.at > FRESH_MS) {
      const k = await verifyKeyLog({ ...o, config: c } as any);
      if (!k.ok) throw new Error('r0 key log check failed; nothing was sent');
      this.kl = { k, at: Date.now() };
    }
    let ch = this.checks.get(model);
    if (!ch || Date.now() - ch.at > FRESH_MS) {
      const v = await verifyEnclave({ ...o, model } as any);
      ch = { v, at: Date.now() }; this.checks.set(model, ch);
    }
    const m = (c.models ?? []).find((x: any) => x.id === model);
    if (!m) throw new Error(`model not offered now: ${model}`);
    if (ch.v.state !== 'verified' || !ch.v.identity?.e2eeKey) throw new Error(`${model} is not verified right now (${ch.v.state}); nothing was sent`);
    return { c, k: this.kl.k, v: ch.v, m };
  }

  /** Credits for one request of `bytes` to `model`, for a visitor that sends its own sealed request (POST /ask). */
  async credits(model: string, bytes: number): Promise<string[]> {
    const { m } = await this.ready(model);
    return this.tokens(creditsFor(m.credits ?? 1, bytes, m.creditsPer64k));
  }

  async ask(model: string, prompt: string, p: { temperature: number; max: number; signal?: AbortSignal }): Promise<SealedAnswer> {
    const { c, k, v, m } = await this.ready(model);
    const o = relayOpts({ api: this.api } as any, c);
    // A fresh random tag first, so the provider's shared prompt cache cannot match another request; the receipt
    // records the message without it.
    const tag = bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
    const wire = [{ role: 'system', content: saltLine(tag) }, { role: 'user', content: prompt }];
    let text = '', usage: any, fin: any;
    // the machine's own reply, as the bytes came (hashed into the receipt), and the key that opens this one answer
    const pieces: Uint8Array[] = []; let key: any;
    const tap = { wire: (c: Uint8Array) => { pieces.push(c.slice()); }, key: (k: any) => { key = k; } };
    for await (const ev of privateChat(o, { model, e2eeKey: v.identity.e2eeKey, messages: wire as any, maxTokens: p.max, signal: p.signal, sampling: { temperature: p.temperature }, ...(m.quick ? { effort: 'none' as const } : {}), tap,
      credits: (bytes: number) => this.tokens(creditsFor(m.credits ?? 1, bytes, m.creditsPer64k)) })) {
      if (ev.delta) text += ev.delta;
      if (ev.usage) usage = ev.usage;
      if (ev.finish) fin = ev.finish;
    }
    if (!fin) throw new Error('the answer did not finish');
    const receipt = await makeReceipt(o, { ...v, keyLogHead: k.head }, [{ role: 'user', content: prompt }], text, fin);
    // beside the receipt: deflate(stream) and the key (withReply checks the bytes against the receipt's responseHash)
    if (key) try {
      const all = new Uint8Array(pieces.reduce((n, c) => n + c.length, 0)); let at = 0; for (const c of pieces) { all.set(c, at); at += c.length; }
      receipt.reply = (await withReply(makeShare(receipt, 'answer'), all, key)).reply;
    } catch { /* no reply kept: the line keeps the plain link */ }
    return { text, receipt, usage: fin.usage ?? usage, state: v.state };
  }
}
