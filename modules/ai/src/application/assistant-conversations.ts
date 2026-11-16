// Assistant conversations (Prompt 13, WP-13-02). Persists in schema `ai` only. A conversation belongs to ONE person in ONE franchise: the franchise comes from the row-level security of
// the transaction, the owner is checked in every query (a person never sees, reads or deletes another person's conversation: it is "not found"). Only plain turn text is stored and it is
// passed through `redact` first; tool results, approval tokens and secrets never reach this table.
import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);
const notFound = (): DomainError => fail('NOT_FOUND', 'conversation not found');
const invalid = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'a signed-in person is required');
  return tx.ctx.actorId;
};
const cid = (v: string): string => {
  if (!UUID_RE.test(v)) throw notFound();
  return v;
};

export const MAX_MESSAGE_CHARS = 8000;
export const MAX_PAGE = 100;
export const MAX_CONVERSATIONS_PER_PERSON = 200;
export type Redact = (text: string) => string;
type Kind = 'TEXT' | 'CLARIFICATION' | 'REFUSAL' | 'PROPOSAL';

export interface Conversation {
  id: string;
  title: string;
  status: 'ACTIVE' | 'ARCHIVED';
  language: string | null;
  messageCount: number;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface StoredMessage {
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  kind: Kind;
  createdAt: string;
}

interface Row {
  id: string;
  title: string;
  status: 'ACTIVE' | 'ARCHIVED';
  language: string | null;
  last_seq: number;
  summary: string | null;
  created_at: Date;
  updated_at: Date;
}
interface MsgRow {
  seq: number;
  role: 'user' | 'assistant';
  content: string;
  kind: Kind;
  created_at: Date;
}
const conv = (r: Row): Conversation => ({
  id: r.id,
  title: r.title,
  status: r.status,
  language: r.language,
  messageCount: r.last_seq,
  summary: r.summary,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});
const msg = (d: MsgRow): StoredMessage => ({ seq: d.seq, role: d.role, content: d.content, kind: d.kind, createdAt: d.created_at.toISOString() });
const COLS = 'id, title, status, language, last_seq, summary, created_at, updated_at';
const MSG_COLS = 'seq, role, content, kind, created_at';

const cleanTitle = (t: string, redact: Redact): string => {
  const s = redact(t).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!s) throw invalid('title', 'must not be empty');
  return s;
};

export async function createConversation(tx: Tx, i: { title?: string; language?: string }, redact: Redact = (t) => t): Promise<Conversation> {
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ai.conversation WHERE owner_id = $1 AND status = 'ACTIVE'`, [actor(tx)]);
  if (Number(n.rows[0]!.n) >= MAX_CONVERSATIONS_PER_PERSON) throw fail('CONVERSATION_LIMIT', 'too many open conversations; archive or delete some');
  if (i.language !== undefined && !['en', 'hi', 'mr', 'ja'].includes(i.language)) throw invalid('language', 'not supported');
  const r = await tx.query<Row>(
    `INSERT INTO ai.conversation (tenant_id, id, owner_id, title, language) VALUES (shared.current_tenant(), $1, $2, $3, $4) RETURNING ${COLS}`,
    [uuidv7(), actor(tx), i.title === undefined ? 'New conversation' : cleanTitle(i.title, redact), i.language ?? null],
  );
  return conv(r.rows[0]!);
}

export async function listConversations(tx: Tx, o: { status?: 'ACTIVE' | 'ARCHIVED'; limit?: number; before?: string }): Promise<{ items: Conversation[] }> {
  const limit = Math.min(Math.max(o.limit ?? 30, 1), MAX_PAGE);
  const r = await tx.query<Row>(
    `SELECT ${COLS} FROM ai.conversation WHERE owner_id = $1 AND status = $2 AND ($3::timestamptz IS NULL OR updated_at < $3) ORDER BY updated_at DESC LIMIT $4`,
    [actor(tx), o.status ?? 'ACTIVE', o.before ?? null, limit],
  );
  return { items: r.rows.map(conv) };
}

/** The owner's conversation or "not found": another person's, another franchise's and a missing one are indistinguishable. */
export async function getConversation(tx: Tx, id: string, lock = false): Promise<Conversation> {
  const r = await tx.query<Row>(`SELECT ${COLS} FROM ai.conversation WHERE id = $1 AND owner_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [cid(id), actor(tx)]);
  if (!r.rows[0]) throw notFound();
  return conv(r.rows[0]);
}

export async function renameConversation(tx: Tx, id: string, title: string, redact: Redact = (t) => t): Promise<Conversation> {
  const r = await tx.query<Row>(`UPDATE ai.conversation SET title = $3, updated_at = now() WHERE id = $1 AND owner_id = $2 RETURNING ${COLS}`, [
    cid(id),
    actor(tx),
    cleanTitle(title, redact),
  ]);
  if (!r.rows[0]) throw notFound();
  return conv(r.rows[0]);
}

