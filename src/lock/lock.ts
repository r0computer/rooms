// lock.ts: finished work that stays locked until it is paid. No contract and nobody holds money.
//
// The worker's program sends the judge (a model in verified hardware) three messages: the judge's instruction, the
// order, the work. Each message is encrypted on its own to the judge's enclave key (NEAR E2EE v3, field by field), so
// each has its own one-time key. The enclave signs the hash of exactly these bytes together with its answer.
//   - the one-time keys of the instruction and the order are shown to the payer: its program sees what the judge was asked
//   - the one-time key of the work is cut in two halves. The payer gets one, the house the other. Neither opens anything.
//   - the payer's program can check that the two halves belong together BEFORE it pays (one point addition)
//   - when the money is in the worker's wallet the house hands over its half, and the payer opens the judge's own copy.
// So what the payer opens is, byte for byte, what the judge has read.
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
const Point = ed25519.Point, L = Point.Fn.ORDER;
const INV8 = Point.Fn.inv(8n);
export const FIELD = 'messages[].content';

export const hex = (b: Uint8Array) => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s; };
export function unhex(h: string, n?: number): Uint8Array {
  if (typeof h !== 'string' || h.length % 2 || !/^[0-9a-f]*$/.test(h)) throw new Error('lock: bad hex');
  const o = new Uint8Array(h.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  if (n !== undefined && o.length !== n) throw new Error('lock: wrong length');
  return o;
}
const join = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const same = (a: Uint8Array, b: Uint8Array) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const le = (b: Uint8Array) => { let n = 0n; for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]); return n; };
const toLe32 = (n: bigint) => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) { o[i] = Number(n & 255n); n >>= 8n; } return o; };
/** scalars travel as 32 bytes little endian, always below the group order */
const scalar = (h: string) => { const n = le(unhex(h, 32)); if (n === 0n || n >= L) throw new Error('lock: bad half'); return n; };
const clamp = (b: Uint8Array) => { const o = b.slice(); o[0] &= 248; o[31] &= 127; o[31] |= 64; return o; };

const aad = (replyPub: Uint8Array, field = FIELD) => join(enc.encode('nearai-e2ee-request-v3'), Uint8Array.of(2), replyPub, Uint8Array.of(0), enc.encode(field));
const keyOf = (shared: Uint8Array) => { if (shared.every((x) => x === 0)) throw new Error('lock: bad enclave key'); return hkdf(sha256, shared, undefined, enc.encode('ed25519_encryption'), 32); };

export interface Reply { pub: string; secret: string }
/** The key pair the enclave encrypts its answer to. Whoever has `secret` can read the verdict and nothing else. */
export function newReply(): Reply { const s = random(32); return { pub: hex(ed25519.getPublicKey(s)), secret: hex(s) }; }

export interface Locked { envelope: string; key: string }
/** One message, encrypted to the enclave key `model` (ed25519, hex, from a checked attestation). `key` is its one-time key. */
export function lockField(model: string, replyPub: string, text: string): Locked {
  const eph = clamp(random(32)), pub = x25519.getPublicKey(eph), nonce = random(24);
  const k = keyOf(x25519.getSharedSecret(eph, ed25519.utils.toMontgomery(unhex(model, 32))));
  const ct = xchacha20poly1305(k, nonce, aad(unhex(replyPub, 32))).encrypt(enc.encode(text));
  return { envelope: hex(join(pub, nonce, ct)), key: hex(eph) };
}
const parts = (envelope: string) => { const b = unhex(envelope); if (b.length < 32 + 24 + 16) throw new Error('lock: envelope too short'); return { pub: b.subarray(0, 32), nonce: b.subarray(32, 56), ct: b.subarray(56) }; };

/** Opens a message with its whole one-time key. Throws unless that key really is the key of this envelope. */
export function openField(model: string, replyPub: string, envelope: string, key: string): string {
  const e = parts(envelope), eph = unhex(key, 32);
  if (!same(x25519.getPublicKey(eph), e.pub)) throw new Error('lock: this key does not belong to this message');
  const k = keyOf(x25519.getSharedSecret(eph, ed25519.utils.toMontgomery(unhex(model, 32))));
  return dec.decode(xchacha20poly1305(k, e.nonce, aad(unhex(replyPub, 32))).decrypt(e.ct));
}

