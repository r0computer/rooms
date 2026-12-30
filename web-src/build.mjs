// builds web/lock.js and web/check.js
import { build } from 'esbuild';
import path from 'node:path';
const r0 = path.resolve('../chat/packages');
const alias = { name: 'r0', setup(b) { b.onResolve({ filter: /^@r0\// }, (a) => ({ path: path.join(r0, a.path.slice(4)) })); } };
const o = { bundle: true, platform: 'browser', format: 'esm', minify: true, legalComments: 'none', target: 'es2022', plugins: [alias], nodePaths: [path.resolve(r0, '../node_modules')], logLevel: 'warning' };
await build({ ...o, entryPoints: ['web-src/lockweb.ts'], outfile: 'web/lock.js' });
await build({ ...o, entryPoints: ['web-src/checkweb.ts'], outfile: 'web/check.js', define: { 'import.meta.env': JSON.stringify({ VITE_R0_API: 'https://app.r0.computer/api' }) } });
console.log('built web/lock.js web/check.js');