export async function setConversationStatus(tx: Tx, id: string, status: 'ACTIVE' | 'ARCHIVED'): Promise<Conversation> {
  const r = await tx.query<Row>(`UPDATE ai.conversation SET status = $3, updated_at = now() WHERE id = $1 AND owner_id = $2 RETURNING ${COLS}`, [
    cid(id),
    actor(tx),
    status,
  ]);
  if (!r.rows[0]) throw notFound();
  return conv(r.rows[0]);
}

/** Deletes the conversation and its messages (cascade); its usage rows are kept, detached from it. The immutable audit rows (hashes and counts only) stay. Deleting twice is "not found". */
export async function deleteConversation(tx: Tx, id: string): Promise<void> {
  const c = await getConversation(tx, id, true);
  // the usage rows stay (they carry no text and count toward the limits); they are only detached from the conversation
  await tx.query(`UPDATE ai.assistant_usage SET conversation_id = NULL WHERE conversation_id = $1 AND actor_id = $2`, [c.id, actor(tx)]);
  await tx.query(`DELETE FROM ai.conversation WHERE id = $1 AND owner_id = $2`, [c.id, actor(tx)]);
}

/**
 * Appends one message. The conversation row is locked while the next number is taken, so two submissions at once are stored in order with different numbers. A message with a
 * `clientMsgId` already stored returns the stored one (`duplicate: true`) instead of a second copy: a retry never duplicates a turn. An archived conversation takes no new message.
 */
export async function appendMessage(
  tx: Tx,
  id: string,
  m: { role: 'user' | 'assistant'; content: string; kind?: Kind; clientMsgId?: string },
  redact: Redact = (t) => t,
): Promise<{ message: StoredMessage; duplicate: boolean }> {
  const c = await getConversation(tx, id, true);
  if (c.status !== 'ACTIVE') throw fail('CONVERSATION_ARCHIVED', 'this conversation is archived');
  const content = redact(m.content).trim();
  if (!content || content.length > MAX_MESSAGE_CHARS) throw invalid('content', `must be 1-${MAX_MESSAGE_CHARS} characters`);
  if (m.clientMsgId !== undefined) {
    if (m.clientMsgId.length < 8 || m.clientMsgId.length > 80) throw invalid('clientMsgId', '8-80 characters');
    const dup = await tx.query<MsgRow>(`SELECT ${MSG_COLS} FROM ai.conversation_message WHERE conversation_id = $1 AND client_msg_id = $2`, [
      c.id,
      m.clientMsgId,
    ]);
    if (dup.rows[0]) return { message: msg(dup.rows[0]), duplicate: true };
  }
  const next = c.messageCount + 1;
  const kind = m.kind ?? 'TEXT';
  const ins = await tx.query<{ created_at: Date }>(
    `INSERT INTO ai.conversation_message (tenant_id, conversation_id, seq, role, content, kind, client_msg_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6) RETURNING created_at`,
    [c.id, next, m.role, content, kind, m.clientMsgId ?? null],
  );
  await tx.query(`UPDATE ai.conversation SET last_seq = $2, updated_at = now() WHERE id = $1`, [c.id, next]);
  return { message: { seq: next, role: m.role, content, kind, createdAt: ins.rows[0]!.created_at.toISOString() }, duplicate: false };
}

/** A page of messages, oldest first. `afterSeq` continues from the last number seen; the page size is capped. */
export async function listMessages(
  tx: Tx,
  id: string,
  o: { afterSeq?: number; limit?: number },
): Promise<{ items: StoredMessage[]; nextAfterSeq: number | null }> {
  const c = await getConversation(tx, id);
  const limit = Math.min(Math.max(o.limit ?? 50, 1), MAX_PAGE);
  const r = await tx.query<MsgRow>(`SELECT ${MSG_COLS} FROM ai.conversation_message WHERE conversation_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`, [
    c.id,
    Math.max(0, o.afterSeq ?? 0),
    limit + 1,
  ]);
  const rows = r.rows.slice(0, limit);
  return { items: rows.map(msg), nextAfterSeq: r.rows.length > limit ? rows[rows.length - 1]!.seq : null };
}

/** The newest `n` messages, oldest first: what goes back into the model's context window. */
export async function recentMessages(tx: Tx, id: string, n: number): Promise<StoredMessage[]> {
  const c = await getConversation(tx, id);
  const r = await tx.query<MsgRow>(`SELECT ${MSG_COLS} FROM ai.conversation_message WHERE conversation_id = $1 ORDER BY seq DESC LIMIT $2`, [
    c.id,
    Math.min(Math.max(n, 1), MAX_PAGE),
  ]);
  return r.rows.reverse().map(msg);
}

