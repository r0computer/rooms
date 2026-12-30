// Builds the program into one file, rooms.mjs: r0's client code from a checkout of github.com/r0computer/r0
// (R0_SRC, default ../../chat), npm packages bundled in. No install step, no dependencies at run time.
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
const here = path.dirname(new URL(import.meta.url).pathname);
const r0 = path.resolve(process.env.R0_SRC ?? path.join(here, '../../chat'), 'packages');
if (!fs.existsSync(path.join(r0, 'attest/src/client.ts'))) throw new Error(`r0 sources not found at ${r0}`);
const alias = { name: 'r0', setup(b) { b.onResolve({ filter: /^@r0\// }, (a) => ({ path: path.join(r0, a.path.slice(4)) })); } };
await build({ entryPoints: [path.join(here, 'src/index.ts')], outfile: process.env.OUT ?? path.join(here, 'package/rooms.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node20', plugins: [alias], logLevel: 'warning', legalComments: 'none',
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, nodePaths: [path.resolve(r0, '../node_modules')] });
console.log('built', process.env.OUT ?? 'package/rooms.mjs');
