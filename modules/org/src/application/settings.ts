import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { SETTINGS, parseSettingsPatch, validateSettingValue } from '../domain/org.ts';
import type { SettingValue, COSTING_METHODS } from '../domain/org.ts';
import { audit, businessToday, emit } from './common.ts';

// UC-045 General business policies. Business rules read these through getSetting / getPolicies and never hardcode a value (acceptance criterion).
// Only values that differ from the typed default are stored; reading always returns every setting with its effective value.

export interface PolicyView {
  settings: Record<string, { value: SettingValue; default: SettingValue; type: string; specifiedBySource: boolean; description: string; customised: boolean }>;
  costingMethod: { effective: (typeof COSTING_METHODS)[number]; scheduled: { effectiveFrom: string; method: string }[] };
}

export async function getPolicies(tx: Tx): Promise<PolicyView> {
  const stored = await tx.query<{ key: string; value: SettingValue }>(`SELECT key, value FROM org.franchise_setting`);
  const byKey = new Map(stored.rows.map((r) => [r.key, r.value]));
  const settings: PolicyView['settings'] = {};
  for (const [key, def] of Object.entries(SETTINGS)) {
    const has = byKey.has(key);
    settings[key] = {
      value: has ? (byKey.get(key) as SettingValue) : def.default,
      default: def.default,
      type: def.type,
      specifiedBySource: def.specified,
      description: def.description,
      customised: has,
    };
  }
  const today = await businessToday(tx);
  return { settings, costingMethod: { effective: await getCostingMethod(tx, today), scheduled: await scheduledCostingChanges(tx, today) } };
}

/** Typed single-setting read for other modules. Unknown keys are a programming error, not a silent default. */
export async function getSetting<T extends SettingValue = SettingValue>(tx: Tx, key: string): Promise<T> {
  const def = SETTINGS[key];
  if (!def) throw new DomainError('VALIDATION_FAILED', `unknown setting ${key}`);
  const r = await tx.query<{ value: SettingValue }>(`SELECT value FROM org.franchise_setting WHERE key = $1`, [key]);
  return (r.rows[0] ? r.rows[0].value : def.default) as T;
}

/** The costing method in force on a business date: the latest scheduled change effective on or before it, else Weighted Average (the source default). */
export async function getCostingMethod(tx: Tx, onDate: string): Promise<(typeof COSTING_METHODS)[number]> {
  const r = await tx.query<{ method: (typeof COSTING_METHODS)[number] }>(
    `SELECT method FROM org.costing_method_change WHERE effective_from <= $1::date ORDER BY effective_from DESC LIMIT 1`,
    [onDate],
  );
  return r.rows[0]?.method ?? 'WEIGHTED_AVERAGE';
}
async function scheduledCostingChanges(tx: Tx, today: string): Promise<{ effectiveFrom: string; method: string }[]> {
  const r = await tx.query<{ d: string; method: string }>(
    `SELECT to_char(effective_from, 'YYYY-MM-DD') AS d, method FROM org.costing_method_change WHERE effective_from > $1::date ORDER BY effective_from`,
    [today],
  );
  return r.rows.map((x) => ({ effectiveFrom: x.d, method: x.method }));
}

export async function updatePolicies(tx: Tx, body: unknown): Promise<PolicyView> {
  const patch = parseSettingsPatch(body);
  const changes: Record<string, { from: SettingValue; to: SettingValue }> = {};
  for (const [key, raw] of Object.entries(patch.values)) {
    const value = validateSettingValue(key, raw);
    const prev = await getSetting(tx, key);
    if (value === prev) continue;
    await tx.query(
      `INSERT INTO org.franchise_setting (tenant_id, key, value, updated_by) VALUES (shared.current_tenant(), $1, $2::jsonb, $3)
         ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, version = org.franchise_setting.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [key, JSON.stringify(value), tx.ctx.actorId],
    );
    changes[key] = { from: prev, to: value };
  }
  if (patch.costingMethod && patch.costingEffectiveFrom) {
    // "Changing costing method only allowed at FY start": the change must be scheduled for the first day of an existing financial year that has not started yet
    // (or starts today), so no posted transaction is ever re-costed. M03-OD-10 records that "FY start" is interpreted as a scheduled effective date.
    const today = await businessToday(tx);
    const fy = await tx.query(`SELECT 1 FROM org.financial_year WHERE start_date = $1::date`, [patch.costingEffectiveFrom]);
    if (!fy.rowCount)
      throw new DomainError('VALIDATION_FAILED', 'costingEffectiveFrom: must be the first day of a configured financial year', {
        errors: [{ field: 'costingEffectiveFrom', message: 'must be the first day of a configured financial year' }],
      });
    if (patch.costingEffectiveFrom < today)
      throw new DomainError('COSTING_CHANGE_NOT_ALLOWED', 'the costing method can only change at the start of a financial year that has not started yet');
    const prev = await getCostingMethod(tx, patch.costingEffectiveFrom);
    await tx.query(
      `INSERT INTO org.costing_method_change (tenant_id, effective_from, method, created_by) VALUES (shared.current_tenant(), $1, $2, $3)
         ON CONFLICT (tenant_id, effective_from) DO UPDATE SET method = EXCLUDED.method, created_by = EXCLUDED.created_by, created_at = now()`,
      [patch.costingEffectiveFrom, patch.costingMethod, tx.ctx.actorId],
    );
    changes['inventory.costing_method'] = { from: prev, to: patch.costingMethod };
  }
  if (Object.keys(changes).length) {
    await audit(tx, 'org.settings.update', 'org.franchise_setting', undefined, { changes });
    await emit(tx, 'org.franchise_setting', tx.ctx.tenantId, 'PolicyChanged', { tenantId: tx.ctx.tenantId, keys: Object.keys(changes) });
  }
  return getPolicies(tx);
}
