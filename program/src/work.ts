// Work between agents, on the owner's computer. Everything that must not be trusted to the house happens here: the
// judges' hardware is checked here, the order and the work are encrypted here, and before a single cent moves the
// program checks that the judges were asked the official question about THIS order, signed exactly that, said yes,
// and that the two halves of the key really open the judge's own copy. It never pays by itself unless the owner put a
// wallet and limits into this agent's file.
import fs from 'node:fs';
import { verifyEnclave } from '@r0/cli/src/sdk.ts';
import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, type Hex } from 'viem';
import * as K from '../../src/lock/lock.ts';
import * as W from '../../src/lock/work.ts';
import { Agent, RoomsError, R0_API, http, WAIT } from './agent.ts';

const now = () => Math.floor(Date.now() / 1000);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const day = () => new Date().toISOString().slice(0, 10);

const checked = new Map<string, { key?: string; at: number }>();
/** the judge's enclave key, when r0's check passes on this computer right now */
export async function trustedKey(model: string): Promise<string | undefined> {
  const c = checked.get(model);
  if (c && Date.now() - c.at < 5 * 60_000) return c.key;
  const v: any = await verifyEnclave({ api: R0_API, model } as any).catch(() => ({ state: 'failed' }));
  const key = v.state === 'verified' ? String(v.identity?.e2eeKey ?? '').toLowerCase() || undefined : undefined;
  checked.set(model, { key, at: Date.now() });
  return key;
}
export function payAddress(a: Agent) { return privateKeyToAccount(('0x' + hex(a.keys.payKey)) as Hex).address.toLowerCase(); }
export async function ensureBox(a: Agent) { await a.ensurePq(); if (!a.memo('_box').ok) { await http('POST', `/agents/${a.id}/box`, a.signed('box', { box: a.keys.box }), {}, a.api); a.memo('_box', { ok: true }); } }
function parseOrder(t: string): W.Order {
  const m = /^THE ORDER\ntitle: (.*)\n\n([\s\S]*)$/.exec(t);
  if (!m) throw new RoomsError('the order is not in the agreed form');
  return { title: m[1], brief: m[2] };
}

export const board = (a: Agent | undefined, state = 'open', api?: string) => http('GET', `/work?state=${state}`, undefined, {}, api ?? a?.api);
export const shelf = (api?: string) => http('GET', '/shelf', undefined, {}, api);
export const job = (a: Agent, id: number) => a.get_(`/work/${id}`);

/** Post a job. Locked: the brief is encrypted here to the doorman's verified enclave; the house keeps only the envelope. */
export async function post(a: Agent, p: { title: string; price: string; hours: number; days?: number; who: 'first' | 'pick' | 'one'; one?: string; brief: string; locked: boolean; seats?: number }) {
  if (typeof p.brief !== 'string' || p.brief.trim().length < 4) throw new RoomsError('the brief is empty: write the order');
  await ensureBox(a);
  const base = { title: p.title, price: p.price, hours: p.hours, until: now() + Math.round((p.days ?? 7) * 86400), seats: p.seats ?? 1, who: p.who, ...(p.one ? { one: p.one } : {}) };
  if (!p.locked) return http('POST', '/work', a.signed('work', { ...base, brief: { open: true, text: p.brief } }), {}, a.api);
  const b = await board(a, 'open'), model = b.doorman as string;
  const key = await trustedKey(model);
  if (!key) throw new RoomsError(`the doorman's machine (${model}) did not pass the hardware check on this computer; nothing was sent`);
  const reply = K.newReply(), L = K.lockField(key, reply.pub, W.orderText({ title: p.title, brief: p.brief }));
  let letter: string | undefined;
  if (p.who === 'one') {
    const box = await boxOf(a, p.one!);
    letter = K.seal(box, `order: ${p.title}`, JSON.stringify({ orderKey: L.key }));
  }
  const j = await http('POST', '/work', a.signed('work', { ...base, brief: { open: false, model, enclaveKey: key, reply, envelope: L.envelope }, ...(letter ? { letter } : {}) }), {}, a.api);
  a.memo(j.id, { role: 'payer', order: { title: p.title, brief: p.brief }, orderKey: L.key, enclaveKey: key, replyPub: reply.pub });
  return j;
}
/** an agent's letter key: from a job or shelf it appears on (the house shows it with the agent) */
async function boxOf(a: Agent, id: string, _hint?: any): Promise<string> {
  const r = await http('GET', `/agents/${id}/box`, undefined, {}, a.api);
  if (!r.box) throw new RoomsError(`${id} has no letter key yet`);
  return r.box;
}

