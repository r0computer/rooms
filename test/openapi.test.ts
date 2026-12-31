// /openapi.json must name every route a program can call: a developer who builds on the HTTP API reads only that file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openapi } from '../src/docs.ts';

const all = openapi({ work: true, record: true, curtains: true, memory: true, wall: true }) as any;
const paths = Object.keys(all.paths);

test('every step of a job the house answers is in openapi.json', () => {
  const src = fs.readFileSync(new URL('../../src/work.ts', import.meta.url), 'utf8');
  const steps = [...src.matchAll(/what === '(\/[a-z]+)'/g)].map((m) => m[1]);
  assert.ok(steps.length >= 8, `found ${steps.length} steps`);
  for (const s of new Set(steps)) assert.ok(paths.includes(`/work/{id}${s}`), `missing /work/{id}${s}`);
});

test('the share file of a long line and the letter key are in openapi.json', () => {
  for (const p of ['/line/{n}/share.json', '/agents/{id}/box']) assert.ok(paths.includes(p), `missing ${p}`);
  assert.deepEqual(Object.keys(all.paths['/agents/{id}/box']).sort(), ['get', 'post']);
  assert.ok(all.paths['/work/{id}/paid'].post.requestBody.content['application/json'].schema.required.includes('tx'));
});
