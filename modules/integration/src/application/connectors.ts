// Connections to outside systems (D3401, UC-412, UC-425): the catalogue with certification, a franchise's connections, the governed way a call is made (idempotent, rate limited, circuit
// breaker, retries, unknown outcomes recorded), inbound messages (signature, replay window, dedupe, quarantine) and dead-letter replay.
import { DomainError, withTenant, writeAudit } from '#kernel';
import type { Pool, PlatformTx, RequestContext, Tx } from '#kernel';
import { BREAKER_AFTER, breakerMinutes, certify, circuitOpen, executeWithPolicy, providerRefFor } from '../domain/connector.ts';
import type { ConnectorAdapter, Manifest, ProviderHarness } from '../domain/connector.ts';
import { MANIFESTS, manifestOf } from '../domain/manifests.ts';
import { deriveSecret, verifySignature } from '../domain/webhook.ts';
import { assertId, bad, iso, notFound, obj, text } from './common.ts';

export type AdapterRegistry = ReadonlyMap<string, ConnectorAdapter>;

// ---- catalogue (UC-425) ----------------------------------------------------------------------------------------------------------------------------------------------------
export interface CatalogueEntry extends Manifest {
  certified: boolean;
  certifiedAt: string | null;
  certificationReport: unknown;
}
/** Every connector this build knows, with whether the current version passed certification. A connector that stays on this machine (a file, a task) needs none. */
export async function connectorCatalogue(tx: Tx | PlatformTx): Promise<CatalogueEntry[]> {
  const rows = (
    await tx.query<{ connector_key: string; version: string; passed: boolean; report: unknown; certified_at: Date }>(
      `SELECT DISTINCT ON (connector_key, version) connector_key, version, passed, report, certified_at FROM integration.connector_certification ORDER BY connector_key, version, certified_at DESC`,
    )
  ).rows;
  return MANIFESTS.map((m) => {
    const c = rows.find((r) => r.connector_key === m.key && r.version === m.version);
    return { ...m, certified: m.local || !!c?.passed, certifiedAt: c ? iso(c.certified_at) : null, certificationReport: c?.report ?? null };
  });
}
/** Platform operator: run the standard suite against the reference harness and record the result. */
export async function recordCertification(
  tx: PlatformTx,
  key: string,
  make: () => { adapter: ConnectorAdapter; harness: ProviderHarness },
  operation: string,
  input: Record<string, unknown>,
) {
  const m = manifestOf(key);
  if (!m) throw notFound('connector');
  const r = await certify(m, operation, input, make);
  await tx.query(`INSERT INTO integration.connector_certification (connector_key, version, passed, report, certified_by) VALUES ($1, $2, $3, $4::jsonb, $5)`, [
    key,
    m.version,
    r.passed,
    JSON.stringify(r.scenarios),
    tx.ctx.actorId,
  ]);
  return { key, version: m.version, ...r };
}

// ---- connections --------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface ConnectionView {
  id: string;
  connectorKey: string;
  name: string;
  environment: 'SANDBOX' | 'PRODUCTION';
  status: 'ACTIVE' | 'PAUSED' | 'DISABLED';
  config: Record<string, unknown>;
  credentialRef: string | null;
  enabledOps: string[];
  failureStreak: number;
  circuitOpenUntil: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  version: number;
}
const COLS = `id, connector_key, name, environment, status, config, credential_ref, enabled_ops, failure_streak, circuit_open_until, last_success_at, last_failure_at, version`;
const view = (r: Record<string, unknown>): ConnectionView => ({
  id: r.id as string,
  connectorKey: r.connector_key as string,
  name: r.name as string,
  environment: r.environment as ConnectionView['environment'],
  status: r.status as ConnectionView['status'],
  config: (r.config as Record<string, unknown>) ?? {},
  credentialRef: (r.credential_ref as string | null) ?? null,
  enabledOps: r.enabled_ops as string[],
  failureStreak: r.failure_streak as number,
  circuitOpenUntil: iso(r.circuit_open_until),
  lastSuccessAt: iso(r.last_success_at),
  lastFailureAt: iso(r.last_failure_at),
  version: r.version as number,
});

