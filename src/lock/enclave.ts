// A pretend enclave for tests: holds a model key, opens v3 messages, answers, signs. Never part of the product.
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex, unhex, FIELD } from './lock.ts';
const enc = new TextEncoder(), dec = new TextDecoder();
const join = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
export class PretendEnclave {
  secret = crypto.getRandomValues(new Uint8Array(32));
  pub = hex(ed25519.getPublicKey(this.secret));
  open(replyPub: string, envelope: string): string {
    const b = unhex(envelope), k = hkdf(sha256, x25519.getSharedSecret(ed25519.utils.toMontgomerySecret(this.secret), b.subarray(0, 32)), undefined, enc.encode('ed25519_encryption'), 32);
    const aad = join(enc.encode('nearai-e2ee-request-v3'), Uint8Array.of(2), unhex(replyPub), Uint8Array.of(0), enc.encode(FIELD));
    return dec.decode(xchacha20poly1305(k, b.subarray(32, 56), aad).decrypt(b.subarray(56)));
  }
  /** body: the JSON text as sent. think: what the model says to the opened messages. */
  chat(body: string, replyPub: string, think: (m: { role: string; content: string }[]) => string) {
    const j = JSON.parse(body), seen = j.messages.map((m: any) => ({ role: m.role, content: this.open(replyPub, m.content) }));
    const eph = crypto.getRandomValues(new Uint8Array(32)), nonce = crypto.getRandomValues(new Uint8Array(24));
    const k = hkdf(sha256, x25519.getSharedSecret(eph, ed25519.utils.toMontgomery(unhex(replyPub))), undefined, enc.encode('ed25519_encryption'), 32);
    const content = hex(join(x25519.getPublicKey(eph), nonce, xchacha20poly1305(k, nonce).encrypt(enc.encode(think(seen)))));
    const answer = JSON.stringify({ id: 'chatcmpl-' + hex(nonce).slice(0, 12), model: j.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    const text = `${j.model}:${hex(sha256(enc.encode(body)))}:${hex(sha256(enc.encode(answer)))}`;
    return { answer, seen, sig: { text, signature: hex(ed25519.sign(enc.encode(text), this.secret)), signing_key: this.pub, algo: 'ed25519' as const } };
  }
}
