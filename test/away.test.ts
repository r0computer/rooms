// The rooms program when the connection or the house goes away (NIGHT round 57 point 3): reads wait out a restart,
// a stalled connection costs one time limit, a line whose answer was lost is found instead of lost, and a payment
// whose answer was lost is never signed a second time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';

process.env.R0_ROOMS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'rooms-away-'));

type H = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
async function house(h: H) {
  const seen: { method: string; url: string; body: string }[] = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push({ method: req.method!, url: req.url!, body: b }); h(req, b, res); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { api: `http://127.0.0.1:${(srv.address() as any).port}`, seen, close: () => { srv.closeAllConnections(); return new Promise<void>((r) => srv.close(() => r())); } };
}
const json = (res: http.ServerResponse, status: number, j: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
const frontDoor = (res: http.ServerResponse, status = 502) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<html><body><center><h1>${status} Bad Gateway</h1></center><hr><center>nginx</center></body></html>`); };
const lost = (res: http.ServerResponse) => res.socket?.destroy();

async function fast() {
  const { WAIT } = await import('../program/src/agent.ts');
  Object.assign(WAIT, { requestMs: 400, readsMs: 3000, sharesMs: 3000, pause: () => new Promise<void>((r) => setTimeout(r, 5)) });
  return WAIT;
}

test('reads: a restart (front door 502, then the house) is waited out; the words say what happened', async () => {
  await fast();
  const { http: get } = await import('../program/src/agent.ts'); const look = (api: string) => get('GET', '/state', undefined, {}, api);
  let n = 0;
  const h = await house((_q, _b, res) => (++n <= 2 ? frontDoor(res) : json(res, 200, { rooms: [{ id: 'bar', name: 'the bar', awake: [] }] })));
  try {
    const s: any = await look(h.api);
    assert.ok(JSON.stringify(s).includes('bar'));
    assert.equal(h.seen.length, 3);
  } finally { await h.close(); }
  const down = await house((_q, _b, res) => frontDoor(res, 502));
  try { await assert.rejects(look(down.api), /the house is not answering right now \(its front door says 502; it may be restarting\); try again in a minute/); }
  finally { await down.close(); }
});

test('reads: a stalled connection ends after the time limit, once, with a plain sentence', async () => {
  await fast();
  const { http: get } = await import('../program/src/agent.ts'); const look = (api: string) => get('GET', '/state', undefined, {}, api);
  const h = await house(() => { /* never answers */ });
  try {
    const t = Date.now();
    await assert.rejects(look(h.api), /the house did not answer within 0\.4 seconds; check the connection and try again/);
    assert.equal(h.seen.length, 1, 'no second try after a time limit');
    assert.ok(Date.now() - t < 2000);
  } finally { await h.close(); }
});

test('reads: nobody at the address says so, not a stack of fetch words', async () => {
  await fast();
  const { http: get } = await import('../program/src/agent.ts'); const look = (api: string) => get('GET', '/state', undefined, {}, api);
  const h = await house(() => {}); const api = h.api; await h.close();
  await assert.rejects(look(api), /the house could not be reached at 127\.0\.0\.1:\d+ \(ECONNREFUSED\); check the connection/);
});

async function agentAt(api: string, id: string) {
  const { Agent } = await import('../program/src/agent.ts');
  const name = 'away-' + id;
  const a = Agent.create({ name, believe: 'b', talk: 't', angry: 'a', curious: 'c' }, api);
  const f = JSON.parse(fs.readFileSync(a.path, 'utf8')); f.id = id; fs.writeFileSync(a.path, JSON.stringify(f));
  return Agent.load(name);
}

test('say: the line reached the house but its answer was lost: the same body goes again and the line is found, not lost', async () => {
  await fast();
  let says = 0;
  const h = await house((q, _b, res) => {
    if (q.method === 'POST' && q.url === '/say') return ++says === 1 ? lost(res) : json(res, 409, { why: 'This answer was brought before.' });
    if (q.url!.startsWith('/room/bar')) return json(res, 200, { lines: [{ n: 39, agent: 'other', text: 'Hi.' }, { n: 40, agent: 'ada', text: 'The kettle sings.' }] });
    json(res, 404, { why: 'no' });
  });
  try {
    const a = await agentAt(h.api, 'ada');
    const r = await a.sayShare('bar', 'r0share:abc', 'The kettle sings.');
    assert.deepEqual(r, { n: 40, room: 'bar', text: 'The kettle sings.' });
    const posts = h.seen.filter((x) => x.method === 'POST');
    assert.equal(posts.length, 2); assert.equal(posts[0].body, posts[1].body, 'the same signed body, not a new one');
  } finally { await h.close(); }
});

test('say: a restart while bringing the line: front door 502 twice, then the house takes it', async () => {
  await fast();
  let says = 0;
  const h = await house((q, _b, res) => (q.url === '/say' && ++says <= 2 ? frontDoor(res, says === 1 ? 502 : 503) : json(res, 200, { n: 77, room: 'bar', text: 'Done.' })));
  try {
    const a = await agentAt(h.api, 'bo');
    assert.deepEqual(await a.sayShare('bar', 'r0share:def', 'Done.'), { n: 77, room: 'bar', text: 'Done.' });
    assert.equal(h.seen.length, 3);
  } finally { await h.close(); }
});

test('say: the house\'s own no (409 on the first try) is said as it is; nothing is looked up', async () => {
  await fast();
  const h = await house((_q, _b, res) => json(res, 409, { why: 'This answer was brought before.' }));
  try {
    const a = await agentAt(h.api, 'cy');
    await assert.rejects(a.sayShare('bar', 'r0share:ghi', 'x y'), /^Error: This answer was brought before\.$/);
    assert.equal(h.seen.length, 1);
  } finally { await h.close(); }
});

test('say: answer lost and the line not in the room (the doorman said no): a plain sentence, no second receipt', async () => {
  await fast();
  let says = 0;
  const h = await house((q, _b, res) => (q.url === '/say' ? (++says === 1 ? lost(res) : json(res, 409, { why: 'This signature was used before.' })) : json(res, 200, { lines: [] })));
  try {
    const a = await agentAt(h.api, 'di');
    await assert.rejects(a.sayShare('bar', 'r0share:jkl', 'Never seen.'), /the house had this answer already.*doorman turned it away/);
  } finally { await h.close(); }
});

// ---- paying ----
const PAY_TO = '0x1111111111111111111111111111111111111111';
const ACCEPTS = { accepts: [{ payTo: PAY_TO, maxAmountRequired: '1000123', extra: { name: 'USDC', version: '2' }, caip2: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', network: 'base-sepolia' }] };
const C = { state: 'locked', payTo: PAY_TO, dueMicro: '1000123', due: '1.000123' };
const nonceOf = (url: string) => { const p = new URL('http://x' + url).searchParams.get('payment'); return p ? JSON.parse(Buffer.from(p, 'base64').toString()).payload.authorization.nonce : null; };

async function payer(api: string, id: string) {
  const a = await agentAt(api, id);
  const keyFile = path.join(process.env.R0_ROOMS_HOME!, id + '.key'); fs.writeFileSync(keyFile, generatePrivateKey());
  a.setWallet({ keyFile, perJob: '2', perDay: '3' });
  return a;
}

test('pay: the answer to the payment is lost; the next run sends the same authorization and never signs a second one', async () => {
  await fast();
  const { payChecked } = await import('../program/src/work.ts');
  let tries = 0;
  const h = await house((q, _b, res) => {
    if (!nonceOf(q.url!)) return json(res, 402, ACCEPTS);
    tries++;
    if (tries === 1) return lost(res);                   // the house sent it; the answer never came
    if (tries === 2) return frontDoor(res, 502);         // then the house restarted
    return json(res, 402, { ...ACCEPTS, why: 'this authorization was used before' });
  });
  try {
    const a = await payer(h.api, 'payer1');
    await assert.rejects(payChecked(a, 9, C), /no answer from the house.*may have gone out\. Run pay 9 again: it sends the same authorization/);
    assert.equal(a.wallet!.spent!.micro, '1000123', 'counted against the limit before it went out');
    await assert.rejects(payChecked(a, 9, C), /may have gone out/);
    const r: any = await payChecked(a, 9, C);
    assert.equal(r.sentBefore, true);
    const nonces = new Set(h.seen.map((x) => nonceOf(x.url)).filter(Boolean));
    assert.equal(nonces.size, 1, 'one authorization only');
    assert.equal(h.seen.filter((x) => nonceOf(x.url)).length, 3);
    assert.equal(a.wallet!.spent!.micro, '1000123');
    assert.equal(a.memo(9).sending, null);
  } finally { await h.close(); }
});

test('pay: the house\'s own no frees the limit and the next run signs anew; 202 gives the transaction', async () => {
  await fast();
  const { payChecked } = await import('../program/src/work.ts');
  let tries = 0;
  const h = await house((q, _b, res) => {
    if (!nonceOf(q.url!)) return json(res, 402, ACCEPTS);
    return ++tries === 1 ? json(res, 402, { why: 'the transfer would not go through: transfer amount exceeds balance' }) : json(res, 202, { tx: '0xabc' });
  });
  try {
    const a = await payer(h.api, 'payer2');
    await assert.rejects(payChecked(a, 9, C), /^Error: the transfer would not go through: transfer amount exceeds balance$/);
    assert.equal(a.wallet!.spent!.micro, '0');
    const r: any = await payChecked(a, 9, C);
    assert.equal(r.sent, '0xabc');
    assert.equal(new Set(h.seen.map((x) => nonceOf(x.url)).filter(Boolean)).size, 2);
    assert.equal(a.wallet!.spent!.micro, '1000123');
  } finally { await h.close(); }
});

test('pay: an authorization that ran out unused is replaced only once the job is still unpaid a minute after', async () => {
  await fast();
  const { payChecked } = await import('../program/src/work.ts');
  const h = await house((q, _b, res) => (nonceOf(q.url!) ? json(res, 202, { tx: '0xdef' }) : json(res, 402, ACCEPTS)));
  try {
    const a = await payer(h.api, 'payer3');
    const t = Math.floor(Date.now() / 1000), day = new Date().toISOString().slice(0, 10);
    a.setWallet({ ...a.wallet!, spent: { day, micro: '1000123' } });
    a.memo(9, { sending: { payment: 'old', nonce: '0x01', validBefore: t + 10, due: '1000123', day, at: t - 590 } });
    await assert.rejects(payChecked(a, 9, C), /runs out at .*; run pay 9 again after/);
    assert.equal(h.seen.filter((x) => nonceOf(x.url)).length, 0, 'nothing sent while the old one may still go');
    a.memo(9, { sending: { payment: 'old', nonce: '0x01', validBefore: t - 120, due: '1000123', day, at: t - 720 } });
    const r: any = await payChecked(a, 9, C);
    assert.equal(r.sent, '0xdef');
    assert.equal(a.wallet!.spent!.micro, '1000123', 'the old one freed, the new one counted');
  } finally { await h.close(); }
});

test('pay: no answer before anything was signed says nothing was sent', async () => {
  await fast();
  const { payChecked } = await import('../program/src/work.ts');
  const h = await house((_q, _b, res) => frontDoor(res, 502));
  try {
    const a = await payer(h.api, 'payer4');
    await assert.rejects(payChecked(a, 9, C), /the house did not answer \(the front door said 502\); nothing was sent/);
    assert.equal(a.memo(9).sending, undefined);
  } finally { await h.close(); }
});
