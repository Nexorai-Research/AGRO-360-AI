import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-255): for each product, is there a registration valid today (not suspended, inside its dates) and does it hold an ingredient on the restricted or banned list that is
// in force. Products with no registration record count as NOT registered here: the AI lists a product only when its registration is on record.
export interface AgroComplianceFact {
  skuId: string;
  registered: boolean;
  restricted: boolean;
}
export async function agroComplianceFacts(tx: Tx, skuIds: readonly string[]): Promise<AgroComplianceFact[]> {
  if (skuIds.length === 0) return [];
  const r = await tx.query<{ sku_id: string; registered: boolean; restricted: boolean }>(
    `SELECT u.sku_id::text,
            EXISTS (SELECT 1 FROM compliance.product_registration g WHERE g.sku_id = u.sku_id AND NOT g.suspended
                      AND (now() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN g.valid_from AND g.valid_to) AS registered,
            EXISTS (SELECT 1 FROM catalogue.sku_composition c JOIN catalogue.ingredient i ON i.tenant_id = c.tenant_id AND i.id = c.ingredient_id
                      JOIN compliance.restricted_ingredient ri ON ri.tenant_id = c.tenant_id AND ri.status = 'ACTIVE' AND ri.effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date
                       AND ri.name_norm = lower(regexp_replace(i.name, '[^A-Za-z0-9]', '', 'g'))
                     WHERE c.sku_id = u.sku_id) AS restricted
       FROM unnest($1::uuid[]) AS u(sku_id)`,
    [[...skuIds]],
  );
  return r.rows.map((x) => ({ skuId: x.sku_id, registered: x.registered, restricted: x.restricted }));
}
