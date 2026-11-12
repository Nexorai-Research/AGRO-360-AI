import type { Tx } from '#kernel';

// Read-only feed for M15 package C1 (UC-381 data quality of customers): how many active customers have no village or no mobile number, and how many share a normalised name and village with
// another customer (possible duplicates). Counts and a few customer CODES only, never names, numbers or addresses.
export interface CustomerQualityCounts {
  active: number;
  missingVillage: number;
  missingMobile: number;
  possibleDuplicates: number;
  examples: { missingVillage: string[]; missingMobile: string[]; duplicates: string[] };
}
export async function customerQualityCounts(tx: Tx): Promise<CustomerQualityCounts> {
  const r = await tx.query<{ code: string; no_village: boolean; no_mobile: boolean; dup: boolean }>(
    `SELECT c.code,
            ((c.village IS NULL OR btrim(c.village) = '') AND c.village_id IS NULL) AS no_village,
            (c.mobile IS NULL) AS no_mobile,
            (count(*) OVER (PARTITION BY c.name_norm, lower(btrim(coalesce(c.village, '')))) > 1) AS dup
       FROM customer.customer c WHERE c.status = 'ACTIVE' ORDER BY c.code`,
  );
  const pick = (f: (x: (typeof r.rows)[number]) => boolean): string[] =>
    r.rows
      .filter(f)
      .slice(0, 5)
      .map((x) => x.code);
  return {
    active: r.rows.length,
    missingVillage: r.rows.filter((x) => x.no_village).length,
    missingMobile: r.rows.filter((x) => x.no_mobile).length,
    possibleDuplicates: r.rows.filter((x) => x.dup).length,
    examples: { missingVillage: pick((x) => x.no_village), missingMobile: pick((x) => x.no_mobile), duplicates: pick((x) => x.dup) },
  };
}
