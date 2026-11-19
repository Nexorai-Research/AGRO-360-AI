// M14 delivery state (D3403 section 6). Pure. QUEUED -> SENT -> DELIVERED -> READ, or FAILED / BLOCKED / SUPPRESSED. Provider callbacks arrive late, twice and out of order, so a callback
// may only move a message FORWARD and repeating one changes nothing.
export type MessageStatus = 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SUPPRESSED' | 'BLOCKED';
const RANK: Readonly<Record<MessageStatus, number>> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4, SUPPRESSED: 4, BLOCKED: 4 };
const FINAL = new Set<MessageStatus>(['READ', 'SUPPRESSED', 'BLOCKED']);

/**
 * The status after a callback. A message already READ, SUPPRESSED or BLOCKED stays so; a callback that is older than what we know (DELIVERED after READ) is ignored;
 * FAILED can follow SENT (the provider reports a bounce later) but never overrides DELIVERED or READ.
 */
export function advance(current: MessageStatus, incoming: MessageStatus): MessageStatus {
  if (FINAL.has(current)) return current;
  if (incoming === current) return current;
  if (current === 'DELIVERED') return incoming === 'READ' ? 'READ' : current;
  if (current === 'FAILED') return incoming === 'SENT' || incoming === 'DELIVERED' || incoming === 'READ' ? incoming : current; // a late success after a failed attempt wins
  return RANK[incoming] > RANK[current] ? incoming : current;
}

export const MAX_ATTEMPTS = 3;
const BACKOFF_MINUTES = [1, 5, 30] as const;
/** Minutes to wait before attempt number `attempts + 1`; null once the attempts are used up (the message becomes FAILED). */
export function retryDelayMinutes(attempts: number): number | null {
  if (!Number.isInteger(attempts) || attempts < 1) return BACKOFF_MINUTES[0];
  return attempts >= MAX_ATTEMPTS ? null : BACKOFF_MINUTES[attempts - 1]!;
}
/** A provider error is worth retrying when it is a time-out, a rate limit or a 5xx; a rejected number or template is not. */
export function isTransientError(message: string): boolean {
  return (
    /timeout|timed out|econn|enotfound|temporar|rate.?limit|429|5\d\d|unavailable|try again/i.test(message) &&
    !/invalid|not.?approved|blocked|rejected|unregistered/i.test(message)
  );
}

/** Hard bounces and invalid numbers are suppressed for good (UC-248), a soft failure is not. */
export function isHardBounce(reason: string): boolean {
  return /hard.?bounce|invalid (number|address|recipient)|mailbox (does not exist|not found)|unknown user|not a whatsapp user|number does not exist/i.test(
    reason,
  );
}

/** Maps what a provider reports to our status. Unknown words are ignored (null) rather than guessed. */
export function statusFromProvider(word: string): MessageStatus | null {
  switch (word.trim().toLowerCase()) {
    case 'sent':
    case 'submitted':
    case 'accepted':
      return 'SENT';
    case 'delivered':
    case 'delivrd':
      return 'DELIVERED';
    case 'read':
    case 'seen':
      return 'READ';
    case 'failed':
    case 'undelivered':
    case 'undeliv':
    case 'rejected':
    case 'bounced':
    case 'expired':
      return 'FAILED';
    default:
      return null;
  }
}

/** Masks a phone number or e-mail for list views (UC-248 validation: personal data masked in the list). */
export function maskRecipient(v: string | null): string | null {
  if (!v) return null;
  const at = v.indexOf('@');
  if (at > 0) return `${v[0]}***${v.slice(at)}`;
  const digits = v.replace(/\D/g, '');
  return digits.length >= 4 ? `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}` : '****';
}
