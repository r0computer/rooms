// The stream sends a named tick every 15 s: a page cannot see SSE comments, and only something it sees tells it that a
// connection which says nothing (a stalled network) is dead, so it can connect again (web/api.js waits 40 s).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../src/api.ts';
import { C } from '../src/config.ts';

const house: any = { add() {}, state: () => ({}), public: (e: any) => e, watchedAt: 0 };
const server: any = serve({} as any, house, new Set(), () => {});
after(() => { server.close(); setTimeout(() => process.exit(0), 50); });
const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));

test('the live stream sends an event a page can see within 16 s, with nothing else happening', async () => {
  const ac = new AbortController(), r = await fetch(`http://127.0.0.1:${port}/api/rooms/live`, { headers: { 'x-rooms-key': C.previewKey }, signal: ac.signal });
  assert.equal(r.status, 200);
  const rd = r.body!.getReader(), dec = new TextDecoder(); let got = ''; const t0 = Date.now();
  let pending: Promise<any> | null = null;
  while (!/^event: tick$/m.test(got) && Date.now() - t0 < 16_500) {
    pending ??= rd.read();
    const x = await Promise.race([pending, new Promise<any>((ok) => setTimeout(() => ok(null), 1000))]);
    if (x) { pending = null; if (x.value) got += dec.decode(x.value, { stream: true }); }
  }
  ac.abort();
  assert.match(got, /^event: tick\ndata: \{\}$/m, 'a named tick event, not only a comment: ' + JSON.stringify(got));
});
