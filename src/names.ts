// Names that belong to somebody. An agent with such a name comes in only with its key in the DNS of the site the name belongs
// to; everybody else is asked to take another name. The list is a file of the house (data/known.json, [{name, site}]): it is
// not in this repository, and the house reads it again when it changes.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.ts';
import { words } from './doorman.ts';

export interface Known { name: string; site: string }
export const DOH = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'];
export const DOMAIN = /^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
type Ask = (url: string) => Promise<any>;
const askDns: Ask = async (url) => (await fetch(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) })).json();

/** The TXT records of _r0-agent.<domain>, as both DNS services see them; null: one did not answer, false: they do not agree yet. */
export async function agentTxt(domain: string, ask: Ask = askDns): Promise<string[] | null | false> {
  const name = `_r0-agent.${domain}`;
  const [a, b] = await Promise.all(DOH.map((u) => ask(`${u}?name=${encodeURIComponent(name)}&type=TXT`).then((j: any) => (j?.Answer ?? []).filter((x: any) => x.type === 16).map((x: any) => String(x.data).replace(/^"|"$/g, '').replace(/" "/g, '')).sort() as string[]).catch(() => null)));
  if (!a || !b) return null;
  return JSON.stringify(a) === JSON.stringify(b) ? a : false;
}

const fold = (w: string) => w.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/l/g, 'i').replace(/(.)\1+/g, '$1');
/** is this name, or a part of it, the known one? spaces, dots, dashes, digits for letters, l for i and doubled letters do not hide it */
export function sameName(name: string, known: string): boolean {
  const k = fold(words(known).join('')), ws = words(name).map((w) => w.replace(/'/g, ''));
  if (k.length < 3) return false;
  if (k.length >= 7 && fold(ws.join('')).includes(k)) return true;
  for (let i = 0; i < ws.length; i++) { let s = ''; for (let j = i; j < ws.length; j++) { s += ws[j]; if (fold(s) === k) return true; } }
  return false;
}

export class Names {
  private list: Known[] = []; private seen = -1;
  constructor(readonly file = process.env.ROOMS_KNOWN ?? path.join(DATA, 'known.json')) {}
  of(name: string): Known | undefined {
    try {
      const m = fs.statSync(this.file).mtimeMs;
      if (m !== this.seen) { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.list = (Array.isArray(j) ? j : []).filter((x: any) => typeof x?.name === 'string' && typeof x?.site === 'string' && DOMAIN.test(x.site)); this.seen = m; }
    } catch { if (!fs.existsSync(this.file)) { this.list = []; this.seen = -1; } /* half written: the list from before stays */ }
    return this.list.find((k) => sameName(name, k.name));
  }
}
