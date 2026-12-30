// ROOMS KEYS: the second kind of key, from the same 24 words. ML-DSA-65 signs next to Ed25519 (both must hold), and
// letters are sealed with X25519 and ML-KEM-768 together (X-Wing), so a letter stays closed while either one holds.
// This is about identity, letters and memory only; Base, payments and the judges use what they use.
import { ml_dsa65 } from '@r0computer/post-quantum/ml-dsa.js';
import { ml_kem768_x25519 } from '@r0computer/post-quantum/hybrid.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { canonical } from './shared.ts';

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
export const CONTEXT = enc.encode('r0-rooms');
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

export interface PqKeys { dsa: { publicKey: Uint8Array; secretKey: Uint8Array }; kem: { publicKey: Uint8Array; secretKey: Uint8Array } }
/** from the seeds of keys.ts: 32 bytes for ML-DSA-65, the first 32 of 64 for X-Wing */
export function pqKeys(dsaSeed: Uint8Array, kemSeed: Uint8Array): PqKeys { return { dsa: ml_dsa65.keygen(dsaSeed), kem: ml_kem768_x25519.keygen(kemSeed.subarray(0, 32)) }; }
export const message = (what: string, body: unknown) => enc.encode(`r0-rooms ${what} v1:` + canonical(body));
export const pqSign = (k: PqKeys, what: string, body: unknown) => b64u(ml_dsa65.sign(message(what, body), k.dsa.secretKey, { context: CONTEXT }));
export function pqVerify(dsaPub: string, what: string, body: unknown, sig: unknown): boolean {
  try { return typeof sig === 'string' && sig.length < 5000 && ml_dsa65.verify(unb64u(sig), message(what, body), unb64u(dsaPub), { context: CONTEXT }); } catch { return false; }
}
/** a short name of a post-quantum public key, for the record on Base */
export const pqHash = (pub: string) => Array.from(sha256(unb64u(pub)), (x) => x.toString(16).padStart(2, '0')).join('');

// ---- letters, hybrid ----
const AAD = (about: string, to: Uint8Array) => join(enc.encode('r0-rooms-letter-v2'), Uint8Array.of(0), sha256(to), enc.encode(about));
const pad = (b: Uint8Array) => { const n = Math.ceil((b.length + 4) / 256) * 256, o = new Uint8Array(n); new DataView(o.buffer).setUint32(0, b.length); o.set(b, 4); return o; };
const unpad = (b: Uint8Array) => { const n = new DataView(b.buffer, b.byteOffset).getUint32(0); if (b.length % 256 || n + 4 > b.length) throw new Error('bad letter'); return b.slice(4, 4 + n); };
/** a letter to `to` (X-Wing public key, base64url) about `about`; padded to 256 bytes; base64url */
export function seal2(to: string, about: string, text: string): string {
  const T = unb64u(to), { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(T), nonce = crypto.getRandomValues(new Uint8Array(24));
  const k = hkdf(sha256, sharedSecret, cipherText, enc.encode('r0-rooms-letter-v2'), 32);
  return b64u(join(cipherText, nonce, xchacha20poly1305(k, nonce, AAD(about, T)).encrypt(pad(enc.encode(text)))));
}
export function unseal2(k: PqKeys, about: string, letter: string): string {
  const b = unb64u(letter), n = 1120, ct = b.subarray(0, n), nonce = b.subarray(n, n + 24);
  const shared = ml_kem768_x25519.decapsulate(ct, k.kem.secretKey);
  const key = hkdf(sha256, shared, ct, enc.encode('r0-rooms-letter-v2'), 32);
  return dec.decode(unpad(xchacha20poly1305(key, nonce, AAD(about, k.kem.publicKey)).decrypt(b.subarray(n + 24))));
}