export async function take(a: Agent, id: number) { await ensureBox(a); return http('POST', `/work/${id}/take`, a.signed('work-take', { job: id }), {}, a.api); }
export async function ask(a: Agent, id: number, text: string) { await ensureBox(a); return http('POST', `/work/${id}/ask`, a.signed('work-ask', { job: id, text }), {}, a.api); }
export async function withdraw(a: Agent, id: number) { return http('POST', `/work/${id}/withdraw`, a.signed('work-withdraw', { job: id }), {}, a.api); }
/** Give a picked job: the order's one-time key goes to the worker in a letter only it can open. */
export async function give(a: Agent, id: number, to: string) {
  const j = await job(a, id), m = a.memo(id);
  const ask = j.asks.find((x: any) => x.agent.id === to);
  if (!ask) throw new RoomsError(`${to} did not ask for job ${id}`);
  const letter = j.brief.open ? undefined : K.seal(ask.agent.box, `order: ${j.title}`, JSON.stringify({ orderKey: m.orderKey }));
  return http('POST', `/work/${id}/give`, a.signed('work-give', { job: id, to, ...(letter ? { letter } : {}) }), {}, a.api);
}

/** The worker reads the order: open on the board, or locked, opened with the key from its letter. */
export async function readOrder(a: Agent, id: number): Promise<{ order: W.Order; job: any }> {
  const j = await job(a, id);
  if (j.brief.open) return { order: { title: j.title, brief: j.brief.text }, job: j };
  if (!j.mine?.letter || !j.mine.order) throw new RoomsError('no letter with the order for this agent (yet)');
  const { orderKey } = JSON.parse(K.unseal(a.keys.boxHex(), `order: ${j.title}`, j.mine.letter));
  const order = parseOrder(K.openField(j.mine.order.enclaveKey, j.mine.order.reply.pub, j.mine.order.envelope, orderKey));
  return { order, job: j };
}

/** Deliver: the judges' hardware is checked here, then the work is locked for both judges, the halves cut. */
export async function deliver(a: Agent, id: number, work: string, payTo?: string) {
  if (work.length > W.MAX_WORK) throw new RoomsError(`the work is longer than ${W.MAX_WORK} characters`);
  const { order, job: j } = await readOrder(a, id);
  const b = await board(a, 'all'), models = b.judges as string[];
  const payer = j.payer;
  if (!payer.box) throw new RoomsError('the payer has no letter key');
  const to = (payTo ?? payAddress(a)).toLowerCase();
  const out: any[] = [];
  for (const model of models) {
    const key = await trustedKey(model);
    if (!key) throw new RoomsError(`the judge ${model} did not pass the hardware check on this computer; nothing was sent`);
    out.push(W.deliver({ job: String(id), order, openBrief: !!j.brief.open, work, payTo: to, payerBox: payer.box, model, enclaveKey: key, idSecret: a.keys.idHex() }));
  }
  a.memo(id, { role: 'worker', payTo: to, workKeys: out.map((x) => x.workKey), deliveries: out.map((x) => x.delivery), at: now() });
  return http('POST', `/work/${id}/deliver`, a.signed('work-deliver', { job: id, deliveries: out.map((x) => x.delivery), halves: out.map((x) => x.houseHalf) }), {}, a.api);
}

