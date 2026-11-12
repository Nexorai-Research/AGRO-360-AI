import type { Tx } from '#kernel';

// Read-only feed for M15 package C1 (UC-381 data quality of suppliers): active suppliers with no lead time. The reorder engine falls back to a default lead time for them, so a missing one
// is a quality problem worth showing. Counts and supplier CODES only.
export interface SupplierQualityCounts {
  active: number;
  missingLeadTime: number;
  examples: { missingLeadTime: string[] };
}
export async function supplierQualityCounts(tx: Tx): Promise<SupplierQualityCounts> {
  const r = await tx.query<{ code: string; missing: boolean }>(
    `SELECT code, (lead_time_days IS NULL) AS missing FROM procurement.supplier WHERE status = 'ACTIVE' ORDER BY code`,
  );
  const m = r.rows.filter((x) => x.missing);
  return { active: r.rows.length, missingLeadTime: m.length, examples: { missingLeadTime: m.slice(0, 5).map((x) => x.code) } };
}
