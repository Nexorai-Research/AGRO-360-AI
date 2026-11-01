import type { FranchiseStatus } from '../domain/franchise.ts';
import type { Db } from './infra.ts';

// TenantDirectory port (D2701 M01). Answers "what is the lifecycle state of the CURRENT tenant" for request gates and background jobs.
// The tenant is taken from the transaction's RLS context (app.tenant_id), never from a parameter: a caller cannot ask about another tenant.

export interface TenantStatusInfo {
  status: FranchiseStatus;
  reason: string | null;
}

export async function getCurrentTenantStatus(db: Db): Promise<TenantStatusInfo | null> {
  const r = await db.query<{ status: FranchiseStatus; status_reason: string | null }>(
    `SELECT status, status_reason FROM platform.tenant WHERE id = shared.current_tenant()`,
  );
  const row = r.rows[0];
  return row ? { status: row.status, reason: row.status_reason } : null;
}

/** Error code a non-ACTIVE franchise gets on any tenant-scope request (UC-008: FRANCHISE_SUSPENDED; the others follow the same pattern). */
export function statusToErrorCode(status: FranchiseStatus | null): 'FRANCHISE_SUSPENDED' | 'FRANCHISE_TERMINATED' | 'FRANCHISE_NOT_ACTIVE' | null {
  switch (status) {
    case 'ACTIVE':
      return null;
    case 'SUSPENDED':
      return 'FRANCHISE_SUSPENDED';
    case 'TERMINATED':
      return 'FRANCHISE_TERMINATED';
    default:
      return 'FRANCHISE_NOT_ACTIVE'; // DRAFT (still provisioning) or unknown franchise: fail closed, disclose nothing more
  }
}