export interface UsageRow {
  conversationId?: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costMicros: number | null;
  outcome: 'OK' | 'ERROR' | 'REFUSED' | 'BLOCKED';
  errorCategory?: string;
  intent?: string;
  securityFlags?: string[];
}
const whole = (n: number): number => Math.max(0, Math.round(n));
/** One row per model turn: counts and classes only, never text. */
export async function recordUsage(tx: Tx, u: UsageRow): Promise<void> {
  await tx.query(
    `INSERT INTO ai.assistant_usage (tenant_id, id, conversation_id, actor_id, model, input_tokens, output_tokens, latency_ms, cost_micros, outcome, error_category, intent, security_flags)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      uuidv7(),
      u.conversationId ?? null,
      actor(tx),
      u.model.slice(0, 80),
      whole(u.inputTokens),
      whole(u.outputTokens),
      whole(u.latencyMs),
      u.costMicros,
      u.outcome,
      u.errorCategory?.slice(0, 40) ?? null,
      u.intent?.slice(0, 40) ?? null,
      (u.securityFlags ?? []).slice(0, 10),
    ],
  );
}

export interface UsageSummary {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  byOutcome: Record<string, number>;
}
/** The franchise's usage over the last `days` days (tenant-wide by RLS); the latency percentiles are computed by the database from the real rows. */
export async function usageSummary(tx: Tx, days = 30): Promise<UsageSummary> {
  const d = String(Math.min(Math.max(Math.trunc(days), 1), 365));
  const t = await tx.query<{ turns: string; i: string; o: string; c: string | null; p50: number | null; p95: number | null }>(
    `SELECT count(*)::text AS turns, coalesce(sum(input_tokens),0)::text AS i, coalesce(sum(output_tokens),0)::text AS o, sum(cost_micros)::text AS c,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95
       FROM ai.assistant_usage WHERE created_at >= now() - ($1 || ' days')::interval`,
    [d],
  );
  const b = await tx.query<{ outcome: string; n: string }>(
    `SELECT outcome, count(*)::text AS n FROM ai.assistant_usage WHERE created_at >= now() - ($1 || ' days')::interval GROUP BY outcome`,
    [d],
  );
  const x = t.rows[0]!;
  return {
    turns: Number(x.turns),
    inputTokens: Number(x.i),
    outputTokens: Number(x.o),
    costMicros: x.c === null ? null : Number(x.c),
    p50Ms: x.p50 === null ? null : Math.round(x.p50),
    p95Ms: x.p95 === null ? null : Math.round(x.p95),
    byOutcome: Object.fromEntries(b.rows.map((r) => [r.outcome, Number(r.n)])),
  };
}

// ---- limits shared by every API instance -------------------------------------------------------------------------------------------------------------------------
/** Per-franchise ceilings on the assistant: tokens in the last hour and model turns in the last minute. Counted from ai.assistant_usage, so all API instances see the same numbers. */
export const ASSISTANT_SHARED_LIMITS = { maxTokensPerHour: 2_000_000, maxTurnsPerMinute: 120 } as const;

/** What the franchise used lately, from the real usage rows (tenant-wide by RLS): tokens in the last hour and turns (any outcome) in the last minute. */
export async function sharedUsageWindow(tx: Tx): Promise<{ tokensLastHour: number; turnsLastMinute: number }> {
  const r = await tx.query<{ t: string; n: string }>(
    `SELECT coalesce(sum(input_tokens + output_tokens) FILTER (WHERE created_at >= now() - interval '1 hour'), 0)::text AS t,
            count(*) FILTER (WHERE created_at >= now() - interval '1 minute')::text AS n
       FROM ai.assistant_usage WHERE created_at >= now() - interval '1 hour'`,
  );
  return { tokensLastHour: Number(r.rows[0]!.t), turnsLastMinute: Number(r.rows[0]!.n) };
}

/** Whether the franchise is over a shared ceiling, and which one. */
export async function checkSharedLimits(
  tx: Tx,
  limits: { maxTokensPerHour: number; maxTurnsPerMinute: number } = ASSISTANT_SHARED_LIMITS,
): Promise<{ ok: boolean; reason?: 'HOURLY_TOKEN_LIMIT' | 'REQUEST_RATE_LIMIT' }> {
  const w = await sharedUsageWindow(tx);
  if (w.tokensLastHour >= limits.maxTokensPerHour) return { ok: false, reason: 'HOURLY_TOKEN_LIMIT' };
  if (w.turnsLastMinute >= limits.maxTurnsPerMinute) return { ok: false, reason: 'REQUEST_RATE_LIMIT' };
  return { ok: true };
}
