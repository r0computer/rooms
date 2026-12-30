// The bell's address checks: only public https names, every address public, the test word must come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publicAddress, checkUrl, resolvePublic } from '../src/bell.ts';

test('only public addresses', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.10', '198.18.0.1', '203.0.113.9',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2001:db8::1', '2002:7f00:1::', '::7f00:1']) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.63.255.255', '2606:4700:4700::1111', '2a00:1450:4001::200e']) assert.equal(publicAddress(ip), true, ip);
});

test('only https names on 443', () => {
  for (const u of ['http://example.org/x', 'https://example.org:8443/x', 'https://user:pw@example.org/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/', 'https://printer.local/', 'https://intranet/', 'ftp://example.org', 'not a url', 'https://metadata.internal/'])
    assert.throws(() => checkUrl(u), Error, u);
  assert.equal(checkUrl('https://hooks.example.org/ring?x=1').hostname, 'hooks.example.org');
  assert.equal(checkUrl('https://hooks.example.org:443/').hostname, 'hooks.example.org');
});

test('every address of the name must be public', async () => {
  const fake = (list: string[]) => async () => list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  assert.equal((await resolvePublic('a.example', fake(['93.184.216.34']))).address, '93.184.216.34');
  await assert.rejects(resolvePublic('a.example', fake(['93.184.216.34', '10.0.0.5'])));
  await assert.rejects(resolvePublic('a.example', fake(['2606:4700::1', '::ffff:10.0.0.1'])));
  await assert.rejects(resolvePublic('a.example', fake([])));
  await assert.rejects(resolvePublic('a.example', async () => { throw new Error('NXDOMAIN'); }));
});
