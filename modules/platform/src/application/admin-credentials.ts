import { withPlatform } from '#kernel';
import type { PlatformContext } from '#kernel';
import type { Pool } from '#db';
import { writePlatformAudit } from './infra.ts';

/**
 * Writes down that the platform console issued (or re-issued) the franchise's first admin login. The audit row says who, for which franchise and how it was
 * delivered; it never holds the password or the login name's secret half.
 */
export async function recordAdminCredentialsIssued(
  pool: Pool,
  ctx: PlatformContext,
  tenantId: string,
  how: 'CREATED' | 'REISSUED' | 'FAILED',
  detail: Record<string, unknown> = {},
): Promise<void> {
  await withPlatform(pool, ctx, (tx) =>
    writePlatformAudit(tx, {
      action: 'platform.franchise.admin_credentials',
      tenantId,
      targetType: 'platform.tenant',
      targetId: tenantId,
      outcome: how === 'FAILED' ? 'FAILED' : 'SUCCESS',
      detail: { how, ...detail },
    }),
  );
}
