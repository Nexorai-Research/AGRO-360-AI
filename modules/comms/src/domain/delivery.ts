// Delivery policy: how a provider failure is classified and when the next attempt happens. Pure, no I/O.
//  - PERMANENT: the provider refused the message for good (bad number, blocked sender). Retrying cannot help, so the message is FAILED at once.
//  - TRANSIENT: a temporary problem (timeout before the provider answered with a refusal, throttling, 5xx). Retried with exponential backoff, up to MAX_ATTEMPTS.
//  - UNKNOWN: the provider may have accepted the message. It is NOT retried (that could send it twice); it becomes UNKNOWN for an operator.
// A plain Error from an adapter counts as TRANSIENT, which is the behaviour the outbox always had.

export type FailureKind = 'PERMANENT' | 'TRANSIENT' | 'UNKNOWN';

export class ProviderError extends Error {
  readonly kind: FailureKind;
  /** A provider-suggested wait (for example Retry-After on throttling), in seconds. */
  readonly retryAfterSeconds: number | undefined;
  constructor(kind: FailureKind, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const MAX_ATTEMPTS = 3;
export const BACKOFF_BASE_SECONDS = 600; // 10 minutes after the first failure, then 20, 40 ... (the first wait is what the outbox always used)
export const BACKOFF_CAP_SECONDS = 6 * 3600;
/** A message claimed longer ago than this is a dead worker's (provider calls time out well before). */
export const STALE_CLAIM_SECONDS = 300;

export const classify = (e: unknown): FailureKind => (e instanceof ProviderError ? e.kind : 'TRANSIENT');

/** Seconds to wait after `failedAttempts` failures (1 = the first one). A provider's own Retry-After wins when it is longer. */
export function retryDelaySeconds(failedAttempts: number, providerHint?: number): number {
  const base = Math.min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** Math.max(0, failedAttempts - 1));
  return Math.max(base, Math.min(providerHint ?? 0, BACKOFF_CAP_SECONDS));
}

export interface AttemptDecision {
  status: 'QUEUED' | 'FAILED' | 'UNKNOWN';
  failureClass: 'PERMANENT' | 'TRANSIENT' | 'UNKNOWN' | 'EXHAUSTED';
  delaySeconds: number | null;
}
/** What happens to a message after a failed attempt. `attemptsDone` includes the attempt that just failed. */
export function decideAfterFailure(kind: FailureKind, attemptsDone: number, providerHint?: number): AttemptDecision {
  if (kind === 'PERMANENT') return { status: 'FAILED', failureClass: 'PERMANENT', delaySeconds: null };
  if (kind === 'UNKNOWN') return { status: 'UNKNOWN', failureClass: 'UNKNOWN', delaySeconds: null };
  if (attemptsDone >= MAX_ATTEMPTS) return { status: 'FAILED', failureClass: 'EXHAUSTED', delaySeconds: null };
  return { status: 'QUEUED', failureClass: 'TRANSIENT', delaySeconds: retryDelaySeconds(attemptsDone, providerHint) };
}
