#!/usr/bin/env node
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// node_modules/@noble/hashes/esm/_u64.js
function fromBig(n, le = false) {
  if (le)
    return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
  return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
function split(lst, le = false) {
  const len = lst.length;
  let Ah = new Uint32Array(len);
  let Al = new Uint32Array(len);
  for (let i = 0; i < len; i++) {
    const { h, l } = fromBig(lst[i], le);
    [Ah[i], Al[i]] = [h, l];
  }
  return [Ah, Al];
}
var U32_MASK64, _32n, rotlSH, rotlSL, rotlBH, rotlBL;
var init_u64 = __esm({
  "node_modules/@noble/hashes/esm/_u64.js"() {
    U32_MASK64 = /* @__PURE__ */ BigInt(2 ** 32 - 1);
    _32n = /* @__PURE__ */ BigInt(32);
    rotlSH = (h, l, s) => h << s | l >>> 32 - s;
    rotlSL = (h, l, s) => l << s | h >>> 32 - s;
    rotlBH = (h, l, s) => l << s - 32 | h >>> 64 - s;
    rotlBL = (h, l, s) => h << s - 32 | l >>> 64 - s;
  }
});

// node_modules/@noble/hashes/esm/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function anumber(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
function abytes(b, ...lengths) {
  if (!isBytes(b))
    throw new Error("Uint8Array expected");
  if (lengths.length > 0 && !lengths.includes(b.length))
    throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out);
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function byteSwap(word) {
  return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
}
function byteSwap32(arr) {
  for (let i = 0; i < arr.length; i++) {
    arr[i] = byteSwap(arr[i]);
  }
  return arr;
}
function utf8ToBytes(str) {
  if (typeof str !== "string")
    throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(str));
}
function toBytes(data) {
  if (typeof data === "string")
    data = utf8ToBytes(data);
  abytes(data);
  return data;
}
function createHasher(hashCons) {
  const hashC = (msg) => hashCons().update(toBytes(msg)).digest();
  const tmp = hashCons();
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = () => hashCons();
  return hashC;
}
function createXOFer(hashCons) {
  const hashC = (msg, opts) => hashCons(opts).update(toBytes(msg)).digest();
  const tmp = hashCons({});
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = (opts) => hashCons(opts);
  return hashC;
}
var isLE, swap32IfBE, Hash;
var init_utils = __esm({
  "node_modules/@noble/hashes/esm/utils.js"() {
    isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
    swap32IfBE = isLE ? (u) => u : byteSwap32;
    Hash = class {
    };
  }
});

