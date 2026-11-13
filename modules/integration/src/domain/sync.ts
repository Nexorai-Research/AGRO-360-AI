// Offline work and sync (UC-274, 391-396, 408, 409). Pure rules: how an error becomes a status, version comparison, the pull cursor, the shape of an operation.
// The invariant that shapes everything here: money and stock are never merged by "last write wins". An operation is applied once through the owning module's own command; if that command
// refuses, the operation becomes a conflict that a person resolves, and it is never dropped or overwritten silently.

export type OpStatus = 'APPLIED' | 'CONFLICT' | 'REJECTED' | 'DISCARDED';
export type ConflictPolicy = 'MANUAL_REVIEW' | 'SERVER_WINS' | 'REJECT';

/** Errors that mean "this operation can never succeed as sent": a person fixing the data on the server will not help. */
const REJECT_CODES = new Set(['VALIDATION', 'VALIDATION_FAILED', 'FORBIDDEN', 'IDEMPOTENCY_KEY_REUSED', 'UNKNOWN_KIND', 'OP_ID_REUSED', 'MODULE_NOT_ENABLED']);
/** Errors that mean the server's state differs from what the device saw: stock sold meanwhile, a locked period, a duplicate. A person decides. */
export function classify(code: string): { status: 'CONFLICT' | 'REJECTED'; policy: ConflictPolicy } {
  if (REJECT_CODES.has(code)) return { status: 'REJECTED', policy: 'REJECT' };
  return { status: 'CONFLICT', policy: 'MANUAL_REVIEW' };
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
export const validVersion = (v: unknown): v is string => typeof v === 'string' && SEMVER.test(v) && v.length <= 20;
export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (!x || !y) throw new Error('not a version');
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}
/** The server refuses an app older than the franchise's minimum (UC-408). An app that reports no version is treated as too old when a minimum is set. */
export const tooOld = (appVersion: string | null | undefined, minimum: string): boolean =>
  minimum !== '0.0.0' && (!appVersion || !validVersion(appVersion) || compareVersions(appVersion, minimum) < 0);

export const OP_ID = /^[A-Za-z0-9._:-]{16,128}$/;
export const DEVICE_ID = /^[A-Za-z0-9._:-]{8,64}$/;
export const MAX_PAYLOAD_BYTES = 256 * 1024;

export interface OpInput {
  clientOpId: string;
  seq: number;
  kind: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}
/** A reason the operation is malformed, or null. These never reach the owning module. */
export function opProblem(o: unknown): string | null {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return 'must be an object';
  const x = o as Record<string, unknown>;
  if (typeof x.clientOpId !== 'string' || !OP_ID.test(x.clientOpId)) return 'clientOpId must be 16-128 characters of letters, digits and . _ : -';
  if (typeof x.seq !== 'number' || !Number.isInteger(x.seq) || x.seq < 0) return 'seq must be a whole number from 0';
  if (typeof x.kind !== 'string' || !/^[A-Z][A-Z0-9_]{2,40}$/.test(x.kind)) return 'kind must be an upper-case name';
  if (typeof x.payload !== 'object' || x.payload === null || Array.isArray(x.payload)) return 'payload must be an object';
  if (JSON.stringify(x.payload).length > MAX_PAYLOAD_BYTES) return 'payload is larger than 256 KB';
  const t = typeof x.createdAt === 'string' ? Date.parse(x.createdAt) : NaN;
  if (Number.isNaN(t)) return 'createdAt must be a date and time';
  return null;
}

// ---- pull cursor ----------------------------------------------------------------------------------------------------------------------------------------------------
/** A position in a change feed: the time (as the database prints it, microseconds included) and id of the last row the device has. Opaque to the device. */
export const encodeCursor = (at: string, id: string): string => Buffer.from(`${at}|${id}`).toString('base64url');
const TS = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)$/;
export function decodeCursor(c: string | undefined): { at: string; id: string } | null {
  if (!c) return null;
  try {
    const [t, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
    if (!t || !TS.test(t) || !id || !/^[0-9a-f-]{36}$/.test(id)) return null;
    return { at: t, id };
  } catch {
    return null;
  }
}
