import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-385 enterprise risk register): security incidents that are still open or being investigated. M15 only lists them; working an incident stays in M02.
export interface OpenSecurityIncident {
  id: string;
  title: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'INVESTIGATING';
  source: string;
  openedOn: string;
}
export async function openSecurityIncidents(tx: Tx): Promise<OpenSecurityIncident[]> {
  const r = await tx.query<{
    id: string;
    title: string;
    severity: OpenSecurityIncident['severity'];
    status: OpenSecurityIncident['status'];
    source: string;
    opened: string;
  }>(
    `SELECT id, title, severity, status, source, to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS opened
       FROM identity.security_incident WHERE status IN ('OPEN','INVESTIGATING') ORDER BY created_at DESC, id LIMIT 200`,
  );
  return r.rows.map((x) => ({ id: x.id, title: x.title, severity: x.severity, status: x.status, source: x.source, openedOn: x.opened }));
}
