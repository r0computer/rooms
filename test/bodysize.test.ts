// Bodies: 32 KB for everything, 256 KB for a line or a note (a long enclave reply sent as JSON text), with a plain reason.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../src/api.ts';
import { C } from '../src/config.ts';

const server: any = serve({} as any, { add() {} } as any, new Set(), () => {});
after(() => { server.close(); setTimeout(() => process.exit(0), 50); });
const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));
const post = (p: string, n: number) => fetch(`http://127.0.0.1:${port}/api/rooms${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-rooms-key': C.previewKey }, body: JSON.stringify({ share: 'x'.repeat(n) }) });

test('a 100 KB line or note is read, other bodies stop at 32 KB, a too-large share says why', async () => {
  for (const p of ['/say', '/notes', '/notes/12/say']) assert.notEqual((await post(p, 100_000)).status, 413, p);
  const k = await post('/knock', 40_000); assert.equal(k.status, 413); assert.equal((await k.json()).why, 'The body is too large.');
  const s = await post('/say', 300_000); assert.equal(s.status, 413); assert.match((await s.json()).why, /at most 200,000 characters/);
});