function parseConfig(m: Manifest, v: unknown): Record<string, unknown> {
  const o = obj(v);
  for (const k of Object.keys(o))
    if (!m.configFields.includes(k)) throw bad('config', `${k} is not a setting of ${m.key} (allowed: ${m.configFields.join(', ') || 'none'})`);
  for (const [k, x] of Object.entries(o)) if (typeof x !== 'string' || x.length > 200) throw bad('config', `${k} must be text of at most 200 characters`);
  // a value that looks like a secret does not belong in plain configuration
  for (const [k, x] of Object.entries(o))
    if (/key|secret|token|pass/i.test(k) || /^(sk_|rk_|AKIA|eyJ)/.test(String(x)))
      throw bad('config', `${k}: secrets are not stored here; give the name of the vault entry as credentialRef`);
  return o;
}

export async function createConnection(tx: Tx, body: unknown, serverSecret: string | null): Promise<ConnectionView & { inboundSecret?: string }> {
  const b = obj(body);
  const m = manifestOf(String(b.connectorKey ?? ''));
  if (!m) throw bad('connectorKey', 'is not a connector this server knows (see the catalogue)');
  const name = text(b.name, 'name', 2, 80);
  const environment = b.environment === 'PRODUCTION' ? 'PRODUCTION' : b.environment === undefined || b.environment === 'SANDBOX' ? 'SANDBOX' : null;
  if (!environment) throw bad('environment', 'must be SANDBOX or PRODUCTION');
  if (environment === 'PRODUCTION' && !(await connectorCatalogue(tx)).find((c) => c.key === m.key)!.certified)
    throw new DomainError('CONNECTOR_NOT_CERTIFIED', `${m.key} ${m.version} has not passed certification; use SANDBOX until it has`);
  const credentialRef = b.credentialRef === undefined || b.credentialRef === null || b.credentialRef === '' ? null : String(b.credentialRef);
  if (credentialRef !== null && !/^[a-z][a-z0-9_.:/-]{2,120}$/.test(credentialRef))
    throw bad('credentialRef', 'is a reference such as vault/payments/prod (lower case), not a secret value');
  if (m.auth !== 'NONE' && m.auth !== 'OPERATOR' && environment === 'PRODUCTION' && !credentialRef)
    throw bad('credentialRef', 'a production connection needs the reference of its credential');
  const ops = Array.isArray(b.enabledOps) ? b.enabledOps.map(String) : [...m.operations];
  for (const o of ops) if (!m.operations.includes(o)) throw bad('enabledOps', `${o} is not an operation of ${m.key}`);
  const id = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const r = await tx.query(
    `INSERT INTO integration.connection (tenant_id, id, connector_key, name, environment, config, credential_ref, enabled_ops, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::jsonb, $6, $7, $8) RETURNING ${COLS}`,
    [id, m.key, name, environment, JSON.stringify(parseConfig(m, b.config)), credentialRef, ops, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.connection.create',
    targetType: 'connection',
    targetId: id,
    detail: { connector: m.key, environment, credentialRef },
  });
  const v = view(r.rows[0]!);
  return m.webhookEvents.length > 0 && serverSecret ? { ...v, inboundSecret: deriveSecret(serverSecret, `inbound:${id}`, 1) } : v;
}
export async function listConnections(tx: Tx): Promise<ConnectionView[]> {
  return (await tx.query(`SELECT ${COLS} FROM integration.connection ORDER BY created_at DESC, id`)).rows.map(view);
}
export async function getConnection(tx: Tx, id: string): Promise<ConnectionView> {
  assertId(id, 'connection');
  const r = (await tx.query(`SELECT ${COLS} FROM integration.connection WHERE id = $1`, [id])).rows[0];
  if (!r) throw notFound('connection');
  return view(r);
}
export async function setConnectionStatus(tx: Tx, id: string, to: 'ACTIVE' | 'PAUSED' | 'DISABLED'): Promise<ConnectionView> {
  assertId(id, 'connection');
  const r = await tx.query(
    `UPDATE integration.connection SET status = $2, failure_streak = CASE WHEN $2 = 'ACTIVE' THEN 0 ELSE failure_streak END, circuit_open_until = CASE WHEN $2 = 'ACTIVE' THEN NULL ELSE circuit_open_until END,
            version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, to],
  );
  if (!r.rows[0]) throw notFound('connection');
  await writeAudit(tx, { action: `integration.connection.${to.toLowerCase()}`, targetType: 'connection', targetId: id });
  return view(r.rows[0]);
}
export async function rotateInboundSecret(tx: Tx, id: string, serverSecret: string | null): Promise<{ id: string; inboundSecret: string; version: number }> {
  if (!serverSecret) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'INTEGRATION_SECRET is not set');
  assertId(id, 'connection');
  const r = await tx.query<{ webhook_secret_version: number }>(
    `UPDATE integration.connection SET webhook_secret_version = webhook_secret_version + 1, version = version + 1 WHERE id = $1 RETURNING webhook_secret_version`,
    [id],
  );
  if (!r.rows[0]) throw notFound('connection');
  await writeAudit(tx, { action: 'integration.connection.rotate', targetType: 'connection', targetId: id });
  return { id, inboundSecret: deriveSecret(serverSecret, `inbound:${id}`, r.rows[0].webhook_secret_version), version: r.rows[0].webhook_secret_version };
}

// ---- the governed call ---------------------------------------------------------------------------------------------------------------------------------------------------------
export interface CallOutcome {
  runId: string;
  status: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'DEAD';
  replayed: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}
export interface CallDeps {
  adapters: AdapterRegistry;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  jitter?: () => number;
}
/** A result larger than 1 MB (a generated file) is returned to the caller but only described in the run record. */
const storable = (r: unknown): string => {
  const j = JSON.stringify(r ?? null);
  return j.length > 1_000_000 ? JSON.stringify({ omitted: 'the result is larger than 1 MB; it was returned to the caller and not stored' }) : j;
};
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Calls an outside system through its adapter under the connector's policy. The same (connection, operation, idempotency key) never reaches the provider twice: the stored outcome comes
 * back. A paused or disabled connection, an operation that is not switched on, an open circuit and the manifest's rate limit all refuse before any call is made.
 */
export async function callConnector(
  pool: Pool,
  ctx: RequestContext,
  deps: CallDeps,
  connectionId: string,
  operation: string,
  input: Record<string, unknown>,
  idempotencyKey: string,
  opts: { retry?: boolean } = {},
): Promise<CallOutcome> {
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) throw bad('idempotencyKey', 'must be 8 to 128 characters');
  const now = deps.now ?? (() => new Date());
  const claim = await withTenant(pool, ctx, async (tx) => {
    const c = (
      await tx.query<{
        connector_key: string;
        environment: 'SANDBOX' | 'PRODUCTION';
        status: string;
        config: Record<string, unknown>;
        credential_ref: string | null;
        enabled_ops: string[];
        circuit_open_until: Date | null;
      }>(
        `SELECT connector_key, environment, status, config, credential_ref, enabled_ops, circuit_open_until FROM integration.connection WHERE id = $1 FOR UPDATE`,
        [connectionId],
      )
    ).rows[0];
    if (!c) throw notFound('connection');
    const m = manifestOf(c.connector_key);
    if (!m) throw new DomainError('NOT_FOUND', 'the connector of this connection is no longer in this build');
    const prior = (
      await tx.query<{
        id: string;
        status: CallOutcome['status'] | 'RUNNING';
        result: unknown;
        error_code: string | null;
        error_message: string | null;
        started_at: Date;
      }>(
        `SELECT id, status, result, error_code, error_message, started_at FROM integration.connector_run WHERE connection_id = $1 AND operation = $2 AND idempotency_key = $3`,
        [connectionId, operation, idempotencyKey],
      )
    ).rows[0];
    if (prior) {
      if (prior.status === 'RUNNING' && now().getTime() - prior.started_at.getTime() < 120_000)
        throw new DomainError('IDEMPOTENCY_IN_PROGRESS', 'this call is still running');
      if (prior.status !== 'RUNNING' && !(opts.retry && (prior.status === 'UNKNOWN' || prior.status === 'DEAD')))
        return {
          done: {
            runId: prior.id,
            status: prior.status,
            replayed: true,
            ...(prior.result !== null ? { result: prior.result } : {}),
            ...(prior.error_code ? { error: { code: prior.error_code, message: prior.error_message ?? '' } } : {}),
          } as CallOutcome,
        };
    }
    if (c.status !== 'ACTIVE') throw new DomainError('CONNECTION_NOT_ACTIVE', `the connection is ${c.status.toLowerCase()}`);
    if (!c.enabled_ops.includes(operation)) throw new DomainError('OPERATION_NOT_ENABLED', `${operation} is not switched on for this connection`);
    if (circuitOpen(c.circuit_open_until, now()))
      throw new DomainError('CIRCUIT_OPEN', `calls are paused until ${c.circuit_open_until!.toISOString()} after repeated failures`);
    const recent = Number(
      (
        await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.connector_run WHERE connection_id = $1 AND started_at > $2`, [
          connectionId,
          new Date(now().getTime() - 60_000),
        ])
      ).rows[0]!.n,
    );
    if (recent >= m.rateLimitPerMinute) throw new DomainError('RATE_LIMITED', `${m.key} allows ${m.rateLimitPerMinute} calls a minute`);
    const providerRef = providerRefFor(connectionId, operation, idempotencyKey);
    const runId = prior
      ? prior.id
      : (
          await tx.query<{ id: string }>(
            `INSERT INTO integration.connector_run (tenant_id, id, connection_id, operation, idempotency_key, provider_ref, status, correlation_id) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, 'RUNNING', $5) RETURNING id`,
            [connectionId, operation, idempotencyKey, providerRef, ctx.correlationId],
          )
        ).rows[0]!.id;
    return { done: undefined, m, c, providerRef, runId };
  });
  if (claim.done) return claim.done;
  const adapter = deps.adapters.get(claim.m.key);
  if (!adapter) throw new DomainError('CONNECTOR_NOT_AVAILABLE', `no adapter for ${claim.m.key} is loaded on this server`);
  const t0 = Date.now();
  const out = await executeWithPolicy(
    adapter,
    operation,
    input,
    {
      providerRef: claim.providerRef,
      config: claim.c.config,
      credentialRef: claim.c.credential_ref,
      environment: claim.c.environment,
      tenantId: ctx.tenantId,
      timeoutMs: claim.m.timeoutMs,
    },
    { maxAttempts: claim.m.maxAttempts, sleep: deps.sleep ?? wait, ...(deps.jitter ? { jitter: deps.jitter } : {}) },
  );
  await withTenant(pool, ctx, async (tx) => {
    await tx.query(
      `UPDATE integration.connector_run SET status = $2, attempts = $3, result = $4::jsonb, error_code = $5, error_message = $6, finished_at = now(), duration_ms = $7 WHERE id = $1`,
      [
        claim.runId,
        out.status,
        out.attempts,
        out.status === 'SUCCEEDED' ? storable(out.result) : null,
        out.status === 'SUCCEEDED' ? null : out.code,
        out.status === 'SUCCEEDED' ? null : out.message,
        Date.now() - t0,
      ],
    );
    if (out.status === 'SUCCEEDED')
      await tx.query(`UPDATE integration.connection SET failure_streak = 0, circuit_open_until = NULL, last_success_at = now() WHERE id = $1`, [connectionId]);
    else if (out.status !== 'FAILED') {
      // a permanent refusal is the caller's mistake and says nothing about the provider's health; timeouts and exhausted retries do
      const streak = (
        await tx.query<{ failure_streak: number }>(
          `UPDATE integration.connection SET failure_streak = failure_streak + 1, last_failure_at = now() WHERE id = $1 RETURNING failure_streak`,
          [connectionId],
        )
      ).rows[0]!.failure_streak;
      const minutes = breakerMinutes(streak);
      if (minutes > 0)
        await tx.query(`UPDATE integration.connection SET circuit_open_until = $2 WHERE id = $1`, [connectionId, new Date(now().getTime() + minutes * 60_000)]);
    }
  });
  return out.status === 'SUCCEEDED'
    ? { runId: claim.runId, status: 'SUCCEEDED', replayed: false, result: out.result }
    : { runId: claim.runId, status: out.status, replayed: false, error: { code: out.code, message: out.message } };
}
export { BREAKER_AFTER };