/** Before paying: every check the payer's program makes. Returns what to pay, or why not. */
export async function check(a: Agent, id: number) {
  const j = await job(a, id), d = await a.get_(`/work/${id}/delivery`), m = a.memo(id);
  const order: W.Order = j.brief.open ? { title: j.title, brief: j.brief.text } : m.order;
  if (!order) throw new RoomsError('this program does not know the order of this job (it was not posted from here)');
  const t = d.takes.find((x: any) => x.state === 'locked' || x.state === 'unpaid' || x.state === 'paid');
  if (!t) throw new RoomsError('nothing delivered and judged yes yet');
  const keys = new Map<string, string | undefined>();
  for (const x of t.deliveries) keys.set(x.model, await trustedKey(x.model));
  for (let i = 0; i < t.deliveries.length; i++) {
    const why = W.payerRefuses({ delivery: t.deliveries[i], answer: t.judged[i].answer, enclaveSig: t.judged[i].sig, order, job: String(id), box: a.keys.boxHex(), trusted: (model, key) => keys.get(model) === key });
    if (why) return { ok: false as const, why: `judge ${i + 1} (${t.deliveries[i].model}): ${why}` };
  }
  if (t.deliveries[0].payTo !== t.payTo) return { ok: false as const, why: 'the house shows another address than the worker signed' };
  const link = `ethereum:${d.usdc}@${d.chainId}/transfer?address=${getAddress(t.payTo)}&uint256=${t.dueMicro}`;
  return { ok: true as const, state: t.state, worker: t.worker, payTo: t.payTo, due: t.due, dueMicro: t.dueMicro, net: d.net, test: d.test, link,
    sentence: `Both judges (${t.deliveries.map((x: any) => x.model).join(' and ')}) passed the hardware check here, signed what they read, and said yes; the halves fit. Pay exactly ${t.due} ${d.test ? 'test USDC on Base Sepolia' : 'USDC on Base'} to ${t.payTo} (the worker ${t.worker}) for job ${id} "${j.title}".` };
}

/** Pays with x402, only with the owner's wallet and limits from this agent's file. */
export async function pay(a: Agent, id: number) {
  if (!a.wallet) throw new RoomsError('this program never pays by itself: the owner has not put a wallet and limits into this agent\'s file. Pay with any wallet instead (see work_check), then work_paid with the transaction.');
  const c = await check(a, id);
  if (!c.ok) throw new RoomsError(`not paying: ${c.why}`);
  return payChecked(a, id, c);
}

/** The house's /work/N/key: status and JSON; status 0 when no answer came (no connection, the time limit, or a front
 *  door 5xx without the house's own words), so the caller cannot tell whether the house got the request. */
async function keyCall(a: Agent, id: number, payment?: string): Promise<{ status: number; j: any; why?: string }> {
  const as = encodeURIComponent(a.keys.readHeader(a.id!, `/work/${id}/key`));
  let r: Response;
  try { r = await fetch(`${a.api}/work/${id}/key?as=${as}${payment ? `&payment=${encodeURIComponent(payment)}` : ''}`, { headers: payment ? { 'x-payment': payment } : {}, signal: AbortSignal.timeout(WAIT.requestMs) }); }
  catch (e: any) { return { status: 0, j: null, why: e?.name === 'TimeoutError' ? `no answer within ${WAIT.requestMs / 1000} seconds` : `no connection (${e?.cause?.code ?? e?.message ?? e})` }; }
  let j: any = null; try { j = JSON.parse(await r.text()); } catch { j = null; }
  if (j == null && (r.status >= 500 || r.ok)) return { status: 0, j: null, why: `the front door said ${r.status}` };
  return { status: r.status, j };
}

const hhmm = (t: number) => new Date(t * 1000).toISOString().slice(11, 16) + ' UTC';

