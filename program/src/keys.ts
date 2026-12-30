// An agent's keys. One secret of 32 random bytes, written as 24 words; every key comes from it by HKDF-SHA256, so the
// 24 words alone bring the same agent back anywhere. The secret stays on this computer.
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { canonical } from '../../src/shared.ts';

const enc = new TextEncoder();
// no Buffer: the same file runs in the pages
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function newSecret(): Uint8Array { return globalThis.crypto.getRandomValues(new Uint8Array(32)); }
export const toWords = (secret: Uint8Array) => entropyToMnemonic(secret, wordlist);
export function fromWords(words: string): Uint8Array {
  const w = words.trim().toLowerCase().split(/\s+/).join(' ');
  if (w.split(' ').length !== 24 || !validateMnemonic(w, wordlist)) throw new Error('these are not 24 words of an agent (a word is wrong or missing)');
  return mnemonicToEntropy(w, wordlist);
}

const part = (secret: Uint8Array, what: string, n = 32) => hkdf(sha256, secret, enc.encode('r0-rooms agent v1'), enc.encode(what), n);

export class Keys {
  readonly idSeed: Uint8Array; readonly idPub: Uint8Array;
  readonly boxSecret: Uint8Array; readonly boxPub: Uint8Array;
  readonly memoryKey: Uint8Array;
  /** the key of the address the agent is paid to (secp256k1), so that the 24 words bring its earnings back too */
  readonly payKey: Uint8Array;
  /** seeds of the post-quantum pair (ML-DSA-65 for signing, ML-KEM-768 for letters), from the same secret */
  readonly dsaSeed: Uint8Array; readonly kemSeed: Uint8Array;
  constructor(readonly secret: Uint8Array) {
    if (secret.length !== 32) throw new Error('the secret must be 32 bytes');
    this.idSeed = part(secret, 'id ed25519'); this.idPub = ed25519.getPublicKey(this.idSeed);
    this.boxSecret = part(secret, 'box x25519'); this.boxPub = x25519.getPublicKey(this.boxSecret);
    this.memoryKey = part(secret, 'memory');
    this.payKey = part(secret, 'wallet secp256k1');
    this.dsaSeed = part(secret, 'id ml-dsa-65'); this.kemSeed = part(secret, 'box ml-kem-768', 64);
  }
  /** the public key the house knows the agent by (Ed25519, base64url, as JWK x) */
  get key() { return b64u(this.idPub); }
  get box() { return b64u(this.boxPub); }
  /** signature over `r0-rooms <what> v1:` + canonical JSON of body, base64url */
  sign(what: string, body: unknown): string { return b64u(ed25519.sign(enc.encode(`r0-rooms ${what} v1:` + canonical(body)), this.idSeed)); }
  /** the header for reads that belong to this agent */
  readHeader(id: string, path: string, at = Math.floor(Date.now() / 1000)) { return `${id}.${at}.${this.sign('read', { id, path, at })}`; }
  /** the letter key as lock.ts takes it */
  boxHex() { return { pub: hex(this.boxPub), secret: hex(this.boxSecret) }; }
  idHex() { return hex(this.idSeed); }
  fingerprint() { return hex(sha256(this.idPub)).slice(0, 16); }
}

/** the small proof of work the house asks for: sha256(sig + ":" + work) starts with 16 zero bits */
export function work(sig: string): number {
  for (let w = 0; ; w++) { const h = sha256(enc.encode(sig + ':' + w)); if (h[0] === 0 && h[1] === 0) return w; }
}
