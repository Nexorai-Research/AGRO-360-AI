// Assistant proposals (Prompt 13): the server-side record of a command card. HONEST SCOPE: the assistant tools run in the browser with the person's own token, so this RECORDS the
// approval and BINDS it to the hash of the parameters; it does not replace the API permissions of the command. The arguments are NEVER stored: only the tool, its version and tier,
// the hash and the sorted argument names. One person, one franchise: another person's (or franchise's) proposal is "not found". Every transition leaves an audit row (ids and hash only).
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { assistantToolPolicy } from '../domain/assistant-guard.ts';
import { getConversation } from './assistant-conversations.ts';
import { PROPOSAL_TTL_MS, argNames, argsProblem, decide, effectiveStatus, hashArgs, recordResult, refProblem } from '../domain/assistant-proposal.ts';
import type { ProposalConflictCode, ProposalDecision, ProposalOutcome, ProposalStatus } from '../domain/assistant-proposal.ts';

const invalid = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const notFound = (): DomainError => new DomainError('NOT_FOUND', 'proposal not found');
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'a signed-in person is required');
  return tx.ctx.actorId;
};

export interface Proposal {
  id: string;
  tool: string;
  toolVersion: number;
  tier: string;
  status: ProposalStatus;
  paramsHash: string;
  argNames: string[];
  conversationId: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  approvedAt: string | null;
  outcome: ProposalOutcome | null;
  ref: string | null;
  late: boolean;
  resultedAt: string | null;
}
/** A refusal the HTTP layer answers with 409 AFTER the transaction committed (EXPIRED and INVALIDATED are recorded, not rolled back). */
export interface ProposalConflict {
  code: ProposalConflictCode;
  message: string;
}
export interface ProposalTransition {
  proposal: Proposal;
  conflict?: ProposalConflict;
}

interface Row {
  id: string;
  tool: string;
  tool_version: number;
  tier: string;
  status: ProposalStatus;
  params_hash: string;
  arg_names: string[];
  conversation_id: string | null;
  created_at: Date;
  expires_at: Date;
  decided_at: Date | null;
  approved_at: Date | null;
  outcome: ProposalOutcome | null;
  result_ref: string | null;
  late: boolean;
  resulted_at: Date | null;
  now_ms: number;
}
const COLS = `id, tool, tool_version, tier, status, params_hash, arg_names, conversation_id, created_at, expires_at, decided_at, approved_at, outcome, result_ref, late, resulted_at,
  (extract(epoch from now()) * 1000)::float8 AS now_ms`;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const view = (r: Row): Proposal => ({
  id: r.id,
  tool: r.tool,
  toolVersion: r.tool_version,
  tier: r.tier,
  status: effectiveStatus({ status: r.status, expiresAt: r.expires_at.getTime() }, r.now_ms),
  paramsHash: r.params_hash,
  argNames: r.arg_names,
  conversationId: r.conversation_id,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
  decidedAt: iso(r.decided_at),
  approvedAt: iso(r.approved_at),
  outcome: r.outcome,
  ref: r.result_ref,
  late: r.late,
  resultedAt: iso(r.resulted_at),
});
const MESSAGES: Record<ProposalConflictCode, string> = {
  PROPOSAL_EXPIRED: 'this proposal has expired; ask again',
  PROPOSAL_CHANGED: 'the parameters changed after the card was shown; the approval is void',
  ALREADY_DECIDED: 'a different decision was already recorded',
  NOT_DECIDABLE: 'this proposal can no longer be decided',
  NOT_APPROVED: 'only an approved proposal can report a result',
  RESULT_ALREADY_RECORDED: 'a different result was already recorded',
};

