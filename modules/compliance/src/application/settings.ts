import { Reader } from '#kernel';
import type { Tx } from '#kernel';
import { audit, staleVersion } from './common.ts';

// Compliance settings (one row per franchise): everything a rule needs that is a franchise choice rather than law.

export interface ComplianceSettings {
  hsnDigits: 4 | 6 | 8;
  itcTolerance: string;
  rcmEnabled: boolean;
  tdsEnabled: boolean;
  b2cLargeLimit: string;
  uqcOverrides: Record<string, string>;
  docAlertDays: number[];
  version: number;
}
const view = (r: Record<string, unknown>): ComplianceSettings => ({
  hsnDigits: r.hsn_digits as 4 | 6 | 8,
  itcTolerance: r.itc_tolerance as string,
  rcmEnabled: r.rcm_enabled as boolean,
  tdsEnabled: r.tds_enabled as boolean,
  b2cLargeLimit: r.b2c_large_limit as string,
  uqcOverrides: (r.uqc_overrides as Record<string, string>) ?? {},
  docAlertDays: r.doc_alert_days as number[],
  version: r.version as number,
});
const COLS = `hsn_digits, itc_tolerance::text, rcm_enabled, tds_enabled, b2c_large_limit::text, uqc_overrides, doc_alert_days, version`;

export async function getSettings(tx: Tx): Promise<ComplianceSettings> {
  await tx.query(`INSERT INTO compliance.setting (tenant_id) VALUES (shared.current_tenant()) ON CONFLICT DO NOTHING`);
  return view((await tx.query(`SELECT ${COLS} FROM compliance.setting`)).rows[0]!);
}

export async function updateSettings(tx: Tx, body: unknown, expectedVersion: number, userId?: string): Promise<ComplianceSettings> {
  const r = new Reader(body, ['hsnDigits', 'itcTolerance', 'rcmEnabled', 'tdsEnabled', 'b2cLargeLimit', 'uqcOverrides', 'docAlertDays']);
  const hsn = r.int('hsnDigits', 4, 8);
  if (hsn !== undefined && hsn !== null && ![4, 6, 8].includes(hsn)) r.fail('hsnDigits', 'must be 4, 6 or 8');
  const tol = r.decimal('itcTolerance', { dp: 4 });
  const rcm = r.bool('rcmEnabled');
  const tds = r.bool('tdsEnabled');
  const lim = r.decimal('b2cLargeLimit', { dp: 4 });
  let uqc: Record<string, string> | undefined;
  if (r.has('uqcOverrides')) {
    const v = r.body.uqcOverrides;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) r.fail('uqcOverrides', 'must be an object of unit code to UQC');
    else {
      uqc = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (!/^[A-Za-z0-9_-]{1,20}$/.test(k) || typeof x !== 'string' || !/^[A-Z]{2,5}$/.test(x))
          r.fail('uqcOverrides', `${k}: needs a code of 2 to 5 capital letters`);
        else uqc[k.toUpperCase()] = x;
      }
    }
  }
  let days: number[] | undefined;
  if (r.has('docAlertDays')) {
    const v = r.body.docAlertDays;
    if (!Array.isArray(v) || v.length < 1 || v.length > 6 || v.some((x) => typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > 365))
      r.fail('docAlertDays', 'must be 1 to 6 whole numbers of days (0 to 365)');
    else days = [...new Set(v as number[])].sort((a, b) => b - a);
  }
  r.done();
  await getSettings(tx);
  const u = await tx.query(
    `UPDATE compliance.setting SET hsn_digits = coalesce($1, hsn_digits), itc_tolerance = coalesce($2::numeric, itc_tolerance), rcm_enabled = coalesce($3, rcm_enabled),
            tds_enabled = coalesce($4, tds_enabled), b2c_large_limit = coalesce($5::numeric, b2c_large_limit), uqc_overrides = coalesce($6::jsonb, uqc_overrides),
            doc_alert_days = coalesce($7::int[], doc_alert_days), version = version + 1, updated_by = $8, updated_at = now()
      WHERE version = $9 RETURNING ${COLS}`,
    [hsn ?? null, tol ?? null, rcm ?? null, tds ?? null, lim ?? null, uqc ? JSON.stringify(uqc) : null, days ?? null, userId ?? null, expectedVersion],
  );
  if (!u.rows[0]) throw staleVersion((await getSettings(tx)).version);
  await audit(tx, 'compliance.settings.update', 'compliance.setting', undefined, { hsnDigits: hsn, itcTolerance: tol, rcmEnabled: rcm, tdsEnabled: tds });
  return view(u.rows[0]);
}
