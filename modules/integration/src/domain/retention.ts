// Retention (UC-405). Pure: the data classes the platform may delete by itself, their defaults and the floors no franchise can go below.
// What is NOT here is the point: accounting, stock and tax records are never deleted by a schedule (they have their own statutory periods and are append-only); a person's data is anonymised by
// the owning module through a deletion request, never removed.

export const CLASSES = ['JOB_RUN', 'WEBHOOK_DELIVERY', 'IDEMPOTENCY', 'SERVICE_SAMPLE', 'INTEGRITY_RUN', 'API_USAGE', 'BACKUP_JOB'] as const;
export type DataClass = (typeof CLASSES)[number];

export const DEFAULT_DAYS: Record<DataClass, number> = {
  JOB_RUN: 90,
  WEBHOOK_DELIVERY: 30,
  IDEMPOTENCY: 7,
  SERVICE_SAMPLE: 90,
  INTEGRITY_RUN: 180,
  API_USAGE: 365,
  BACKUP_JOB: 365,
};
/** Shortest period a franchise may set: a retry window, the SLO window and the audit trail depend on these. */
export const FLOOR_DAYS: Record<DataClass, number> = {
  JOB_RUN: 7,
  WEBHOOK_DELIVERY: 7,
  IDEMPOTENCY: 2,
  SERVICE_SAMPLE: 30,
  INTEGRITY_RUN: 30,
  API_USAGE: 30,
  BACKUP_JOB: 30,
};
export const CLASS_TITLES: Record<DataClass, string> = {
  JOB_RUN: 'Job run history',
  WEBHOOK_DELIVERY: 'Finished webhook deliveries',
  IDEMPOTENCY: 'Idempotency keys',
  SERVICE_SAMPLE: 'Service health samples',
  INTEGRITY_RUN: 'Integrity check runs',
  API_USAGE: 'API usage counters',
  BACKUP_JOB: 'Backup records',
};
export const isClass = (s: unknown): s is DataClass => typeof s === 'string' && (CLASSES as readonly string[]).includes(s);

/** Why a deletion request cannot run now, or null. */
export function blockedBecause(i: { legalHold: boolean; outstandingPaise: bigint }): 'LEGAL_HOLD' | 'OPEN_BALANCE' | null {
  if (i.legalHold) return 'LEGAL_HOLD';
  if (i.outstandingPaise !== 0n) return 'OPEN_BALANCE';
  return null;
}