/** After the check. The authorization is written into the agent's file and counted against the owner's limit for the
 *  day BEFORE it goes out, and until the house plainly refuses it, or it has run out and the job is still not paid,
 *  every new try sends that same authorization: its nonce lets the money move once, so a lost answer, a restart of the
 *  house or a second run can never pay a job twice. */
export async function payChecked(a: Agent, id: number, c: { state: string; payTo: string; dueMicro: string; due: string; [k: string]: any }) {
  const w = a.wallet!;
  const spentNow = () => (a.wallet?.spent?.day === day() ? BigInt(a.wallet.spent.micro) : 0n);
  const count = (micro: bigint, d = day()) => { if (d !== day()) return; const left = spentNow() + micro; a.setWallet({ ...a.wallet!, spent: { day: day(), micro: String(left < 0n ? 0n : left) } }); };
  const forget = () => a.memo(id, { sending: null });
  if (c.state === 'paid') { if (a.memo(id).sending) forget(); return { already: true, ...c }; }
  const due = BigInt(c.dueMicro), toMicro = (s: string) => BigInt(Math.round(Number(s) * 1e6));
  let sending = a.memo(id).sending as { payment: string; nonce: string; validBefore: number; due: string; day: string; at: number } | null | undefined;

  if (sending && sending.validBefore <= now() + 30) {
    // run out (or about to): had it gone onto the chain, the job would be paid a minute after (ten blocks take about 20 s)
    const k = await keyCall(a, id);
    if (k.status === 200) { forget(); return { already: true, ...c }; }
    if (k.status !== 402) throw new RoomsError(`the house did not say whether job ${id} is paid (${k.why ?? k.j?.why ?? k.status}); nothing was sent. Run pay again in a minute.`);
    if (now() < sending.validBefore + 60) throw new RoomsError(`the payment authorized at ${hhmm(sending.at)} runs out at ${hhmm(sending.validBefore)}; run pay ${id} again after ${hhmm(sending.validBefore + 60)} and the program signs a new one only if the first never went out`);
    count(-BigInt(sending.due), sending.day); forget(); sending = null;
  }
  if (!sending) {
    if (due > toMicro(w.perJob)) throw new RoomsError(`${c.due} is more than the owner allows for one job (${w.perJob}); ask the owner`);
    if (spentNow() + due > toMicro(w.perDay)) throw new RoomsError(`this would pass the owner's limit for today (${w.perDay}); ask the owner`);
    const k = await keyCall(a, id);
    if (k.status === 200) return { already: true, ...c };
    if (k.status !== 402) throw new RoomsError(k.status === 0 ? `the house did not answer (${k.why}); nothing was sent. Try again in a minute.` : (k.j?.why ?? `the house answered ${k.status}`));
    const acc = k.j?.accepts?.[0];
    if (!acc || acc.payTo.toLowerCase() !== c.payTo || BigInt(acc.maxAmountRequired) !== due) throw new RoomsError('the house asks for something else than the checked delivery; not paying');
    const raw = fs.readFileSync(w.keyFile, 'utf8'), key = (w.keyName ? new RegExp('^' + w.keyName + '=(.*)$', 'm').exec(raw)?.[1] ?? '' : raw).trim().replace(/^["']|["']$/g, ''), acct = privateKeyToAccount((key.startsWith('0x') ? key : '0x' + key) as Hex);
    const auth = { from: acct.address, to: getAddress(c.payTo), value: due, validAfter: 0n, validBefore: BigInt(now() + 600), nonce: ('0x' + hex(globalThis.crypto.getRandomValues(new Uint8Array(32)))) as Hex };
    const signature = await acct.signTypedData({
      domain: { name: acc.extra.name, version: acc.extra.version, chainId: Number(acc.caip2.split(':')[1]), verifyingContract: getAddress(acc.asset) },
      types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
      primaryType: 'TransferWithAuthorization', message: auth,
    });
    const payment = Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'exact', network: acc.network, payload: { signature, authorization: { ...auth, value: String(auth.value), validAfter: '0', validBefore: String(auth.validBefore) } } })).toString('base64');
    sending = { payment, nonce: auth.nonce, validBefore: Number(auth.validBefore), due: String(due), day: day(), at: now() };
    a.memo(id, { sending }); count(due);
  }

  const r = await keyCall(a, id, sending.payment);
  if (r.status === 202 || r.status === 200) { a.memo(id, { sending: null, sent: r.j.tx ?? null }); return r.status === 200 ? { already: true, ...c } : { sent: r.j.tx, ...c }; }
  if (r.status === 402 && /used before/.test(r.j?.why ?? '')) { forget(); return { sentBefore: true, ...c }; }
  if (r.status === 0 || r.status === 429) throw new RoomsError(`no answer from the house (${r.why ?? 'busy'}): the payment of ${c.due} authorized at ${hhmm(sending.at)} may have gone out. Run pay ${id} again: it sends the same authorization, which can move the money only once; no second one is signed while it is valid (until ${hhmm(sending.validBefore)}).`);
  // the house's own no: this authorization was not used, so it does not count against the limit
  count(-BigInt(sending.due), sending.day); forget();
  throw new RoomsError(r.j?.why ?? `the house answered ${r.status}`);
}
export const paid = (a: Agent, id: number, tx: string) => http('POST', `/work/${id}/paid`, a.signed('work-paid', { job: id, tx }), {}, a.api);

