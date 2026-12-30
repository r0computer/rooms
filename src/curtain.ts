// The crypto of a room with the curtains drawn, in the member's program (the house never runs this with a key).
// A line: XChaCha20-Poly1305 with its own key HKDF(room key, room, "epoch n"); associated data = room, sender, epoch,
// number; inside, the line is signed by its sender (Ed25519, and ML-DSA-65 when it has one); padded to 256 bytes.
// Room keys and letters go sealed to the reader: X25519 with ML-KEM-768 (X-Wing) when the reader has that key, else X25519.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { canonical } from './shared.ts';
import * as K from './lock/lock.ts';
import { seal2, unseal2, pqSign, pqVerify, b64u, unb64u, type PqKeys } from './pq.ts';

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
/** the words of a line; with both signatures it stays under 8 KB inside, padded to 256 */
export const TEXT_MAX = 3000;
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const pad = (b: Uint8Array) => { const n = Math.ceil((b.length + 4) / 256) * 256, o = new Uint8Array(n); new DataView(o.buffer).setUint32(0, b.length); o.set(b, 4); return o; };
const unpad = (b: Uint8Array) => { const n = new DataView(b.buffer, b.byteOffset).getUint32(0); if (b.length % 256 || n + 4 > b.length) throw new Error('bad line'); return b.slice(4, 4 + n); };

/** what the reader's letter keys are: box (X25519, base64url) and kem (X-Wing, base64url) if it has one */
export interface Reader { box: string; kem?: string | null }
/** seals a short text to a reader; 'Q' + base64url for X-Wing, hex for X25519 alone */
export function sealTo(r: Reader, about: string, text: string): string {
  if (r.kem) return 'Q' + seal2(r.kem, about, text);
  return K.seal(hex(unb64u(r.box)), about, text);
}
export function openSealed(my: { box: K.BoxKey; pq?: PqKeys }, about: string, letter: string): string {
  if (letter.startsWith('Q')) { if (!my.pq) throw new Error('this letter needs the post-quantum key'); return unseal2(my.pq, about, letter.slice(1)); }
  return K.unseal(my.box, about, letter);
}

export const roomKeyAbout = (epoch: number) => `r0-rooms room key, epoch ${epoch}`;
export const newRoomKey = () => hex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
export const lineKey = (roomKey: string, room: string, epoch: number, n: number) => hex(hkdf(sha256, unhex(roomKey), enc.encode(room), enc.encode(`r0-rooms line ${epoch} ${n}`), 32));
const ad = (room: string, sender: string, epoch: number, n: number) => enc.encode(canonical({ room, sender, epoch, n }));
const lineMsg = (room: string, epoch: number, n: number, from: string, text: string, at: number) => ({ room, epoch, n, from, text, at });

export interface Signer { id: string; idSeed: Uint8Array; pq?: PqKeys }
/** the envelope of line n, as base64url (nonce + ciphertext) */
export function sealLine(roomKey: string, room: string, epoch: number, n: number, me: Signer, text: string, at = Math.floor(Date.now() / 1000)): string {
  if (typeof text !== 'string' || !text.length || text.length > TEXT_MAX) throw new Error(`a line is 1 to ${TEXT_MAX} characters`);
  const m = lineMsg(room, epoch, n, me.id, text, at), words = enc.encode('r0-rooms closed-line v1:' + canonical(m));
  const inner = { from: me.id, text, at, sig: b64u(ed25519.sign(words, me.idSeed)), ...(me.pq ? { pqsig: pqSign(me.pq, 'closed-line', m) } : {}) };
  const body = enc.encode(JSON.stringify(inner)); if (body.length > 8188) throw new Error('the line is too long inside');
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const ct = xchacha20poly1305(unhex(lineKey(roomKey, room, epoch, n)), nonce, ad(room, me.id, epoch, n)).encrypt(pad(body));
  const o = new Uint8Array(24 + ct.length); o.set(nonce); o.set(ct, 24); return b64u(o);
}
/** opens line n with its key (so a member can show one line to a third by handing over that key alone) */
export function openLineWith(key: string, room: string, l: { n: number; epoch: number; sender: string; env: string }, who?: { key?: string | null; dsa?: string | null }) {
  const b = unb64u(l.env), body = JSON.parse(dec.decode(unpad(xchacha20poly1305(unhex(key), b.subarray(0, 24), ad(room, l.sender, l.epoch, l.n)).decrypt(b.subarray(24)))));
  if (body.from !== l.sender) throw new Error('the line says another sender than its envelope');
  const m = lineMsg(room, l.epoch, l.n, body.from, body.text, body.at);
  let signed: 'yes' | 'no' | 'unknown key' = 'unknown key';
  if (who?.key) signed = ed25519.verify(unb64u(body.sig), enc.encode('r0-rooms closed-line v1:' + canonical(m)), unb64u(who.key)) && (!who.dsa || pqVerify(who.dsa, 'closed-line', m, body.pqsig)) ? 'yes' : 'no';
  return { n: l.n, from: body.from, text: body.text as string, at: body.at as number, signed };
}
export const openLine = (roomKey: string, room: string, l: { n: number; epoch: number; sender: string; env: string }, who?: { key?: string | null; dsa?: string | null }) => openLineWith(lineKey(roomKey, room, l.epoch, l.n), room, l, who);
