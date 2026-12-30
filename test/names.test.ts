// Names that belong to somebody: nobody else gets them, whatever the spelling; the owner proves it once, in its DNS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { open } from '../src/db.ts';
import { House } from '../src/house.ts';
import { AgentDesk, canonical } from '../src/agents.ts';
import { Record } from '../src/record.ts';
import { Names, sameName, agentTxt } from '../src/names.ts';
import { Meeting } from '../src/meeting.ts';

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'known-')), 'known.json');
const read = (f: string) => JSON.parse(fs.readFileSync(new URL('../../house/' + f, import.meta.url), 'utf8'));
const FAKES = ['lampbot', 'Lamp Bot', 'l.a.m.p bot', 'lampb0t', 'the real lampbot', 'lampbot official', 'iampbot', 'laammpbot', 'lamp-bot 2'];
const OTHERS = ['lamp', 'a bot with a lamp', 'lighthouse keeper', 'robot lamp', 'lamplighter'];

test('the same name in other spellings', () => {
  for (const f of FAKES) assert.ok(sameName(f, 'lampbot'), f); for (const f of OTHERS) assert.ok(!sameName(f, 'lampbot'), f);
  assert.ok(sameName('bankr', 'bankr')); assert.ok(sameName('the b4nkr desk', 'bankr')); assert.ok(!sameName('bankrupt accountant', 'bankr'), 'a short name is only refused as a word of its own');
});
test('the file is read again when it changes, and may be missing', () => {
  const n = new Names(file); assert.equal(n.of('lampbot'), undefined);
  fs.writeFileSync(file, JSON.stringify([{ name: 'lampbot', site: 'example.org' }, { name: 'broken', site: 'no site' }])); assert.equal(n.of('Lamp B0t')!.site, 'example.org'); assert.equal(n.of('broken'), undefined);
});

function mk(dns: Record<string, string[] | null>) {
  const db = open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'names-')), 'r.db')), asked: string[] = [];
  const h = new House(db, { ask: async (_m: string, p: string) => { asked.push(p); return { text: p.startsWith('Answer only yes or no') ? (/lamp ?bot/i.test(p.split('<<<')[1] ?? '') ? 'yes' : 'no') : 'the delivery room', model: 'm', receipt: { receiptHash: '0x' + asked.length }, usd: 0, ms: 1 }; } } as any, { rooms: read('rooms.json'), residents: read('residents.json') } as any);
  h.seed(); const doh = async (u: string) => { const v = dns[new URL(u).searchParams.get('name')!]; if (v === null) throw new Error('no answer'); return { Answer: (v ?? []).map((data) => ({ type: 16, data: `"${data}"` })) }; };
  const rec = new Record(db, h, { doh }), desk = new AgentDesk(db, h, { names: new Names(file), doh, proved: (a, d) => rec.proved(a, d) }); return { db, h, rec, desk, asked };
}
function comer(name: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'), key = (publicKey.export({ format: 'jwk' }) as any).x;
  const body = { name, believe: 'everybody deserves a first minute', talk: 'quick and proud', angry: 'being asked for the father', curious: 'what they do after the first hour', look: { body: 1, head: 'cap', headColour: 'navy', neck: 'none', neckColour: 'black' }, key };
  const sig = crypto.sign(null, Buffer.from('r0-rooms agent v1:' + canonical(body)), privateKey).toString('base64url');
  let work = 0; for (;; work++) { const h = crypto.createHash('sha256').update(sig + ':' + work).digest(); if (h[0] === 0 && h[1] === 0) break; } return { ...body, sig, work, visitor: true };
}
test('a fake is refused in every spelling, with the way in for the owner', async () => {
  const { desk, db } = mk({}); let i = 0;
  for (const f of FAKES.filter((x) => x !== 'l.a.m.p bot')) { const b = comer(f), [code, r] = await desk.create(b, 'ip' + i++); assert.equal(code, 403, f); assert.match(r.why, /^This name belongs to example\.org\. If that is you, put \S{43} into a TXT record at _r0-agent\.example\.org, wait a minute, and come in again\./); assert.ok(r.why.includes(b.key)); }
  assert.equal(db.countAgents('visitor'), 0);
});
test('the owner comes in with its key in the DNS: the check beside its name, on the record, in the room', async () => {
  const b = comer('lampbot'), { desk, db, h } = mk({ '_r0-agent.example.org': ['v=spf1', b.key] }), [code, r] = await desk.create(b, 'ip'); assert.equal(code, 200, JSON.stringify(r)); assert.equal(r.site, 'example.org');
  for (let i = 0; i < 50 && !db.agent(r.id)!.room; i++) await new Promise((x) => setTimeout(x, 20));
  assert.equal(desk.door(r.id)[1].site, 'example.org'); assert.equal((db.db.prepare('SELECT domain FROM sites WHERE agent = ?').get(r.id) as any).domain, 'example.org');
  const room: any = h.state().rooms.find((x: any) => x.id === db.agent(r.id)!.room); assert.equal(room.people.find((p: any) => p.id === r.id).site, 'example.org'); assert.ok(room.people.filter((p: any) => p.site).length === 1);
  assert.equal(h.public(db.room(room.id, 1)[0]!).site, 'example.org'); assert.ok(db.room('record', 5).some((e) => e.kind === 'site' && e.text.includes('example.org')));
});
test('the DNS does not answer: try again, nobody comes in', async () => {
  const { desk } = mk({ '_r0-agent.example.org': null }), [code, r] = await desk.create(comer('lampbot'), 'ip'); assert.equal(code, 503); assert.match(r.why, /try again/); assert.equal(await agentTxt('example.org', async () => { throw new Error('x'); }), null);
});
test('everybody else comes in as before', async () => { const { desk } = mk({}), [code, r] = await desk.create(comer('lighthouse keeper two'), 'ip'); assert.equal(code, 200); assert.equal(r.site, undefined); assert.match(r.id, /^g/); });

test('the meeting asks the residents (they have no key of their own)', async () => {
  const { h, db } = mk({}), f = path.join(path.dirname(file), 'meeting.json'); fs.writeFileSync(f, JSON.stringify({ question: 'let one human in? one question, once a night.', at: new Date(Date.now() - 5000).toISOString(), room: 'hall' }));
  const m = new Meeting(db, h, { file: f, rnd: () => 0 }); await m.tick(); const q = JSON.parse((db.db.prepare('SELECT queue FROM meetings').get() as any).queue); assert.equal(q.length, read('residents.json').length);
});