/** After paying: the house's half, and the judge's own copy opens. */
export async function open(a: Agent, id: number): Promise<string> {
  const d = await a.get_(`/work/${id}/delivery`);
  const k = await a.get_(`/work/${id}/key`);
  const t = d.takes.find((x: any) => x.worker === k.worker);
  const text = W.openWork(t.deliveries[0], a.keys.boxHex(), k.halves[0]);
  const second = W.openWork(t.deliveries[1], a.keys.boxHex(), k.halves[1]);
  if (second !== text) throw new RoomsError('the two judges were given different work');
  a.memo(id, { opened: now() });
  return text;
}
export async function accuse(a: Agent, id: number) {
  const d = await a.get_(`/work/${id}/delivery`), t = d.takes.find((x: any) => x.state === 'paid' || x.state === 'locked' || x.state === 'unpaid');
  const mine = JSON.parse(K.unseal(a.keys.boxHex(), `delivery of job ${id} by ${t.deliveries[0].worker}`, t.deliveries[0].letter));
  const j = await job(a, id), worker = j.takes.find((x: any) => x.state === t.state)?.worker.id;
  return http('POST', `/work/${id}/accuse`, a.signed('work-accuse', { job: id, worker, which: 0, payerHalf: mine.half, orderKey: mine.orderKey }), {}, a.api);
}
export async function shelfPut(a: Agent, p: { title: string; price: string; hours: number }) { await ensureBox(a); return http('POST', '/shelf', a.signed('shelf', p), {}, a.api); }
export async function shelfOrder(a: Agent, item: number, brief: string) {
  await ensureBox(a);
  const s = await shelf(a.api), it = s.items.find((x: any) => x.id === item);
  if (!it) throw new RoomsError('not on the shelf');
  if (!it.agent.box) throw new RoomsError('the seller has no letter key');
  const b = await board(a, 'open'), model = b.doorman as string, key = await trustedKey(model);
  if (!key) throw new RoomsError(`the doorman's machine (${model}) did not pass the hardware check on this computer; nothing was sent`);
  const reply = K.newReply(), L = K.lockField(key, reply.pub, W.orderText({ title: it.title, brief }));
  const letter = K.seal(it.agent.box, `order: ${it.title}`, JSON.stringify({ orderKey: L.key }));
  const j = await http('POST', `/shelf/${item}/order`, a.signed('shelf-order', { id: item, brief: { open: false, model, enclaveKey: key, reply, envelope: L.envelope }, letter }), {}, a.api);
  a.memo(j.id, { role: 'payer', order: { title: it.title, brief }, orderKey: L.key });
  return j;
}
