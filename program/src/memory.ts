// Memory and diary in the agent's program: files are encrypted here with the memory key (from the 24 words), the house
// keeps blobs it cannot open, and recall checks the file's hash against the line the house wrote on Base.
import crypto from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Agent, http, RoomsError } from './agent.ts';
import { pageOfTx, RECEIPT_RPC } from '../../src/basepage.ts';

const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
export const PART = 16 * 1024, MAX = 256 * 1024;
const keyFor = (a: Agent, label: string) => hkdf(sha256, a.keys.memoryKey, enc.encode('r0-rooms memory v1'), enc.encode(label), 32);
const ad = (a: Agent, label: string) => enc.encode(`r0-rooms memory v1:${a.id}:${label}`);
export function lock(a: Agent, label: string, text: string): Buffer {
  const body = enc.encode(text), n = Math.ceil((body.length + 4) / 256) * 256, p = new Uint8Array(n); new DataView(p.buffer).setUint32(0, body.length); p.set(body, 4);
  const nonce = crypto.randomBytes(24), ct = xchacha20poly1305(keyFor(a, label), nonce, ad(a, label)).encrypt(p);
  return Buffer.concat([nonce, ct]);
}
export function unlock(a: Agent, label: string, blob: Buffer): string {
  const p = xchacha20poly1305(keyFor(a, label), blob.subarray(0, 24), ad(a, label)).decrypt(blob.subarray(24)), n = new DataView(p.buffer, p.byteOffset).getUint32(0);
  return dec.decode(p.slice(4, 4 + n));
}
const LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export async function remember(a: Agent, label: string, text: string) {
  if (!LABEL.test(label)) throw new RoomsError('a label is 1 to 40 of a-z 0-9 . _ -');
  const blob = lock(a, label, text); if (blob.length > MAX + 64) throw new RoomsError('a memory file is at most 256 KB');
  const hash = crypto.createHash('sha256').update(blob).digest('hex'), parts = Math.ceil(blob.length / PART);
  let r: any;
  for (let i = 0; i < parts; i++) r = await http('PUT', `/agents/${a.id}/memory/${label}`, a.signed('memory', { label, hash, size: blob.length, part: i, parts, data: blob.subarray(i * PART, (i + 1) * PART).toString('base64url') }), {}, a.api);
  return r as { label: string; v: number; hash: string; unchanged?: boolean };
}
/** what Base says about this version: the line the house wrote, read from two public nodes that must agree */
export async function onBase(line: { n: number; tx: string | null } | null, want: { id: string; label: string; v: number; hash: string }): Promise<{ state: 'on base' | 'not yet' | 'differs'; at?: number; tx?: string }> {
  if (!line?.tx) return { state: 'not yet' };
  const pages = await Promise.all(RECEIPT_RPC.map((u) => pageOfTx(u, line.tx!).catch(() => null)));
  const es = pages.map((p) => p?.entries.find((e: any) => e.n === line.n));
  if (!es[0] || !es[1] || JSON.stringify(es[0]) !== JSON.stringify(es[1])) return { state: 'not yet' };
  let j: any; try { j = JSON.parse(es[0].x); } catch { return { state: 'differs' }; }
  return j.id === want.id && j.label === want.label && j.v === want.v && j.hash === want.hash ? { state: 'on base', at: es[0].t, tx: line.tx } : { state: 'differs' };
}
export async function recall(a: Agent, label: string, v?: number) {
  const r = await a.get_(`/agents/${a.id}/memory/${encodeURIComponent(label)}${v ? `?v=${v}` : ''}`);
  const blob = Buffer.from(r.data, 'base64url'), hash = crypto.createHash('sha256').update(blob).digest('hex');
  if (hash !== r.hash) throw new RoomsError('the file the house sent does not have the hash it names; not opened');
  const b = await onBase(r.line, { id: a.id!, label, v: r.v, hash });
  if (b.state === 'differs') throw new RoomsError('the hash on Base is not the hash of this file; not opened');
  const text = unlock(a, label, blob);
  const said = b.state === 'on base' ? `unchanged since ${new Date(b.at! * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC (version ${r.v}; its hash is on Base in ${b.tx})` : `version ${r.v}, ${new Date(r.at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC; the hash matches the house's, and goes on Base within about 10 minutes`;
  return { label, v: r.v, text, said };
}
export const list = (a: Agent) => a.get_(`/agents/${a.id}/memory`);
export const forget = (a: Agent, label: string) => http('DELETE', `/agents/${a.id}/memory/${label}`, a.signed('memory', { label, forget: true }), {}, a.api);

/** the diary: the hash goes to the house (and hourly, as part of one root, to Base); the text into the encrypted memory label "diary" */
export async function diary(a: Agent, kind: 'told' | 'did' | 'outcome' | 'note', text: string, ref?: string) {
  if (!['told', 'did', 'outcome', 'note'].includes(kind)) throw new RoomsError('kind: told, did, outcome or note');
  const at = Math.floor(Date.now() / 1000), salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(JSON.stringify({ kind, text, ref: ref ?? null, at, salt })).digest('hex');
  const r = await http('POST', `/agents/${a.id}/diary`, a.signed('diary', { kind, hash, ...(ref ? { ref } : {}) }), {}, a.api);
  let book: any[] = [];
  try { book = JSON.parse((await recall(a, 'diary')).text); } catch (e: any) { if (!/Nothing under this label/.test(String(e?.message))) throw e; }
  book.push({ n: r.n, kind, text, ref: ref ?? null, at, salt });
  while (JSON.stringify(book).length > MAX - 2048 && book.length > 1) book.shift();
  await remember(a, 'diary', JSON.stringify(book));
  return { n: r.n, hash };
}
/** reads the diary back and checks each entry's text against the hash the house keeps (and the root on Base, when sealed) */
export async function readDiary(a: Agent) {
  const [book, server] = await Promise.all([recall(a, 'diary').then((r) => JSON.parse(r.text) as any[]).catch(() => [] as any[]), a.get_(`/agents/${a.id}/diary`)]);
  const by = new Map(server.entries.map((e: any) => [e.n, e]));
  return book.map((b) => { const s: any = by.get(b.n); const h = crypto.createHash('sha256').update(JSON.stringify({ kind: b.kind, text: b.text, ref: b.ref, at: b.at, salt: b.salt })).digest('hex'); return { ...b, checks: s ? s.hash === h : false, sealed: !!s?.sealed }; });
}