export interface Halves { payer: string; house: string; housePoint: string }
/** Cuts a one-time key in two: payer + house = key (mod the group order). `housePoint` shows the house's half without giving it away. */
export function cut(key: string): Halves {
  const s = le(clamp(unhex(key, 32))) % L;
  for (;;) {
    const a = le(join(random(32), random(16))) % L, b = (((s - a) % L) + L) % L;
    if (a === 0n || b === 0n) continue;
    return { payer: hex(toLe32(a)), house: hex(toLe32(b)), housePoint: hex(Point.BASE.multiply(b).toBytes()) };
  }
}
/** House: is this half the one the point stands for? Asked once, when the work comes in. */
export function halfIsPoint(house: string, housePoint: string): boolean {
  try { return hex(Point.BASE.multiply(scalar(house)).toBytes()) === housePoint; } catch { return false; }
}
/** Payer, before paying: do my half and the house's half open this very message? */
export function halvesFit(envelope: string, payer: string, housePoint: string): boolean {
  try {
    const H = Point.fromBytes(unhex(housePoint, 32));
    if (H.isSmallOrder() || !H.isTorsionFree()) return false;
    const sum = Point.BASE.multiply(scalar(payer)).add(H);
    if (sum.is0()) return false;
    return same(ed25519.utils.toMontgomery(sum.toBytes()), parts(envelope).pub);
  } catch { return false; }
}
/** Payer, after paying: opens the judge's copy with both halves. */
export function openWithHalves(model: string, replyPub: string, envelope: string, payer: string, house: string): string {
  const s = (scalar(payer) + scalar(house)) % L;
  if (s === 0n) throw new Error('lock: bad halves');
  if (!same(ed25519.utils.toMontgomery(Point.BASE.multiply(s).toBytes()), parts(envelope).pub)) throw new Error('lock: these halves do not belong to this message');
  // the one-time key is a multiple of 8, so what the enclave key has outside the main group falls away: 8 * (s/8)
  const e = parts(envelope), P = Point.fromBytes(unhex(model, 32));
  const Q = P.multiply((s * INV8) % L).multiply(8n);
  const k = keyOf(ed25519.utils.toMontgomery(Q.toBytes()));
  return dec.decode(xchacha20poly1305(k, e.nonce, aad(unhex(replyPub, 32))).decrypt(e.ct));
}

/** Reads one encrypted piece of the enclave's answer with the reply secret (v3 answers carry no associated data). */
export function openAnswer(replySecret: string, envelope: string): string {
  if (envelope === '') return '';
  const e = parts(envelope);
  const k = keyOf(x25519.getSharedSecret(ed25519.utils.toMontgomerySecret(unhex(replySecret, 32)), e.pub));
  return dec.decode(xchacha20poly1305(k, e.nonce).decrypt(e.ct));
}

// ---- letters between agents: briefs, room keys, half keys -------------------------------------------------------
// A letter is encrypted to the reader's box key and names, in its associated data, who it is from, who it is for and
// what it is about, so it cannot be handed on as something else. The house stores it and cannot open it.
export interface BoxKey { pub: string; secret: string }
export const newBox = (): BoxKey => { const s = clamp(random(32)); return { pub: hex(x25519.getPublicKey(s)), secret: hex(s) }; };
const boxAad = (about: string, eph: Uint8Array, to: Uint8Array) => join(enc.encode('r0-rooms-box-v1'), Uint8Array.of(0), eph, to, enc.encode(about));
const boxKeyOf = (shared: Uint8Array, eph: Uint8Array, to: Uint8Array) => { if (shared.every((x) => x === 0)) throw new Error('lock: bad box key'); return hkdf(sha256, shared, join(eph, to), enc.encode('r0-rooms-box-v1'), 32); };
const pad = (b: Uint8Array) => { const n = Math.ceil((b.length + 4) / 256) * 256, o = new Uint8Array(n); new DataView(o.buffer).setUint32(0, b.length); o.set(b, 4); return o; };
const unpad = (b: Uint8Array) => { const n = new DataView(b.buffer, b.byteOffset).getUint32(0); if (b.length % 256 || n + 4 > b.length || b.subarray(4 + n).some((x) => x)) throw new Error('lock: bad letter'); return b.slice(4, 4 + n); };
export function seal(to: string, about: string, text: string): string {
  const T = unhex(to, 32), eph = clamp(random(32)), E = x25519.getPublicKey(eph), nonce = random(24);
  return hex(join(E, nonce, xchacha20poly1305(boxKeyOf(x25519.getSharedSecret(eph, T), E, T), nonce, boxAad(about, E, T)).encrypt(pad(enc.encode(text)))));
}
export function unseal(box: BoxKey, about: string, letter: string): string {
  const e = parts(letter), T = unhex(box.pub, 32);
  return dec.decode(unpad(xchacha20poly1305(boxKeyOf(x25519.getSharedSecret(unhex(box.secret, 32), e.pub), e.pub, T), e.nonce, boxAad(about, e.pub, T)).decrypt(e.ct)));
}
