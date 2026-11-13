// Database integrity checks (UC-400). Read-only questions the database must always answer "nothing wrong" to. A finding is one open row per check and subject; when a later run no longer finds it,
// it closes by itself. The platform never repairs data: a finding goes to a person, because the right fix (reverse, adjust, restore) is a business decision.
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, iso, notFound, optText } from './common.ts';

export interface Finding {
  subject: string;
  severity: 'CRITICAL' | 'WARNING';
  detail: Record<string, unknown>;
}
export interface IntegrityCheck {
  key: string;
  title: string;
  run(tx: Tx): Promise<Finding[]>;
}

const LIMIT = 200; // a broken table does not produce a million findings; the first 200 say enough

export const BUILT_IN: readonly IntegrityCheck[] = [
  {
    key: 'finance.journal_balanced',
    title: 'Every posted journal has equal debits and credits',
    run: async (tx) =>
      (
        await tx.query<{ id: string; d: string; c: string }>(
          `SELECT j.id, sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.tenant_id = j.tenant_id AND l.journal_id = j.id
            GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit) LIMIT ${LIMIT}`,
        )
      ).rows.map((r) => ({ subject: `journal ${r.id}`, severity: 'CRITICAL' as const, detail: { debit: r.d, credit: r.c } })),
  },
  {
    key: 'finance.journal_has_lines',
    title: 'Every posted journal has at least two lines',
    run: async (tx) =>
      (
        await tx.query<{ id: string; n: string }>(
          `SELECT j.id, count(l.id)::text AS n FROM finance.journal j LEFT JOIN finance.journal_line l ON l.tenant_id = j.tenant_id AND l.journal_id = j.id
            GROUP BY j.id HAVING count(l.id) < 2 LIMIT ${LIMIT}`,
        )
      ).rows.map((r) => ({ subject: `journal ${r.id}`, severity: 'CRITICAL' as const, detail: { lines: Number(r.n) } })),
  },
  {
    key: 'inventory.balance_matches_movements',
    title: 'Stock on hand equals the sum of its movements',
    run: async (tx) =>
      (
        await tx.query<{ w: string; s: string; b: string; oh: string; mv: string }>(
          `SELECT b.warehouse_id AS w, b.sku_id AS s, b.batch_id AS b, b.on_hand::text AS oh, coalesce(m.q, 0)::text AS mv
             FROM inventory.stock_balance b
             LEFT JOIN (SELECT warehouse_id, sku_id, batch_id, sum(qty_base) AS q FROM inventory.stock_movement GROUP BY 1, 2, 3) m
               ON m.warehouse_id = b.warehouse_id AND m.sku_id = b.sku_id AND m.batch_id = b.batch_id
            WHERE b.on_hand <> coalesce(m.q, 0) LIMIT ${LIMIT}`,
        )
      ).rows.map((r) => ({ subject: `stock ${r.w}/${r.s}/${r.b}`, severity: 'CRITICAL' as const, detail: { onHand: r.oh, movements: r.mv } })),
  },
  {
    key: 'shared.outbox_stuck',
    title: 'Business events are being published',
    run: async (tx) => {
      const r = (
        await tx.query<{ n: string; oldest: string | null }>(
          `SELECT count(*)::text AS n, min(created_at)::text AS oldest FROM shared.outbox_message WHERE published_at IS NULL AND created_at < now() - interval '1 hour'`,
        )
      ).rows[0]!;
      return Number(r.n) > 0 ? [{ subject: 'outbox', severity: 'WARNING' as const, detail: { waiting: Number(r.n), oldest: r.oldest } }] : [];
    },
  },
  {
    key: 'shared.idempotency_stuck',
    title: 'No request is stuck half done',
    run: async (tx) =>
      (
        await tx.query<{ scope: string; key: string }>(
          `SELECT scope, key FROM shared.idempotency_record WHERE status = 'IN_PROGRESS' AND created_at < now() - interval '15 minutes' LIMIT ${LIMIT}`,
        )
      ).rows.map((r) => ({ subject: `idempotency ${r.scope}/${r.key}`, severity: 'WARNING' as const, detail: { scope: r.scope } })),
  },
];

export interface RunSummary {
  id: string;
  checksRun: number;
  findings: number;
  opened: number;
  autoResolved: number;
  failedChecks: string[];
}

