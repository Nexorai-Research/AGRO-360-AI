import { randomBytes } from 'node:crypto';

let lastMs = 0;
let seq = 0;

/**
 * UUIDv7 (RFC 9562): 48-bit unix-ms timestamp + randomness. Time-ordered ids keep B-tree inserts local (SAD section 7.2).
 * Without an explicit timestamp the ids are also strictly increasing inside one process (RFC 9562 section 6.2, method 1: a 12-bit counter in the first random
 * field). Several rows written in the same millisecond (the photos of one visit, the lines of one document) therefore sort in the order they were created,
 * which `ORDER BY created_at, id` relies on when a transaction gives them all the same `created_at`.
 */
export function uuidv7(nowMs?: number): string {
  const b = randomBytes(16);
  let ms: number;
  let counter: number;
  if (nowMs !== undefined) {
    ms = nowMs; // the caller chose the time (tests, imports): keep it exactly
    counter = ((b[6] ?? 0) << 8) | (b[7] ?? 0);
  } else {
    ms = Date.now();
    if (ms > lastMs) {
      lastMs = ms;
      seq = ((b[6] ?? 0) << 3) & 0x7ff; // random start in the lower half so the counter has room to count up
    } else {
      seq++; // same millisecond, or the clock stepped back: carry on from the last id
      if (seq > 0xfff) {
        lastMs++;
        seq = 0;
      }
    }
    ms = lastMs;
    counter = seq;
  }
  const ts = BigInt(ms);
  b[0] = Number((ts >> 40n) & 0xffn);
  b[1] = Number((ts >> 32n) & 0xffn);
  b[2] = Number((ts >> 24n) & 0xffn);
  b[3] = Number((ts >> 16n) & 0xffn);
  b[4] = Number((ts >> 8n) & 0xffn);
  b[5] = Number(ts & 0xffn);
  b[6] = 0x70 | ((counter >> 8) & 0x0f);
  b[7] = counter & 0xff;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
