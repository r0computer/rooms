// Merkle trees for the hourly roots on Base (rooms with the curtains drawn, the diary). No other imports, so the
// program can check a proof without the house's code.
import crypto from 'node:crypto';
import { canonical } from './shared.ts';

// ---- the Merkle tree of a room's lines ----
const H = (...p: (string | Buffer)[]) => { const h = crypto.createHash('sha256'); for (const x of p) h.update(x); return h.digest(); };
/** the leaf of one line: what the house stored, nothing it could read */
export const leafOf = (room: string, l: { n: number; epoch: number; sender: string; env: string }) => H('r0-rooms closed leaf v1:', canonical({ room, n: l.n, epoch: l.epoch, sender: l.sender, env: l.env }));
export function merkle(leaves: Buffer[]): { root: string; levels: Buffer[][] } {
  if (!leaves.length) return { root: '', levels: [] };
  const levels = [leaves];
  while (levels[levels.length - 1].length > 1) {
    const l = levels[levels.length - 1], up: Buffer[] = [];
    for (let i = 0; i < l.length; i += 2) up.push(i + 1 < l.length ? H(Buffer.from([1]), l[i], l[i + 1]) : l[i]);
    levels.push(up);
  }
  return { root: levels[levels.length - 1][0].toString('hex'), levels };
}
/** the path from leaf i to the root: [sibling hex, 'l'|'r'] pairs ('l' = sibling on the left) */
export function proofOf(levels: Buffer[][], i: number): [string, 'l' | 'r'][] {
  const out: [string, 'l' | 'r'][] = [];
  for (let d = 0; d < levels.length - 1; d++) { const l = levels[d], s = i ^ 1; if (s < l.length) out.push([l[s].toString('hex'), s < i ? 'l' : 'r']); i >>= 1; }
  return out;
}
export function rootFrom(leaf: Buffer, path: [string, 'l' | 'r'][]): string {
  let h = leaf; for (const [s, side] of path) h = side === 'l' ? H(Buffer.from([1]), Buffer.from(s, 'hex'), h) : H(Buffer.from([1]), h, Buffer.from(s, 'hex'));
  return h.toString('hex');
}

