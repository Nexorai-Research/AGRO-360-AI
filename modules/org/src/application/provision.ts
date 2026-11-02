import { uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import type { Provisioner } from '#platform';
import { ensureCurrentFinancialYear } from './financial-years.ts';
import { ensurePaymentModes } from './payment-modes.ts';
import { ensureSeriesForBranch } from './series.ts';

/**
 * Day-one defaults for a new franchise (M01 UC-003 provisioner for M03). Idempotent: it fills what is missing and never overwrites what the franchise already
 * changed. What it creates: the company profile (from the franchise record), the current April-March financial year with monthly periods, a head-office branch with
 * its default warehouse and number series, the two structural tax categories (exempt and nil, both 0%), the tax settings row and the seven payment modes (all
 * disabled until a ledger is mapped).
 *
 * It deliberately seeds NO GST percentage: the slabs and their effective dates are a tax-advisor decision (M03-OD-12), not something this code may assume.
 * Number-series defaults follow ADR-A9, whose tax-advisor review is still pending - do not run on real franchise data until it is signed off.
 */
export const orgProvisioner: Provisioner = {
  key: 'org.defaults',
  templateVersion: '1',
  async run(tx: Tx) {
    await tx.query(
      `INSERT INTO org.franchise_profile (tenant_id, legal_name, trade_name, gstin, pan, state_code, address)
       SELECT t.id, coalesce(t.legal_name, t.name), t.name, t.gstin, CASE WHEN t.gstin IS NULL THEN NULL ELSE substr(t.gstin, 3, 10) END, t.state_code, t.address
         FROM platform.tenant t WHERE t.id = shared.current_tenant() ON CONFLICT DO NOTHING`,
    );
    await tx.query(
      `INSERT INTO org.franchise_profile_history (tenant_id, version, snapshot)
       SELECT p.tenant_id, p.version, to_jsonb(p) - 'tenant_id' FROM org.franchise_profile p WHERE p.tenant_id = shared.current_tenant() ON CONFLICT DO NOTHING`,
    );
    await ensureCurrentFinancialYear(tx);

    const branches = await tx.query<{ id: string }>(`SELECT id FROM org.branch ORDER BY seq`);
    if (branches.rowCount === 0) {
      const id = uuidv7();
      await tx.query(
        `INSERT INTO org.branch (tenant_id, id, code, name, state_code, is_head_office, seq)
         SELECT t.id, $1, 'HO', 'Head office', t.state_code, true, 1 FROM platform.tenant t WHERE t.id = shared.current_tenant()`,
        [id],
      );
      await tx.query(
        `INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES (shared.current_tenant(), $1, $2, 'HO-WH1', 'Head office - main', 'SELLABLE')`,
        [uuidv7(), id],
      );
      await ensureSeriesForBranch(tx, id);
    } else {
      // Older franchises (created before M03) already have branches: mark the first as head office when none is, and make sure series exist for the current year.
      await tx.query(`UPDATE org.branch SET is_head_office = true WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM org.branch WHERE is_head_office)`, [
        branches.rows[0]!.id,
      ]);
      for (const b of branches.rows) await ensureSeriesForBranch(tx, b.id);
    }

    for (const [code, name, kind] of [
      ['EXEMPT', 'Exempt', 'EXEMPT'],
      ['NIL', 'Nil rated', 'NIL'],
    ] as const)
      await tx.query(
        `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from, reason) VALUES (shared.current_tenant(), $1, $2, $3, $4, 0, '2017-07-01', 'structural category provisioned at franchise setup')
           ON CONFLICT DO NOTHING`,
        [uuidv7(), code, name, kind],
      );
    await tx.query(`INSERT INTO org.tax_setting (tenant_id) VALUES (shared.current_tenant()) ON CONFLICT DO NOTHING`);
    await ensurePaymentModes(tx);
  },
};
