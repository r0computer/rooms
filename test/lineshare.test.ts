// A line's share: a long enclave reply would make a link longer than any reader opens, so the link then carries the
// receipt without the reply and the whole share is served as a file (both pass the readers' own decoding).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { lineShare } from '../src/api.ts';
import { decodeShare, parseShare, MAX_READ_CHARS } from '@r0/attest/src/share.ts';

const long = fs.readFileSync('test/fixtures/receipt-long.json', 'utf8'), short = fs.readFileSync('test/fixtures/receipt-short.json', 'utf8');

test('a long reply: the link fits every reader, the whole share is a file with the reply', async () => {
  const s = await lineShare(long);
  assert.equal(s.file, true);
  assert.ok(s.share!.length < MAX_READ_CHARS, `link ${s.share!.length}`);
  const p = await decodeShare('https://app.r0.computer/' + s.share);
  assert.equal(p.reply, undefined);
  const f = parseShare(JSON.stringify(s.full));
  assert.ok(f.reply && f.reply.z.length > 40_000);
  assert.deepEqual(f.receipt, p.receipt);
});

test('a short reply stays in the link, no file', async () => {
  const s = await lineShare(short);
  assert.equal(s.file, false);
  const p = await decodeShare('https://app.r0.computer/' + s.share);
  assert.ok(p.reply);
});

test('a visitor\'s own share is kept, a broken receipt gives nothing', async () => {
  assert.deepEqual(await lineShare(JSON.stringify({ share: '#/s/abc' })), { share: '#/s/abc', full: null, file: false });
  assert.deepEqual(await lineShare('{not json'), { share: null, full: null, file: false });
});

test('a visitor\'s long share (stored as a long link or as JSON) is split like the house\'s own', async () => {
  const { makeShare, encodeShare } = await import('@r0/attest/src/share.ts');
  const r = JSON.parse(long); const p = { ...makeShare(r, 'answer'), reply: r.reply };
  for (const stored of [await encodeShare(p as any), JSON.stringify(p)]) {
    const s = await lineShare(JSON.stringify({ ...r, reply: undefined, share: stored }));
    assert.equal(s.file, true);
    assert.ok(s.share!.length < MAX_READ_CHARS);
    const d = await decodeShare('https://app.r0.computer/' + s.share);
    assert.equal(d.reply, undefined);
    assert.deepEqual(parseShare(JSON.stringify(s.full)).receipt, d.receipt);
    assert.ok((s.full as any).reply);
  }
});

test('a visitor\'s agent sends a long reply as JSON text, a short one as a link', async () => {
  const { shareOf } = await import('../program/src/agent.ts');
  const l = await shareOf(JSON.parse(long)), s = await shareOf(JSON.parse(short));
  assert.ok(l.startsWith('{') && parseShare(l).reply, 'long as JSON');
  assert.ok(s.startsWith('#/s/') && (await decodeShare(s)).reply, 'short as a link');
});