export interface RunView {
  id: string;
  connectionId: string;
  operation: string;
  status: string;
  attempts: number;
  providerRef: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  durationMs: number | null;
}
export async function listConnectorRuns(tx: Tx, f: { connectionId?: string; status?: string; limit?: number }): Promise<RunView[]> {
  if (f.connectionId) assertId(f.connectionId, 'connection');
  return (
    await tx.query(
      `SELECT id, connection_id, operation, status, attempts, provider_ref, error_code, error_message, started_at, duration_ms FROM integration.connector_run
        WHERE ($1::uuid IS NULL OR connection_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY started_at DESC, id LIMIT $3`,
      [f.connectionId ?? null, f.status ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
    )
  ).rows.map((r) => ({
    id: r.id,
    connectionId: r.connection_id,
    operation: r.operation,
    status: r.status,
    attempts: r.attempts,
    providerRef: r.provider_ref,
    errorCode: r.error_code,
    errorMessage: r.error_message,
    startedAt: iso(r.started_at),
    durationMs: r.duration_ms,
  }));
}
/** Sends a DEAD or UNKNOWN run again with the same reference, so a provider that did process it recognises it. The input must be given again (it is not stored: it can hold personal data). */
export async function replayRun(pool: Pool, ctx: RequestContext, deps: CallDeps, runId: string, input: Record<string, unknown>): Promise<CallOutcome> {
  assertId(runId, 'run');
  const r = await withTenant(pool, ctx, async (tx) => {
    const x = (
      await tx.query<{ connection_id: string; operation: string; idempotency_key: string; status: string }>(
        `SELECT connection_id, operation, idempotency_key, status FROM integration.connector_run WHERE id = $1 FOR UPDATE`,
        [runId],
      )
    ).rows[0];
    if (!x) throw notFound('run');
    if (!['DEAD', 'UNKNOWN'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', 'only a dead or unknown run can be replayed');
    await writeAudit(tx, { action: 'integration.run.replay', targetType: 'connector_run', targetId: runId });
    return x;
  });
  return callConnector(pool, ctx, deps, r.connection_id, r.operation, input, r.idempotency_key, { retry: true });
}

// ---- inbound messages (D3401 s4) -----------------------------------------------------------------------------------------------------------------------------------------
export interface InboundHandler {
  /** Applies one verified, de-duplicated event. Throw `new DomainError('UNKNOWN_REFERENCE', ...)` to quarantine it. */
  handle(tx: Tx, connection: ConnectionView, event: { id: string; type: string; data: Record<string, unknown> }): Promise<void>;
}
export const INBOUND_TOLERANCE_SECONDS = 300;

/**
 * Verifies the signature over the RAW body and the timestamp window, stores the event once (a repeat of the provider's event id is acknowledged and ignored), then processes it. An event
 * that refers to something we do not know is quarantined for a person, not dropped. The answer is always quick: processing errors never make the provider retry for ever.
 */
export async function ingestInbound(
  pool: Pool,
  tenantId: string,
  connectionId: string,
  req: { timestamp: string | undefined; signature: string | undefined; rawBody: string },
  serverSecret: string | null,
  handler: InboundHandler,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ accepted: true; duplicate: boolean; status: 'PROCESSED' | 'QUARANTINED' | 'RECEIVED' }> {
  if (!serverSecret) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'INTEGRATION_SECRET is not set');
  const ctx: RequestContext = { tenantId, actorId: null, correlationId: 'inbound' };
  const conn = await withTenant(pool, ctx, async (tx) => {
    try {
      return (await tx.query(`SELECT ${COLS}, webhook_secret_version FROM integration.connection WHERE id = $1`, [connectionId])).rows[0];
    } catch {
      return undefined;
    }
  }).catch(() => undefined);
  const unauthorised = new DomainError('INBOUND_REJECTED', 'the message could not be verified');
  if (!conn) throw unauthorised;
  const c = view(conn);
  const ts = Number(req.timestamp);
  if (!Number.isInteger(ts) || !req.signature) throw unauthorised;
  if (
    !verifySignature(
      deriveSecret(serverSecret, `inbound:${connectionId}`, (conn as { webhook_secret_version?: number }).webhook_secret_version ?? 1),
      ts,
      req.rawBody,
      req.signature,
      nowSeconds,
      INBOUND_TOLERANCE_SECONDS,
    )
  )
    throw unauthorised;
  if (c.status !== 'ACTIVE') throw new DomainError('CONNECTION_NOT_ACTIVE', 'the connection is not active');
  let ev: { id?: unknown; type?: unknown; data?: unknown };
  try {
    ev = JSON.parse(req.rawBody);
  } catch {
    throw bad('body', 'must be JSON');
  }
  if (typeof ev.id !== 'string' || ev.id.length < 1 || ev.id.length > 200 || typeof ev.type !== 'string') throw bad('body', 'needs an id and a type');
  const event = { id: ev.id, type: ev.type, data: obj(ev.data) };
  const stored = await withTenant(
    pool,
    ctx,
    async (tx) =>
      (
        await tx.query<{ id: string }>(
          `INSERT INTO integration.inbound_event (tenant_id, id, connection_id, provider_event_id, event_type, payload) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4::jsonb)
         ON CONFLICT (tenant_id, connection_id, provider_event_id) DO NOTHING RETURNING id`,
          [connectionId, event.id, event.type, JSON.stringify(event.data)],
        )
      ).rows[0],
  );
  if (!stored) return { accepted: true, duplicate: true, status: 'PROCESSED' };
  return { accepted: true, duplicate: false, status: await processInbound(pool, ctx, c, stored.id, event, handler) };
}
async function processInbound(
  pool: Pool,
  ctx: RequestContext,
  c: ConnectionView,
  eventRowId: string,
  event: { id: string; type: string; data: Record<string, unknown> },
  handler: InboundHandler,
): Promise<'PROCESSED' | 'QUARANTINED' | 'RECEIVED'> {
  try {
    await withTenant(pool, ctx, async (tx) => {
      await handler.handle(tx, c, event);
      await tx.query(`UPDATE integration.inbound_event SET status = 'PROCESSED', processed_at = now(), error = NULL WHERE id = $1`, [eventRowId]);
    });
    return 'PROCESSED';
  } catch (e) {
    const quarantine = e instanceof DomainError && e.code === 'UNKNOWN_REFERENCE';
    await withTenant(pool, ctx, (tx) =>
      tx.query(`UPDATE integration.inbound_event SET status = $2, error = $3 WHERE id = $1`, [
        eventRowId,
        quarantine ? 'QUARANTINED' : 'RECEIVED',
        (e instanceof Error ? e.message : String(e)).slice(0, 400),
      ]),
    );
    return quarantine ? 'QUARANTINED' : 'RECEIVED';
  }
}
/** Events that arrived but could not be processed yet (a database blip) are tried again; quarantined ones wait for a person. */
export async function reprocessInbound(pool: Pool, ctx: RequestContext, handler: InboundHandler): Promise<{ tried: number; processed: number }> {
  const rows = await withTenant(
    pool,
    ctx,
    async (tx) =>
      (
        await tx.query<{ id: string; connection_id: string; provider_event_id: string; event_type: string; payload: Record<string, unknown> }>(
          `SELECT id, connection_id, provider_event_id, event_type, payload FROM integration.inbound_event WHERE status = 'RECEIVED' ORDER BY received_at LIMIT 100`,
        )
      ).rows,
  );
  let processed = 0;
  for (const r of rows) {
    const conn = await withTenant(pool, ctx, (tx) => getConnection(tx, r.connection_id));
    if ((await processInbound(pool, ctx, conn, r.id, { id: r.provider_event_id, type: r.event_type, data: r.payload }, handler)) === 'PROCESSED') processed++;
  }
  return { tried: rows.length, processed };
}
export async function listInbound(tx: Tx, f: { status?: string; limit?: number }) {
  if (f.status && !['RECEIVED', 'PROCESSED', 'QUARANTINED'].includes(f.status)) throw bad('status', 'must be RECEIVED, PROCESSED or QUARANTINED');
  return (
    await tx.query(
      `SELECT id, connection_id, provider_event_id, event_type, status, error, received_at, processed_at FROM integration.inbound_event WHERE ($1::text IS NULL OR status = $1) ORDER BY received_at DESC LIMIT $2`,
      [f.status ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
    )
  ).rows.map((r) => ({
    id: r.id as string,
    connectionId: r.connection_id as string,
    providerEventId: r.provider_event_id as string,
    type: r.event_type as string,
    status: r.status as string,
    error: (r.error as string | null) ?? null,
    receivedAt: iso(r.received_at),
    processedAt: iso(r.processed_at),
  }));
}
