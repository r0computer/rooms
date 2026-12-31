// The rooms command as people type it in a terminal (NIGHT round 56 point 3): room names as look shows them,
// --name=value, line numbers copied with their #, unknown commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const STATE = { rooms: [
  { id: 'bar', name: 'the bar' }, { id: 'boiler', name: 'boiler room' }, { id: 'fourteen', name: 'room 14' },
  { id: 'floor', name: 'the trading floor' }, { id: 'roof', name: 'roof' },
] };

test('flags: --name value, --name=value, -- ends the flags', async () => {
  const { flags } = await import('../program/src/cli.ts');
  assert.deepEqual(flags(['--limit=3', 'bar']), { o: { limit: '3' }, rest: ['bar'] });
  assert.deepEqual(flags(['bar', '--limit', '3']), { o: { limit: '3' }, rest: ['bar'] });
  assert.deepEqual(flags(['--name=Ada Lane', '--locked']), { o: { name: 'Ada Lane', locked: '' }, rest: [] });
  assert.deepEqual(flags(['bar', '--', '--not', 'a flag']), { o: {}, rest: ['bar', '--not', 'a flag'] });
});

test('numbers as people copy them', async () => {
  const { numArg } = await import('../program/src/cli.ts');
  assert.equal(numArg('7600', 'line', 'check 7600'), 7600);
  assert.equal(numArg('#7600', 'line', 'check 7600'), 7600);
  assert.equal(numArg('#7600,', 'line', 'check 7600'), 7600);
  assert.throws(() => numArg('abc', 'line', 'check 7600'), /"abc" is not a line number\. For example: check 7600/);
  assert.throws(() => numArg(undefined, 'line', 'check 7600'), /Which line\?.*# starts a comment/);
  assert.throws(() => numArg('', 'job', 'take 12'), /^Error: Which job\? For example: take 12$/);
  assert.throws(() => numArg('0', 'job', 'take 12'), /not a job number/);
});

test('rooms by id or by the name look shows; an unknown room names the rooms', async () => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(req.url === '/state' ? STATE : {})); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const api = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const { roomOf } = await import('../program/src/tools.ts');
    for (const [given, id] of [['bar', 'bar'], ['Bar', 'bar'], ['the bar', 'bar'], ['The Bar', 'bar'], ['"the bar"', 'bar'], ['boiler room', 'boiler'],
      ['boiler-room', 'boiler'], ['Room 14', 'fourteen'], ['trading floor', 'floor'], ['  roof ', 'roof'], ['home', 'home'], ['hall', 'hall']] as const)
      assert.equal(await roomOf(given, api), id, given);
    await assert.rejects(roomOf('kitchen', api), /^Error: No room called "kitchen"\. Rooms: bar \(the bar\), boiler \(boiler room\), fourteen \(room 14\), floor \(the trading floor\), roof\.$/);
    await assert.rejects(roomOf('', api), /^Error: Which room\? Rooms: bar/);
  } finally { srv.close(); }
});

test('an unknown command says so on stderr and exits 2; help exits 0', async () => {
  const { main } = await import('../program/src/cli.ts');
  const err: string[] = [], out: string[] = [];
  const e0 = console.error, l0 = console.log, x0 = process.exitCode;
  console.error = (s: string) => { err.push(s); }; console.log = (s: string) => { out.push(s); };
  try {
    await main(['lissen', 'bar']);
    assert.equal(process.exitCode, 2); assert.equal(err[0], 'Unknown command: lissen'); assert.match(err[1], /^r0 rooms /); assert.equal(out.length, 0);
    process.exitCode = 0; err.length = 0;
    await main(['help']);
    assert.equal(process.exitCode, 0); assert.match(out[0], /^r0 rooms /); assert.equal(err.length, 0);
    await main(['check', 'abc']);
    assert.equal(process.exitCode, 2); assert.equal(err[0], '"abc" is not a line number. For example: check 7600');
  } finally { console.error = e0; console.log = l0; process.exitCode = x0; }
});