/** Runs the checks (the built-in ones and any the API layer registers for other modules), records the run and reconciles the findings. */
export async function runIntegrityChecks(tx: Tx, trigger: 'SCHEDULE' | 'MANUAL', extra: readonly IntegrityCheck[] = []): Promise<RunSummary> {
  const checks = [...BUILT_IN, ...extra];
  const runId = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const found: { key: string; f: Finding }[] = [];
  const failedChecks: string[] = [];
  const ran: string[] = [];
  for (const c of checks) {
    try {
      // a savepoint per check: one broken query (a table that is missing, a timeout) must not undo the others
      await tx.query('SAVEPOINT chk');
      const r = await c.run(tx);
      await tx.query('RELEASE SAVEPOINT chk');
      ran.push(c.key);
      for (const f of r) found.push({ key: c.key, f });
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT chk');
      failedChecks.push(c.key);
    }
  }
  await tx.query(`INSERT INTO integration.integrity_run (tenant_id, id, trigger, checks_run, findings) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    runId,
    trigger,
    ran.length,
    found.length,
  ]);
  for (const { key, f } of found) {
    await tx.query(
      `INSERT INTO integration.integrity_finding (tenant_id, id, run_id, check_key, severity, subject, detail) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (tenant_id, check_key, subject) WHERE status <> 'RESOLVED' DO UPDATE SET last_seen = now(), detail = EXCLUDED.detail, severity = EXCLUDED.severity`,
      [runId, key, f.severity, f.subject, JSON.stringify(f.detail)],
    );
  }
  const open = (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.integrity_finding WHERE run_id = $1 AND first_seen = last_seen`, [runId]))
    .rows[0]!.n;
  const keysFound = found.map((x) => `${x.key}\u0000${x.f.subject}`);
  const stale = (
    await tx.query<{ id: string; check_key: string; subject: string }>(
      `SELECT id, check_key, subject FROM integration.integrity_finding WHERE status <> 'RESOLVED' AND check_key = ANY($1::text[])`,
      [ran],
    )
  ).rows.filter((r) => !keysFound.includes(`${r.check_key}\u0000${r.subject}`));
  for (const s of stale)
    await tx.query(
      `UPDATE integration.integrity_finding SET status = 'RESOLVED', closed_at = now(), note = coalesce(note, 'no longer found by the check') WHERE id = $1`,
      [s.id],
    );
  await writeAudit(tx, {
    action: 'integration.integrity.run',
    targetType: 'integrity_run',
    targetId: runId,
    detail: { trigger, checksRun: ran.length, findings: found.length },
  });
  return { id: runId, checksRun: ran.length, findings: found.length, opened: Number(open), autoResolved: stale.length, failedChecks };
}

export interface FindingView {
  id: string;
  checkKey: string;
  severity: string;
  subject: string;
  detail: unknown;
  status: string;
  firstSeen: string | null;
  lastSeen: string | null;
  note: string | null;
}
export async function listFindings(tx: Tx, f: { status?: string; limit?: number }): Promise<FindingView[]> {
  const r = await tx.query(
    `SELECT id, check_key, severity, subject, detail, status, first_seen, last_seen, note FROM integration.integrity_finding
      WHERE ($1::text IS NULL OR status = $1) ORDER BY (severity = 'CRITICAL') DESC, last_seen DESC, id LIMIT $2`,
    [f.status ?? null, Math.min(Math.max(f.limit ?? 100, 1), 500)],
  );
  return r.rows.map((x) => ({
    id: x.id,
    checkKey: x.check_key,
    severity: x.severity,
    subject: x.subject,
    detail: x.detail,
    status: x.status,
    firstSeen: iso(x.first_seen),
    lastSeen: iso(x.last_seen),
    note: x.note ?? null,
  }));
}
export async function listIntegrityRuns(tx: Tx, limit = 30) {
  return (
    await tx.query(`SELECT id, trigger, checks_run, findings, started_at FROM integration.integrity_run ORDER BY started_at DESC, id DESC LIMIT $1`, [
      Math.min(Math.max(limit, 1), 100),
    ])
  ).rows.map((x) => ({
    id: x.id as string,
    trigger: x.trigger as string,
    checksRun: x.checks_run as number,
    findings: x.findings as number,
    startedAt: iso(x.started_at),
  }));
}
/** A person closes a finding. Acknowledged = known and being handled; resolved needs a note saying what was done. */
export async function closeFinding(tx: Tx, id: string, to: 'ACKNOWLEDGED' | 'RESOLVED', body: unknown): Promise<FindingView> {
  assertId(id, 'finding');
  const note = optText((body as Record<string, unknown> | null)?.note, 'note', 500);
  if (to === 'RESOLVED' && !note) throw new DomainError('VALIDATION_FAILED', 'note: say what was done');
  const r = await tx.query(
    `UPDATE integration.integrity_finding SET status = $2, note = coalesce($3, note), closed_by = $4, closed_at = CASE WHEN $2 = 'RESOLVED' THEN now() ELSE closed_at END
      WHERE id = $1 AND status <> 'RESOLVED' RETURNING id`,
    [id, to, note, tx.ctx.actorId],
  );
  if (!r.rows[0]) {
    const ex = await tx.query(`SELECT status FROM integration.integrity_finding WHERE id = $1`, [id]);
    if (!ex.rows[0]) throw notFound('finding');
    throw new DomainError('INVALID_TRANSITION', 'the finding is already resolved');
  }
  await writeAudit(tx, { action: `integration.integrity.${to.toLowerCase()}`, targetType: 'integrity_finding', targetId: id, detail: { note } });
  return (
    (await listFindings(tx, { limit: 500 })).find((x) => x.id === id) ?? (await listFindings(tx, { status: 'RESOLVED', limit: 500 })).find((x) => x.id === id)!
  );
}
