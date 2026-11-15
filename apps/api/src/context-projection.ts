// Business Context Engine: the stored projection of tenant-wide aggregates (Prompt 12). Each projection is what the OWNING module's read port returned, kept in reporting.context_projection so a context read
// does not recompute it and so its real age and lag can be shown. It is derived data: rebuilt from the owners' records, never edited, never used for a consequential action, and only served to a person who
// holds every permission the aggregate needs and may see every branch (a branch-limited person is always read live, with their own scope).
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { log } from '#observability';
import { cashPosition, taxSummary, PROJECTED_KINDS, PROJECTION_VERSION, afterFailure, limitRows, refreshDecision } from '#reporting';
import type { ContextKind, ProjectionRow } from '#reporting';
import { payablesDue } from '#procurement';
import { receivablesReconciliation } from '#credit';
import { openComplianceAlerts } from '#compliance';
import { payrollOutlook } from '#hr';
import { deliverySummary } from '#comms';
import { reportAccess, systemWho } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';

export type ProjectedKind =
  'finance.position' | 'finance.payables' | 'finance.reconciliation' | 'tax.summary' | 'compliance.alerts' | 'payroll.outlook' | 'comms.delivery';
export interface KindSpec {
  /** Every one of these is needed to see the aggregate (what the aggregate contains decides this, not the route). */
  perms: readonly string[];
  /** The owner's port has no branch filter: only a person who may see every branch gets it. */
  unscopedOnly: boolean;
  compute(tx: Tx, w: Who): Promise<{ data: unknown; truncated?: boolean }>;
}
export const SPECS: Readonly<Record<ProjectedKind, KindSpec>> = {
  'finance.position': {
    perms: ['reports.receivables', 'reports.financial'],
    unscopedOnly: false,
    compute: async (tx, w) => ({ data: await cashPosition(tx, reportAccess(w)) }),
  },
  'finance.payables': { perms: ['reports.financial'], unscopedOnly: false, compute: async (tx, w) => ({ data: await payablesDue(tx, { scope: w.scope }) }) },
  'finance.reconciliation': { perms: ['finance.account.view'], unscopedOnly: true, compute: async (tx) => ({ data: await receivablesReconciliation(tx) }) },
  'tax.summary': { perms: ['reports.financial'], unscopedOnly: false, compute: async (tx, w) => ({ data: await taxSummary(tx, reportAccess(w), {}) }) },
  'compliance.alerts': {
    perms: ['compliance.registers.view'],
    unscopedOnly: false,
    compute: async (tx) => {
      const all = await openComplianceAlerts(tx, 30);
      const { rows, truncated } = limitRows(all, 50);
      return { data: { total: all.length, items: rows }, truncated };
    },
  },
  'payroll.outlook': { perms: ['hr.salary.view'], unscopedOnly: false, compute: async (tx, w) => ({ data: await payrollOutlook(tx, w.scope) }) },
  'comms.delivery': { perms: ['crm.greeting.manage'], unscopedOnly: false, compute: async (tx) => ({ data: await deliverySummary(tx) }) },
};

interface StoredRow extends ProjectionRow {
  data: unknown;
  sourceEventAt: string | null;
  lastError: string | null;
}
export async function readProjection(tx: Tx, kind: ContextKind): Promise<StoredRow | null> {
  const r = await tx.query(
    `SELECT status, data, projected_at, source_event_id::text AS source_event_id, source_event_at, failure_count, last_error FROM reporting.context_projection WHERE kind = $1`,
    [kind],
  );
  const x = r.rows[0];
  if (!x) return null;
  return {
    status: x.status,
    data: x.data,
    projectedAt: x.projected_at ? new Date(x.projected_at).toISOString() : null,
    sourceEventId: x.source_event_id ?? null,
    sourceEventAt: x.source_event_at ? new Date(x.source_event_at).toISOString() : null,
    failureCount: x.failure_count,
    lastError: x.last_error ?? null,
  };
}

async function latestEvent(tx: Tx): Promise<{ id: string; at: string } | null> {
  const r = await tx.query<{ id: string; at: Date }>(`SELECT id::text AS id, created_at AS at FROM shared.outbox_message ORDER BY id DESC LIMIT 1`);
  return r.rows[0] ? { id: r.rows[0].id, at: new Date(r.rows[0].at).toISOString() } : null;
}
/** Changes after the projection read the owner: how many (counted up to 1001) and how long the oldest has been waiting. */
export async function pendingSince(tx: Tx, eventId: string | null): Promise<{ count: number; lagSeconds: number }> {
  const r = await tx.query<{ n: number; lag: string | null }>(
    `SELECT count(*)::int AS n, extract(epoch FROM (clock_timestamp() - min(created_at)))::text AS lag
       FROM (SELECT created_at FROM shared.outbox_message WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT 1001) q`,
    [eventId],
  );
  const x = r.rows[0]!;
  return { count: x.n, lagSeconds: x.n > 0 && x.lag !== null ? Math.max(0, Math.round(Number(x.lag))) : 0 };
}

export interface RefreshResult {
  refreshed: string[];
  skipped: string[];
  failed: string[];
  quarantined: string[];
}
const nowOf = async (tx: Tx): Promise<string> => new Date((await tx.query<{ t: Date }>(`SELECT clock_timestamp() AS t`)).rows[0]!.t).toISOString();

/**
 * Reads the owners again for the projections that are due and stores the result. Safe to run any number of times and from several workers: each projection is recomputed from the owner's records,
 * so a duplicate or out-of-order change can only cause an extra read. A read that fails is rolled back on its own (savepoint), recorded (class name only), retried, and QUARANTINED after
 * MAX_PROJECTION_FAILURES in a row; a quarantined projection waits for `rebuildProjections`. The change watermark is taken BEFORE the read, so a change that lands during the read counts as pending.
 */