// node_modules/@noble/hashes/esm/sha3.js
var sha3_exports = {};
__export(sha3_exports, {
  Keccak: () => Keccak,
  keccakP: () => keccakP,
  keccak_224: () => keccak_224,
  keccak_256: () => keccak_256,
  keccak_384: () => keccak_384,
  keccak_512: () => keccak_512,
  sha3_224: () => sha3_224,
  sha3_256: () => sha3_256,
  sha3_384: () => sha3_384,
  sha3_512: () => sha3_512,
  shake128: () => shake128,
  shake256: () => shake256
});
function keccakP(s, rounds = 24) {
  const B = new Uint32Array(5 * 2);
  for (let round = 24 - rounds; round < 24; round++) {
    for (let x = 0; x < 10; x++)
      B[x] = s[x] ^ s[x + 10] ^ s[x + 20] ^ s[x + 30] ^ s[x + 40];
    for (let x = 0; x < 10; x += 2) {
      const idx1 = (x + 8) % 10;
      const idx0 = (x + 2) % 10;
      const B0 = B[idx0];
      const B1 = B[idx0 + 1];
      const Th = rotlH(B0, B1, 1) ^ B[idx1];
      const Tl = rotlL(B0, B1, 1) ^ B[idx1 + 1];
      for (let y = 0; y < 50; y += 10) {
        s[x + y] ^= Th;
        s[x + y + 1] ^= Tl;
      }
    }
    let curH = s[2];
    let curL = s[3];
    for (let t = 0; t < 24; t++) {
      const shift = SHA3_ROTL[t];
      const Th = rotlH(curH, curL, shift);
      const Tl = rotlL(curH, curL, shift);
      const PI = SHA3_PI[t];
      curH = s[PI];
      curL = s[PI + 1];
      s[PI] = Th;
      s[PI + 1] = Tl;
    }
    for (let y = 0; y < 50; y += 10) {
      for (let x = 0; x < 10; x++)
        B[x] = s[y + x];
      for (let x = 0; x < 10; x++)
        s[y + x] ^= ~B[(x + 2) % 10] & B[(x + 4) % 10];
    }
    s[0] ^= SHA3_IOTA_H[round];
    s[1] ^= SHA3_IOTA_L[round];
  }
  clean(B);
}
var _0n, _1n, _2n, _7n, _256n, _0x71n, SHA3_PI, SHA3_ROTL, _SHA3_IOTA, IOTAS, SHA3_IOTA_H, SHA3_IOTA_L, rotlH, rotlL, Keccak, gen, sha3_224, sha3_256, sha3_384, sha3_512, keccak_224, keccak_256, keccak_384, keccak_512, genShake, shake128, shake256;
var init_sha3 = __esm({
  "node_modules/@noble/hashes/esm/sha3.js"() {
    init_u64();
    init_utils();
    _0n = BigInt(0);
    _1n = BigInt(1);
    _2n = BigInt(2);
    _7n = BigInt(7);
    _256n = BigInt(256);
    _0x71n = BigInt(113);
    SHA3_PI = [];
    SHA3_ROTL = [];
    _SHA3_IOTA = [];
    for (let round = 0, R = _1n, x = 1, y = 0; round < 24; round++) {
      [x, y] = [y, (2 * x + 3 * y) % 5];
      SHA3_PI.push(2 * (5 * y + x));
      SHA3_ROTL.push((round + 1) * (round + 2) / 2 % 64);
      let t = _0n;
      for (let j = 0; j < 7; j++) {
        R = (R << _1n ^ (R >> _7n) * _0x71n) % _256n;
        if (R & _2n)
          t ^= _1n << (_1n << /* @__PURE__ */ BigInt(j)) - _1n;
      }
      _SHA3_IOTA.push(t);
    }
    IOTAS = split(_SHA3_IOTA, true);
    SHA3_IOTA_H = IOTAS[0];
    SHA3_IOTA_L = IOTAS[1];
    rotlH = (h, l, s) => s > 32 ? rotlBH(h, l, s) : rotlSH(h, l, s);
    rotlL = (h, l, s) => s > 32 ? rotlBL(h, l, s) : rotlSL(h, l, s);
    Keccak = class _Keccak extends Hash {
      // NOTE: we accept arguments in bytes instead of bits here.
      constructor(blockLen, suffix, outputLen, enableXOF = false, rounds = 24) {
        super();
        this.pos = 0;
        this.posOut = 0;
        this.finished = false;
        this.destroyed = false;
        this.enableXOF = false;
        this.blockLen = blockLen;
        this.suffix = suffix;
        this.outputLen = outputLen;
        this.enableXOF = enableXOF;
        this.rounds = rounds;
        anumber(outputLen);
        if (!(0 < blockLen && blockLen < 200))
          throw new Error("only keccak-f1600 function is supported");
        this.state = new Uint8Array(200);
        this.state32 = u32(this.state);
      }
      clone() {
        return this._cloneInto();
      }
      keccak() {
        swap32IfBE(this.state32);
        keccakP(this.state32, this.rounds);
        swap32IfBE(this.state32);
        this.posOut = 0;
        this.pos = 0;
      }
      update(data) {
        aexists(this);
        data = toBytes(data);
        abytes(data);
        const { blockLen, state } = this;
        const len = data.length;
        for (let pos = 0; pos < len; ) {
          const take = Math.min(blockLen - this.pos, len - pos);
          for (let i = 0; i < take; i++)
            state[this.pos++] ^= data[pos++];
          if (this.pos === blockLen)
            this.keccak();
        }
        return this;
      }
      finish() {
        if (this.finished)
          return;
        this.finished = true;
        const { state, suffix, pos, blockLen } = this;
        state[pos] ^= suffix;
        if ((suffix & 128) !== 0 && pos === blockLen - 1)
          this.keccak();
        state[blockLen - 1] ^= 128;
        this.keccak();
      }
      writeInto(out) {
        aexists(this, false);
        abytes(out);
        this.finish();
        const bufferOut = this.state;
        const { blockLen } = this;
        for (let pos = 0, len = out.length; pos < len; ) {
          if (this.posOut >= blockLen)
            this.keccak();
          const take = Math.min(blockLen - this.posOut, len - pos);
          out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos);
          this.posOut += take;
          pos += take;
        }
        return out;
      }
      xofInto(out) {
        if (!this.enableXOF)
          throw new Error("XOF is not possible for this instance");
        return this.writeInto(out);
      }
      xof(bytes) {
        anumber(bytes);
        return this.xofInto(new Uint8Array(bytes));
      }
      digestInto(out) {
        aoutput(out, this);
        if (this.finished)
          throw new Error("digest() was already called");
        this.writeInto(out);
        this.destroy();
        return out;
      }
      digest() {
        return this.digestInto(new Uint8Array(this.outputLen));
      }
      destroy() {
        this.destroyed = true;
        clean(this.state);
      }
      _cloneInto(to) {
        const { blockLen, suffix, outputLen, rounds, enableXOF } = this;
        to || (to = new _Keccak(blockLen, suffix, outputLen, enableXOF, rounds));
        to.state32.set(this.state32);
        to.pos = this.pos;
        to.posOut = this.posOut;
        to.finished = this.finished;
        to.rounds = rounds;
        to.suffix = suffix;
        to.outputLen = outputLen;
        to.enableXOF = enableXOF;
        to.destroyed = this.destroyed;
        return to;
      }
    };
    gen = (suffix, blockLen, outputLen) => createHasher(() => new Keccak(blockLen, suffix, outputLen));
    sha3_224 = /* @__PURE__ */ (() => gen(6, 144, 224 / 8))();
    sha3_256 = /* @__PURE__ */ (() => gen(6, 136, 256 / 8))();
    sha3_384 = /* @__PURE__ */ (() => gen(6, 104, 384 / 8))();
    sha3_512 = /* @__PURE__ */ (() => gen(6, 72, 512 / 8))();
    keccak_224 = /* @__PURE__ */ (() => gen(1, 144, 224 / 8))();
    keccak_256 = /* @__PURE__ */ (() => gen(1, 136, 256 / 8))();
    keccak_384 = /* @__PURE__ */ (() => gen(1, 104, 384 / 8))();
    keccak_512 = /* @__PURE__ */ (() => gen(1, 72, 512 / 8))();
    genShake = (suffix, blockLen, outputLen) => createXOFer((opts = {}) => new Keccak(blockLen, suffix, opts.dkLen === void 0 ? outputLen : opts.dkLen, true));
    shake128 = /* @__PURE__ */ (() => genShake(31, 168, 128 / 8))();
    shake256 = /* @__PURE__ */ (() => genShake(31, 136, 256 / 8))();
  }
});

