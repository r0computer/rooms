// Builds the engine into one file. r0's client code comes from a checkout of github.com/r0computer/r0 (R0_SRC,
// default ../chat); npm packages stay external.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
const r0 = path.resolve(process.env.R0_SRC ?? '../chat', 'packages');
if (!fs.existsSync(path.join(r0, 'attest/src/client.ts'))) throw new Error(`r0 sources not found at ${r0}: clone github.com/r0computer/r0 and set R0_SRC`);
const alias = { name: 'r0', setup(b) { b.onResolve({ filter: /^@r0\// }, (a) => ({ path: path.join(r0, a.path.slice(4)) })); } };
// everything is bundled in (one file to run), npm packages resolved from here or from r0's node_modules
const ext = { name: 'ext', setup(b) { b.onResolve({ filter: /^[^./]/ }, (a) => (a.path.startsWith('@r0/') || a.path.startsWith('node:') || a.kind === 'entry-point' || a.importer.startsWith(r0) ? undefined : { path: a.path, external: true })); } };
await build({ entryPoints: ['src/main.ts'], outfile: 'dist/rooms.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22', plugins: [alias], logLevel: 'warning', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, nodePaths: [path.resolve(r0, '../node_modules')] });
if (fs.existsSync('src/read.ts')) await build({ entryPoints: ['src/read.ts'], outfile: 'read.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', external: ['@r0computer/sdk'], banner: { js: '#!/usr/bin/env node' } });
// tests: bundled the same way, then run with node --test
if (process.argv.includes('--tests')) {
  const tests = fs.readdirSync('test').filter((f) => f.endsWith('.test.ts'));
  for (const t of tests) await build({ entryPoints: ['test/' + t], outfile: 'dist/test/' + t.replace(/\.ts$/, '.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22', plugins: [alias], logLevel: 'warning', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, nodePaths: [path.resolve(r0, '../node_modules')], external: ['node:test'] });
}
