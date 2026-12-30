// r0's own hardware check of a model, the same code as r0's app, for the pages (bundled to web/check.js, loaded only
// when a person is about to order a locked job or to pay).
import { verifyModel } from '@r0/app/src/lib/verify.ts';
import { loadConfig } from '@r0/app/src/lib/api.ts';
/** the enclave key of `model` when the check passes in this browser now, and what was checked */
export async function trusted(model: string): Promise<{ key?: string; state: string; summary: string }> {
  const c = await loadConfig();
  const v: any = await verifyModel(c, model);
  return { key: v.state === 'verified' ? String(v.identity?.e2eeKey ?? '').toLowerCase() || undefined : undefined, state: v.state, summary: v.summary };
}
