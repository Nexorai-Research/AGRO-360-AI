// WP-T3b monitoring consumer (R1 condition 4): "an EXECUTED assistant proposal without its execute_ok event" as a check of the platform's existing integrity run (UC-400,
// modules/integration/src/application/integrity.ts). Nothing new is invented: the integrity run is scheduled per franchise by the API scheduler, records a CRITICAL finding per proposal,
// closes it by itself when it is no longer found, and an open CRITICAL finding raises the existing "integrity" alert (modules/integration/src/application/alerts.ts).
// The shape is the integration module's IntegrityCheck (key, title, run); it is declared structurally here so that this module does not import the integration module.
//
// How it reads: the proposal tables are person-scoped by row security, and a job has no person. The check reads in the feature's existing SERVICE mode ('sweep'), which the database
// limits to reading plus the two fixed service operations; this check only SELECTs ids and times through the security_invoker view of migration 0101, inside the franchise of the job
// (the tenant policy still applies), and puts the previous settings back before it returns, so no later statement of the run is in service mode. It reports no payload, no display, no
// person and no business reference: only the proposal id and when it was executed.
import type { Tx } from '#kernel';

export interface AssistantIntegrityFinding {
  subject: string;
  severity: 'CRITICAL' | 'WARNING';
  detail: Record<string, unknown>;
}
export interface AssistantIntegrityCheck {
  key: string;
  title: string;
  run(tx: Tx): Promise<AssistantIntegrityFinding[]>;
}

const LIMIT = 200; // the same cap the built-in checks use

export const ASSISTANT_EXECUTED_WITHOUT_EVENT: AssistantIntegrityCheck = {
  key: 'ai.assistant_executed_without_execute_ok',
  title: 'Every executed assistant proposal has its execute_ok event',
  run: async (tx) => {
    // a database without migration 0101 has no such proposals at all: nothing to report (not a failure)
    const has = (await tx.query<{ v: string | null }>(`SELECT to_regclass('ai.assistant_write_proposal_executed_without_event')::text AS v`)).rows[0]?.v;
    if (!has) return [];
    const prev = (
      await tx.query<{ a: string | null; s: string | null }>(
        `SELECT current_setting('app.actor_id', true) AS a, current_setting('app.assistant_service', true) AS s`,
      )
    ).rows[0]!;
    await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', 'sweep', true)`);
    try {
      const rows = (
        await tx.query<{ id: string; executed_at: string | null }>(
          `SELECT proposal_id AS id, executed_at::text AS executed_at FROM ai.assistant_write_proposal_executed_without_event
            WHERE tenant_id = shared.current_tenant() ORDER BY executed_at NULLS FIRST, proposal_id LIMIT ${LIMIT}`,
        )
      ).rows;
      return rows.map((r) => ({ subject: `assistant proposal ${r.id}`, severity: 'CRITICAL' as const, detail: { executedAt: r.executed_at } }));
    } finally {
      await tx.query(`SELECT set_config('app.actor_id', $1, true), set_config('app.assistant_service', $2, true)`, [prev.a ?? '', prev.s ?? '']);
    }
  },
};

/** The checks this module contributes to the integrity run (registered by the API process in apps/api/src/main.ts). */
export const ASSISTANT_INTEGRITY_CHECKS: readonly AssistantIntegrityCheck[] = [ASSISTANT_EXECUTED_WITHOUT_EVENT];
