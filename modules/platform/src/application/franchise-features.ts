import { withPlatform } from '#kernel';
import type { PlatformContext } from '#kernel';
import type { Pool } from '#db';
import { writePlatformAudit } from './infra.ts';

// What a franchise may use, chosen by the platform administrator (menus, pages and single features). See migration 0095: no rows = unrestricted; once there are rows, only those
// permission codes can ever reach a person of the franchise. The code '-' only marks "restricted, nothing beyond the baseline".

export interface FranchiseFeatures {
  /** False for a franchise nobody has restricted yet: everything is available to it. */
  restricted: boolean;
  allowed: string[];
}

export async function getFranchiseFeatures(pool: Pool, ctx: PlatformContext, tenantId: string): Promise<FranchiseFeatures> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query<{ permission_code: string }>(
      `SELECT permission_code FROM platform.franchise_feature WHERE tenant_id = $1 ORDER BY permission_code`,
      [tenantId],
    );
    return { restricted: r.rows.length > 0, allowed: r.rows.map((x) => x.permission_code).filter((c) => c !== '-') };
  });
}

/** Replaces the list. `known` is the permission catalogue: unknown codes are refused. */
export async function setFranchiseFeatures(
  pool: Pool,
  ctx: PlatformContext,
  tenantId: string,
  codes: readonly string[],
  known: ReadonlySet<string>,
): Promise<FranchiseFeatures> {
  const unique = [...new Set(codes)];
  const unknown = unique.filter((c) => !known.has(c));
  if (unknown.length) throw new Error(`unknown permission: ${unknown.slice(0, 3).join(', ')}`);
  await withPlatform(pool, ctx, async (tx) => {
    const before = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM platform.franchise_feature WHERE tenant_id = $1 AND permission_code <> '-'`, [
      tenantId,
    ]);
    await tx.query(`DELETE FROM platform.franchise_feature WHERE tenant_id = $1`, [tenantId]);
    for (const c of unique.length ? unique : ['-'])
      await tx.query(`INSERT INTO platform.franchise_feature (tenant_id, permission_code) VALUES ($1, $2)`, [tenantId, c]);
    await writePlatformAudit(tx, {
      action: 'platform.franchise.access.update',
      tenantId,
      targetType: 'platform.tenant',
      targetId: tenantId,
      outcome: 'SUCCESS',
      detail: { allowed: unique.length, before: before.rows[0]?.n ?? 0 },
    });
  });
  return getFranchiseFeatures(pool, ctx, tenantId);
}