export async function refreshProjections(tx: Tx, o: { force?: boolean; kinds?: readonly ProjectedKind[] } = {}): Promise<RefreshResult> {
  const out: RefreshResult = { refreshed: [], skipped: [], failed: [], quarantined: [] };
  const who = systemWho();
  const now = await nowOf(tx);
  const latest = await latestEvent(tx);
  for (const kind of o.kinds ?? PROJECTED_KINDS) {
    const row = await readProjection(tx, kind);
    let decision = refreshDecision(kind, row, latest?.id ?? null, now);
    if (o.force) decision = 'REFRESH';
    if (decision === 'QUARANTINED') {
      out.quarantined.push(kind);
      continue;
    }
    if (decision === 'SKIP') {
      out.skipped.push(kind);
      continue;
    }
    await tx.query('SAVEPOINT context_projection');
    try {
      const r = await SPECS[kind as ProjectedKind].compute(tx, who);
      await tx.query(
        `INSERT INTO reporting.context_projection (tenant_id, kind, status, data, projected_at, source_event_id, source_event_at, projection_version, failure_count, last_error, updated_at)
         VALUES (shared.current_tenant(), $1, 'OK', $2::jsonb, $3, $4, $5, $6, 0, NULL, now())
         ON CONFLICT (tenant_id, kind) DO UPDATE SET status = 'OK', data = EXCLUDED.data, projected_at = EXCLUDED.projected_at, source_event_id = EXCLUDED.source_event_id,
           source_event_at = EXCLUDED.source_event_at, projection_version = EXCLUDED.projection_version, failure_count = 0, last_error = NULL, updated_at = now()`,
        [kind, JSON.stringify({ value: r.data, truncated: r.truncated ?? false }), now, latest?.id ?? null, latest?.at ?? null, PROJECTION_VERSION],
      );
      await tx.query('RELEASE SAVEPOINT context_projection');
      out.refreshed.push(kind);
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT context_projection');
      await tx.query('RELEASE SAVEPOINT context_projection');
      const next = afterFailure(o.force ? 0 : (row?.failureCount ?? 0));
      const cls = (e instanceof Error ? e.name : 'Error').slice(0, 120);
      await tx.query(
        `INSERT INTO reporting.context_projection (tenant_id, kind, status, projection_version, failure_count, last_error, updated_at)
         VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, now())
         ON CONFLICT (tenant_id, kind) DO UPDATE SET status = EXCLUDED.status, failure_count = EXCLUDED.failure_count, last_error = EXCLUDED.last_error, updated_at = now()`,
        [kind, next.status, PROJECTION_VERSION, next.failureCount, cls],
      );
      log('warn', 'context projection failed', { kind, error: cls, failures: next.failureCount });
      if (next.status === 'QUARANTINED') {
        out.quarantined.push(kind);
        await writeAudit(tx, {
          action: 'context.projection.quarantined',
          targetType: 'reporting.context_projection',
          outcome: 'FAILED',
          detail: { kind, failures: next.failureCount },
        });
      } else out.failed.push(kind);
    }
  }
  return out;
}

/** A controlled, audited rebuild: reads the owners again for the named projections (all when none are named), including quarantined ones, and starts their failure count again. */
export async function rebuildProjections(tx: Tx, kinds?: readonly string[]): Promise<RefreshResult> {
  const wanted = kinds && kinds.length > 0 ? kinds : [...PROJECTED_KINDS];
  for (const k of wanted)
    if (!PROJECTED_KINDS.includes(k as ContextKind))
      throw new DomainError('VALIDATION_FAILED', `kinds: "${k}" has no projection`, { errors: [{ field: 'kinds', message: `"${k}" has no projection` }] });
  const r = await refreshProjections(tx, { force: true, kinds: wanted as ProjectedKind[] });
  await writeAudit(tx, {
    action: 'context.projection.rebuild',
    targetType: 'reporting.context_projection',
    detail: { kinds: wanted, refreshed: r.refreshed.length, failed: r.failed.length, quarantined: r.quarantined.length },
  });
  return r;
}

export interface ProjectionStatusView {
  kind: string;
  status: 'OK' | 'FAILED' | 'QUARANTINED' | 'MISSING';
  projectedAt: string | null;
  ageSeconds: number | null;
  pendingEvents: number | null;
  lagSeconds: number | null;
  failureCount: number;
  lastError: string | null;
}
/** Operational view: what is stored, how old, how far behind, and what is failing. Metadata only; no business figure. */
export async function projectionStatus(tx: Tx): Promise<ProjectionStatusView[]> {
  const now = Date.parse(await nowOf(tx));
  const out: ProjectionStatusView[] = [];
  for (const kind of PROJECTED_KINDS) {
    const row = await readProjection(tx, kind);
    if (!row) {
      out.push({ kind, status: 'MISSING', projectedAt: null, ageSeconds: null, pendingEvents: null, lagSeconds: null, failureCount: 0, lastError: null });
      continue;
    }
    const pend = row.status === 'OK' ? await pendingSince(tx, row.sourceEventId) : null;
    out.push({
      kind,
      status: row.status,
      projectedAt: row.projectedAt,
      ageSeconds: row.projectedAt ? Math.max(0, Math.round((now - Date.parse(row.projectedAt)) / 1000)) : null,
      pendingEvents: pend ? pend.count : null,
      lagSeconds: pend ? pend.lagSeconds : null,
      failureCount: row.failureCount,
      lastError: row.lastError,
    });
  }
  return out;
}
