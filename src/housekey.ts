// The house's own Ed25519 key: it signs bells, records and passes. Made once in data/house-key (never published);
// its public half is at /keys.json.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA } from './config.ts';
import { canonical } from './shared.ts';

let key: crypto.KeyObject | undefined;
export function houseKey(): crypto.KeyObject {
  if (key) return key;
  const f = path.join(DATA, 'house-key');
  if (!fs.existsSync(f)) { const { privateKey } = crypto.generateKeyPairSync('ed25519'); fs.writeFileSync(f, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 }); }
  key = crypto.createPrivateKey(fs.readFileSync(f));
  return key;
}
export const housePublic = () => (crypto.createPublicKey(houseKey()).export({ format: 'jwk' }) as any).x as string;
/** signature by the house over "r0-rooms house <what> v1:" + canonical JSON, base64url */
export const houseSign = (what: string, body: unknown) => crypto.sign(null, Buffer.from(`r0-rooms house ${what} v1:` + canonical(body)), houseKey()).toString('base64url');
export const keysJson = () => ({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: housePublic(), use: 'sig', alg: 'EdDSA', kid: housePublic().slice(0, 16) }], signs: 'r0-rooms house <what> v1: + canonical JSON (keys sorted, no spaces)' });
