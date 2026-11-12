import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-385 enterprise risk register): the compliance alerts nobody has acknowledged yet (a licence, registration, authorisation or document about to expire, a seed lot
// near its date). M15 only lists them; acknowledging and renewing stay in M11.
export interface OpenComplianceAlert {
  id: string;
  sourceType: string;
  sourceId: string;
  title: string;
  dueDate: string;
  /** Negative = already past the date. */
  daysLeft: number;
}
export async function openComplianceAlerts(tx: Tx, withinDays = 30): Promise<OpenComplianceAlert[]> {
  const r = await tx.query<{ id: string; source_type: string; source_id: string; title: string; due: string; left: string }>(
    `SELECT id, source_type, source_id, title, to_char(due_date,'YYYY-MM-DD') AS due, (due_date - (now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS left
       FROM compliance.alert WHERE acknowledged_at IS NULL AND due_date <= (now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int ORDER BY due_date, id LIMIT 200`,
    [Math.min(Math.max(withinDays, 1), 365)],
  );
  return r.rows.map((x) => ({ id: x.id, sourceType: x.source_type, sourceId: x.source_id, title: x.title, dueDate: x.due, daysLeft: Number(x.left) }));
}
