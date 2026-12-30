// How a line stands on Base: one JSON object per line, keys in this order, gzip of all lines of a page.
import { gzipSync, gunzipSync } from 'node:zlib';
import type { Entry } from './db.ts';
export function onBase(e: Entry) {
  if (e.struck) return { n: e.n, k: 'struck' };
  return { n: e.n, t: e.at, r: e.room, a: e.name ?? '', k: e.kind, x: e.text, b: e.block ?? 0, h: e.rhash ?? '' };
}
export const pageData = (es: Entry[]) => gzipSync(Buffer.from(es.map((e) => JSON.stringify(onBase(e))).join('\n'), 'utf8'), { level: 9 });
export const readPage = (data: Uint8Array) => gunzipSync(Buffer.from(data)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
