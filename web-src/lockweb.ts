// The lock, the work statements and a person's keys, for the pages (bundled to web/lock.js).
export * as K from '../src/lock/lock.ts';
export * as W from '../src/lock/work.ts';
export { Keys, newSecret, toWords, fromWords, work } from '../program/src/keys.ts';
export { canonical } from '../src/shared.ts';
export { qr } from './qr.js';
