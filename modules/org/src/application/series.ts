import { DomainError } from '#kernel';
import type { Tx } from '#kernel';

/**
 * SeriesAllocator (M03). Allocates the next document number inside the caller's transaction.
 * The UPDATE takes a row lock, so numbers are gapless: a rolled-back transaction never consumes a number (ADR-A9 design).
 */
export async function allocateNumber(tx: Tx, p: { branchId: string; docType: string; fy: string }): Promise<string> {
  const r = await tx.query<{ prefix: string; n: string }>(
    `UPDATE org.document_series SET next_no = next_no + 1
      WHERE tenant_id = shared.current_tenant() AND branch_id = $1 AND doc_type = $2 AND fy = $3
      RETURNING prefix, (next_no - 1)::text AS n`,
    [p.branchId, p.docType, p.fy],
  );
  const row = r.rows[0];
  if (!row) throw new DomainError('SERIES_NOT_CONFIGURED', `no ${p.docType} series for branch ${p.branchId} and FY ${p.fy}`);
  return `${row.prefix}${row.n.padStart(6, '0')}`;
}

/** Indian-style financial year label (April–March), e.g. 2026-04-01 -> "2026-27". Jurisdiction rules pending (D3102). */
export function fyLabel(isoDate: string): string {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
