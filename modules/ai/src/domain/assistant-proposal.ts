// Assistant command proposal: the pure state machine (Prompt 13). A proposal RECORDS and BINDS the approval of one command card to the hash of its parameters; the command itself
// still runs in the browser with the person's own token, so this never replaces API permissions. No I/O: the time is passed in (epoch ms).
import { payloadHash } from './approval.ts';

export type ProposalStatus = 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'INVALIDATED' | 'EXECUTED' | 'FAILED';
export type ProposalDecision = 'APPROVE' | 'REJECT';
export type ProposalOutcome = 'EXECUTED' | 'FAILED';
export type ProposalConflictCode = 'PROPOSAL_EXPIRED' | 'PROPOSAL_CHANGED' | 'ALREADY_DECIDED' | 'NOT_DECIDABLE' | 'NOT_APPROVED' | 'RESULT_ALREADY_RECORDED';

export const PROPOSAL_TTL_MS = 10 * 60_000;
export const MAX_ARGS_BYTES = 4096;
export const MAX_REF_CHARS = 80;

export interface ProposalState {
  status: ProposalStatus;
  /** Epoch ms. */
  expiresAt: number;
  paramsHash: string;
}

/** The status a reader sees: a proposal never decided and past its expiry is EXPIRED (the boundary instant itself is expired). */
export const effectiveStatus = (s: Pick<ProposalState, 'status' | 'expiresAt'>, now: number): ProposalStatus =>
  s.status === 'PROPOSED' && now >= s.expiresAt ? 'EXPIRED' : s.status;

export interface ProposalDecisionResult {
  /** The status after the decision (equal to the current one when nothing changes). */
  next: ProposalStatus;
  /** True when the stored status must be updated. */
  changed: boolean;
  /** Set when the HTTP answer is 409; `changed` may still be true (EXPIRED / INVALIDATED are recorded before the refusal). */
  conflict?: ProposalConflictCode;
}

/**
 * Applies a decision. `suppliedHash` is the hash of the arguments the person is looking at now.
 * - the same decision again is idempotent (APPROVE also after the command was reported; REJECT again after a rejection),
 * - the opposite decision after a decision is a conflict,
 * - a proposal past its expiry becomes EXPIRED,
 * - arguments whose hash differs from the stored one make the proposal INVALIDATED.
 */
export function decide(p: ProposalState, decision: ProposalDecision, suppliedHash: string, now: number): ProposalDecisionResult {
  const { status } = p;
  if (status === 'APPROVED' || status === 'EXECUTED' || status === 'FAILED') {
    return decision === 'APPROVE' ? { next: status, changed: false } : { next: status, changed: false, conflict: 'ALREADY_DECIDED' };
  }
  if (status === 'REJECTED') return decision === 'REJECT' ? { next: status, changed: false } : { next: status, changed: false, conflict: 'ALREADY_DECIDED' };
  if (status === 'EXPIRED') return { next: status, changed: false, conflict: 'PROPOSAL_EXPIRED' };
  if (status === 'INVALIDATED') return { next: status, changed: false, conflict: 'PROPOSAL_CHANGED' };
  // PROPOSED
  if (now >= p.expiresAt) return { next: 'EXPIRED', changed: true, conflict: 'PROPOSAL_EXPIRED' };
  if (suppliedHash !== p.paramsHash) return { next: 'INVALIDATED', changed: true, conflict: 'PROPOSAL_CHANGED' };
  return { next: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', changed: true };
}

export interface ProposalResultResult {
  next: ProposalStatus;
  changed: boolean;
  /** The result arrived at or after the expiry: it is recorded, but flagged. */
  late: boolean;
  conflict?: ProposalConflictCode;
}

/** Records how the command ended. Only from APPROVED and only once; the same outcome again is idempotent, a different one is a conflict. */
export function recordResult(
  p: ProposalState & { outcome?: ProposalOutcome | null; late?: boolean },
  outcome: ProposalOutcome,
  now: number,
): ProposalResultResult {
  if (p.status === 'EXECUTED' || p.status === 'FAILED') {
    return p.status === outcome
      ? { next: p.status, changed: false, late: p.late ?? false }
      : { next: p.status, changed: false, late: p.late ?? false, conflict: 'RESULT_ALREADY_RECORDED' };
  }
  if (p.status !== 'APPROVED') return { next: p.status, changed: false, late: false, conflict: 'NOT_APPROVED' };
  return { next: outcome, changed: true, late: now >= p.expiresAt };
}

/** The sorted argument NAMES: the only thing about the arguments that is stored besides their hash. */
export const argNames = (args: Record<string, unknown>): string[] => Object.keys(args).sort();

export const hashArgs = (args: unknown): string => payloadHash(args);

/** Plain object (not null, not an array) whose canonical JSON fits MAX_ARGS_BYTES. */
export function argsProblem(args: unknown): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'must be an object';
  let text: string;
  try {
    text = JSON.stringify(args);
  } catch {
    return 'is not valid JSON';
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_ARGS_BYTES) return `must be at most ${MAX_ARGS_BYTES} bytes`;
  return null;
}

export const refProblem = (ref: unknown): string | null => {
  if (ref === undefined) return null;
  if (typeof ref !== 'string') return 'must be text';
  if (ref.length > MAX_REF_CHARS) return `must be at most ${MAX_REF_CHARS} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(ref)) return 'must not contain control characters';
  return null;
};