async function load(tx: Tx, id: string, lock: boolean): Promise<Row> {
  if (!UUID_RE.test(id)) throw notFound();
  const r = await tx.query<Row>(`SELECT ${COLS} FROM ai.assistant_proposal WHERE id = $1 AND owner_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, actor(tx)]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}
const audit = (tx: Tx, action: string, p: Row, extra: Record<string, unknown> = {}): Promise<void> =>
  writeAudit(tx, {
    action: `ai.assistant.proposal.${action}`,
    targetType: 'ai.assistant_proposal',
    targetId: p.id,
    detail: { tool: p.tool, tier: p.tier, hash: p.params_hash, ...extra },
  });

export async function createProposal(tx: Tx, i: { tool: string; args: unknown; conversationId?: string }): Promise<Proposal> {
  const policy = assistantToolPolicy(i.tool);
  if (policy.tier === 'PROHIBITED') throw invalid('tool', 'unknown or prohibited tool');
  if (!policy.needsApproval) throw invalid('tool', 'this tool needs no approval');
  const problem = argsProblem(i.args);
  if (problem) throw invalid('args', problem);
  const args = i.args as Record<string, unknown>;
  if (i.conversationId !== undefined) await getConversation(tx, i.conversationId); // own conversation or "not found"
  const r = await tx.query<Row>(
    `INSERT INTO ai.assistant_proposal (tenant_id, id, owner_id, conversation_id, tool, tool_version, tier, params_hash, arg_names, expires_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, 1, $5, $6, $7, now() + ($8 || ' milliseconds')::interval) RETURNING ${COLS}`,
    [uuidv7(), actor(tx), i.conversationId ?? null, i.tool, policy.tier, hashArgs(args), argNames(args), String(PROPOSAL_TTL_MS)],
  );
  await audit(tx, 'created', r.rows[0]!, { conversationId: i.conversationId ?? null });
  return view(r.rows[0]!);
}

export async function getProposal(tx: Tx, id: string): Promise<Proposal> {
  return view(await load(tx, id, false));
}

export async function listProposals(tx: Tx, o: { status?: ProposalStatus; limit?: number }): Promise<{ items: Proposal[] }> {
  const limit = Math.min(Math.max(o.limit ?? 20, 1), 50);
  const r = await tx.query<Row>(`SELECT ${COLS} FROM ai.assistant_proposal WHERE owner_id = $1 ORDER BY created_at DESC, id DESC LIMIT 500`, [actor(tx)]);
  // the status filter uses the status a reader sees (a lapsed PROPOSED is EXPIRED), so it is applied after that is worked out
  const items = r.rows.map(view).filter((p) => o.status === undefined || p.status === o.status);
  return { items: items.slice(0, limit) };
}

/** Applies APPROVE or REJECT. The caller turns `conflict` into a 409 after the commit, so EXPIRED and INVALIDATED stay recorded. */
export async function decideProposal(tx: Tx, id: string, decision: ProposalDecision, args: unknown): Promise<ProposalTransition> {
  const problem = argsProblem(args);
  if (problem) throw invalid('args', problem);
  const row = await load(tx, id, true);
  const res = decide({ status: row.status, expiresAt: row.expires_at.getTime(), paramsHash: row.params_hash }, decision, hashArgs(args), row.now_ms);
  if (res.changed) {
    const approve = res.next === 'APPROVED';
    await tx.query(
      `UPDATE ai.assistant_proposal SET status = $2, decided_at = now(), approver_id = CASE WHEN $3::boolean THEN $4::uuid ELSE approver_id END, approved_at = CASE WHEN $3::boolean THEN now() ELSE approved_at END
        WHERE id = $1`,
      [row.id, res.next, approve, actor(tx)],
    );
    const action = ({ APPROVED: 'approved', REJECTED: 'rejected', INVALIDATED: 'invalidated', EXPIRED: 'expired' } as Record<string, string>)[res.next]!;
    await audit(tx, action, row);
  }
  const fresh = await load(tx, id, false);
  return { proposal: view(fresh), ...(res.conflict ? { conflict: { code: res.conflict, message: MESSAGES[res.conflict] } } : {}) };
}

/** Records how the command ended. Late (after the expiry) is recorded and flagged, never refused. */
export async function recordProposalResult(tx: Tx, id: string, outcome: ProposalOutcome, ref?: string): Promise<ProposalTransition> {
  const problem = refProblem(ref);
  if (problem) throw invalid('ref', problem);
  const row = await load(tx, id, true);
  const res = recordResult({ status: row.status, expiresAt: row.expires_at.getTime(), paramsHash: row.params_hash, late: row.late }, outcome, row.now_ms);
  if (res.changed) {
    await tx.query(`UPDATE ai.assistant_proposal SET status = $2, outcome = $2, result_ref = $3, late = $4, resulted_at = now() WHERE id = $1`, [
      row.id,
      outcome,
      ref ?? null,
      res.late,
    ]);
    await audit(tx, outcome === 'EXECUTED' ? 'executed' : 'failed', row, { late: res.late, ...(ref ? { ref } : {}) });
  }
  const fresh = await load(tx, id, false);
  return { proposal: view(fresh), ...(res.conflict ? { conflict: { code: res.conflict, message: MESSAGES[res.conflict] } } : {}) };
}
