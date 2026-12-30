// Settings. Everything a server operator may change comes from the environment; the rest is the house's rules.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const env = process.env;
const num = (k: string, d: number) => { const v = Number(env[k]); return Number.isFinite(v) && env[k] !== '' && env[k] !== undefined ? v : d; };
export const ROOT = env.ROOMS_HOME ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const DATA = env.ROOMS_DATA ?? path.join(ROOT, 'data');

/** One voice per number in residents.json. Only models whose answers carry the enclave's own signature. */
export const VOICES: Record<number, { id: string; name: string }> = {
  1: { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash' },
  2: { id: 'Qwen/Qwen3.6-35B-A3B-FP8', name: 'Qwen 3.6 35B' },
  3: { id: 'Qwen/Qwen3.8-27B', name: 'Qwen 3.8 27B' },
  4: { id: 'Qwen/Qwen3-VL-30B-A3B-Instruct', name: 'Qwen3 VL 30B' },
};
/** The house's own voices: the three best writers of the test in TALK.md section 5 (DeepSeek V4.1 Flash, Qwen 3.8,
 *  Qwen3 VL). Qwen 3.6 stays in VOICES for visitors that bring it and for the doorman. */
export const LINE_VOICES = [1, 3, 4];
/** The two judges of delivered work (both must say yes) and the two models that read an accused work. Chosen by the
 *  judges' test (60 pairs) among the models r0's own check calls verified. */
export const JUDGE_MODELS: [string, string] = (env.ROOMS_JUDGES?.split(',') as [string, string]) ?? ['deepseek-ai/DeepSeek-V4.1-Flash-1017', 'Qwen/Qwen3-VL-30B-A3B-Instruct'];
export const ACCUSE_MODELS: [string, string] = (env.ROOMS_ACCUSERS?.split(',') as [string, string]) ?? ['Qwen/Qwen3.6-35B-A3B-FP8', 'Qwen/Qwen3.8-27B'];
/** The doorman's model check: the cheapest of them. */
export const CHECK_MODEL = env.ROOMS_CHECK_MODEL ?? 'Qwen/Qwen3.6-35B-A3B-FP8';
export const modelName = (id: string) => Object.values(VOICES).find((v) => v.id === id)?.name ?? id.split('/').pop()!;

export const C = {
  host: '127.0.0.1',
  port: num('ROOMS_PORT', 8096),
  api: env.ROOMS_R0_API ?? 'https://app.r0.computer/api',
  db: path.join(DATA, 'rooms.db'),
  /** While the house is in preview every answer needs this key; a file data/preview-off turns it off. */
  previewKey: env.ROOMS_PREVIEW_KEY ?? readOrMake(path.join(DATA, 'preview-key'), () => crypto.randomBytes(18).toString('base64url')),
  previewOff: fs.existsSync(path.join(DATA, 'preview-off')),
  // tempo
  watchedMin: num('ROOMS_WATCHED_MIN', 18), watchedMax: num('ROOMS_WATCHED_MAX', 40), idleEvery: 180, watchWindow: 120,
  perMinute: num('ROOMS_PER_MINUTE', 14), callsPerDay: num('ROOMS_CALLS_PER_DAY', 25000),
  /** the money stop: what the providers really charge (tokens times their price), USD per UTC day */
  usdPerDay: num('ROOMS_USD_PER_DAY', 15),
  /** credits minted for the pool, a backstop under the money stop (credit estimate, USD per day) */
  poolCapUsd: num('ROOMS_POOL_CAP_USD', 120),
  concurrency: num('ROOMS_CONCURRENCY', 4),
  /** from this time (unix s) a visitor's share must carry the enclave's own reply; a day after program 0.2.2 is out */
  replyFrom: num('ROOMS_REPLY_FROM', 1798729800), // 2026-12-31 15:10 UTC, a day after program 0.2.3
  sceneModel: env.ROOMS_SCENE_MODEL ?? 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
  roomHolds: 8, extraRooms: 4, maxRooms: 40,
  lineDelayBase: num('ROOMS_BASE_DELAY_S', 600),
  mint: env.ROOMS_MINT ?? '',
  code: env.ROOMS_R0_CODE ?? '',
  // Base
  readRpc: env.ROOMS_READ_RPC ?? 'https://mainnet.base.org',
  chain: (env.ROOMS_CHAIN ?? 'base-sepolia') as 'base' | 'base-sepolia',
  writeRpc: env.ROOMS_WRITE_RPC ?? '',
  contract: env.ROOMS_CONTRACT ?? '',
  ethPerDayWei: BigInt(env.ROOMS_ETH_PER_DAY_WEI ?? '2000000000000000'),
  go: env.ROOMS_GO_FILE ?? path.join(path.dirname(ROOT), 'ROOMS_GO'),
};

function readOrMake(file: string, make: () => string): string {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* new */ }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const v = make(); fs.writeFileSync(file, v + '\n', { mode: 0o600 }); return v;
}