// src/read.ts
import { gunzipSync } from "node:zlib";
var LIVE = { chain: "base", contract: "0xbc5c8b8f0175f132a4869887e22185d4d347d368", from: 77055248 };
var LOG_RPC = { base: ["https://base-rpc.publicnode.com", "https://base.gateway.tenderly.co"], "base-sepolia": ["https://sepolia.base.org"] };
async function readPagesAny(rpcs, o) {
  let last;
  for (const rpc2 of rpcs) {
    try {
      return await readPages({ ...o, rpc: rpc2 });
    } catch (e) {
      last = e;
      o.log?.(`${new URL(rpc2).host}: ${e?.message ?? e}; next node`);
    }
  }
  throw last;
}
var TOPIC = "0xPage(uint256,uint64,uint32,bytes)";
async function rpc(url, method, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(3e4) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message ?? JSON.stringify(j.error));
      return j.result;
    } catch (e) {
      if (i >= 4) throw e;
      await new Promise((ok) => setTimeout(ok, 1e3 * (i + 1)));
    }
  }
}
var hexToBytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));
async function topic0() {
  const { keccak_256: keccak_2562 } = await Promise.resolve().then(() => (init_sha3(), sha3_exports));
  return "0x" + Buffer.from(keccak_2562(new TextEncoder().encode(TOPIC.slice(2)))).toString("hex");
}
async function readPages(o) {
  const t0 = await topic0();
  const head = Number(BigInt(await rpc(o.rpc, "eth_blockNumber", [])));
  const out = [];
  let step = o.step ?? 9e3;
  for (let b = o.from; b <= head; ) {
    const to = Math.min(head, b + step - 1);
    let logs;
    try {
      logs = await rpc(o.rpc, "eth_getLogs", [{ address: o.contract, topics: [t0], fromBlock: "0x" + b.toString(16), toBlock: "0x" + to.toString(16) }]);
    } catch (e) {
      const lim = /limited to a (\d+) range|range (?:is )?(?:too large|exceeds)[^\d]*(\d+)?|max(?:imum)? block range[^\d]*(\d+)/i.exec(String(e?.message ?? ""));
      const said = lim ? Number(lim[1] ?? lim[2] ?? lim[3]) : NaN;
      if (Number.isFinite(said) && said > 0 && said < step) {
        step = said;
        continue;
      }
      if (step > 100) {
        step = Math.floor(step / 2);
        continue;
      }
      throw e;
    }
    for (const l of logs) {
      const page = Number(BigInt(l.topics[1]));
      const d = l.data.slice(2);
      const first = Number(BigInt("0x" + d.slice(0, 64))), lines = Number(BigInt("0x" + d.slice(64, 128)));
      const off = Number(BigInt("0x" + d.slice(128, 192))) * 2, len = Number(BigInt("0x" + d.slice(off, off + 64))) * 2;
      const data = hexToBytes(d.slice(off + 64, off + 64 + len));
      const entries = gunzipSync(Buffer.from(data)).toString("utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x));
      out.push({ page, first, lines, tx: l.transactionHash, block: Number(BigInt(l.blockNumber)), entries });
    }
    o.log?.(`blocks ${b}-${to}: ${out.length} pages`);
    b = to + 1;
  }
  return out.sort((a, b) => a.page - b.page);
}
function gaps(pages) {
  const seen = /* @__PURE__ */ new Map();
  const bad = [];
  for (const p of pages) {
    if (p.entries.length !== p.lines) bad.push(`page ${p.page} says ${p.lines} lines and holds ${p.entries.length}`);
    p.entries.forEach((e, i) => {
      if (e.n !== p.first + i) bad.push(`page ${p.page}: line ${e.n} where ${p.first + i} belongs`);
      seen.set(e.n, (seen.get(e.n) ?? 0) + 1);
    });
  }
  const ns = [...seen.keys()].sort((a, b) => a - b), missing = [], twice = [...seen].filter(([, c]) => c > 1).map(([n]) => n);
  for (let n = 1; n <= (ns.at(-1) ?? 0); n++) if (!seen.has(n)) missing.push(n);
  return { missing, twice, bad };
}
var line = (e) => e.k === "struck" ? `#${e.n} (a line was taken back)` : e.k === "say" || e.k === "vote" ? `#${e.n} [${e.r}] ${e.a}: ${e.x}` : `#${e.n} [${e.r}] ${e.x}`;
async function main() {
  const a = process.argv.slice(2), flag = (k) => {
    const i = a.indexOf("--" + k);
    return i < 0 ? void 0 : a[i + 1];
  };
  const chain = flag("chain") ?? LIVE.chain;
  const o = { rpcs: flag("rpc") ? [flag("rpc")] : LOG_RPC[chain === "base" ? "base" : "base-sepolia"], contract: flag("contract") ?? LIVE.contract, from: Number(flag("from") ?? LIVE.from) };
  if (!o.contract) {
    console.error("no contract: give --contract 0x.. --from BLOCK");
    process.exit(2);
  }
  const pages = await readPagesAny(o.rpcs, { ...o, log: a.includes("--quiet") ? void 0 : (s) => process.stderr.write(s + "\n") });
  const all = pages.flatMap((p) => p.entries);
  const room = flag("room");
  if (a.includes("--json")) for (const e of all) console.log(JSON.stringify(e));
  else for (const e of all) if (!room || e.r === room) console.log(line(e));
  const g = gaps(pages);
  console.error(`${pages.length} pages, ${all.length} lines, rooms: ${[...new Set(all.map((e) => e.r).filter(Boolean))].join(", ")}`);
  console.error(g.missing.length || g.twice.length || g.bad.length ? `NOT WHOLE: missing ${g.missing.join(",") || "none"}; twice ${g.twice.join(",") || "none"}; ${g.bad.join("; ")}` : "whole: no number missing, none twice");
  if (a.includes("--receipts")) {
    const api = flag("api") ?? "https://app.r0.computer/api/rooms", key = flag("key");
    const { R0 } = await import("@r0computer/sdk");
    const r0 = new R0({ free: true, creditsFile: false });
    let ok = 0, bad = 0;
    for (const e of all.filter((x) => x.k === "say" && x.h)) {
      const j = await (await fetch(`${api}/line/${e.n}${key ? `?key=${encodeURIComponent(key)}` : ""}`)).json().catch(() => null);
      const res = j?.share ? await r0.receipts.verifyShare("https://app.r0.computer/" + j.share).catch(() => null) : null;
      const same = res?.ok && res.opened?.answer === e.x && j?.share && res && true;
      if (same) ok++;
      else {
        bad++;
        console.error(`#${e.n}: receipt ${res ? res.verdict ?? "not ok" : "not found"}`);
      }
    }
    console.error(`receipts: ${ok} checked, ${bad} not`);
  }
}
if (/read\.m?[jt]s$/.test(process.argv[1] ?? "")) main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
export {
  LIVE,
  LOG_RPC,
  gaps,
  readPages,
  readPagesAny
};
/*! Bundled license information:

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
