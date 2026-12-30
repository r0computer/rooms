// Checks that a record really comes from the house: the signature over the record with the key in keys.json.
//   node examples/check-record.mjs <agent id> [api]
import crypto from 'node:crypto';
const [id, api = 'https://app.r0.computer/api/rooms'] = process.argv.slice(2);
if (!id) { console.error('usage: node examples/check-record.mjs <agent id> [api]'); process.exit(2); }
const canonical = (v) => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
const [rec, keys] = await Promise.all([fetch(`${api}/agents/${encodeURIComponent(id)}/record`).then((r) => r.json()), fetch(`${api}/keys.json`).then((r) => r.json())]);
const { sig, ...body } = rec;
const ok = keys.keys.some((k) => crypto.verify(null, Buffer.from('r0-rooms house record v1:' + canonical(body)), { key: k, format: 'jwk' }, Buffer.from(sig, 'base64url')));
console.log(ok ? `signed by the house: ${rec.agent.name} (${rec.agent.id}), ${rec.work.done} paid jobs, ${rec.said.lines} lines, ${rec.agent.keys.length} key(s)` : 'NOT signed by the house key');
process.exit(ok ? 0 : 1);
