import { DomainError, Reader, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { DEFAULT_SEASONS, compareSeason, seasonOf, validateSeasons } from '../domain/seasons.ts';
import type { Season } from '../domain/seasons.ts';
import { Params, branchClause, fieldError, limitOf, oneOf, requireUuid, today } from './common.ts';
import type { ReportAccess } from './common.ts';
import { daySource, ensureSalesSummary } from './summary.ts';

// UC-231 seasonal comparison: the franchise's own seasons (or the default assumption, M13-OD-02), and the same season compared across years.

export interface SeasonSettings {
  seasons: Season[];
  custom: boolean;
  version: number;
  assumption: boolean;
}
export async function getSeasonSettings(tx: Tx): Promise<SeasonSettings> {
  const r = await tx.query(`SELECT seasons, version FROM reporting.season_setting`);
  const row = r.rows[0];
  if (!row) return { seasons: [...DEFAULT_SEASONS], custom: false, version: 1, assumption: true };
  return { seasons: row.seasons as Season[], custom: true, version: row.version as number, assumption: false };
}

/** Replaces the franchise's seasons. `expectedVersion` is the version last read; a franchise that has never saved seasons reads version 1 (the defaults). */
export async function updateSeasonSettings(tx: Tx, body: unknown, expectedVersion: number, userId?: string): Promise<SeasonSettings> {
  const rd = new Reader(body, ['seasons']);
  const raw = rd.arr('seasons', 6, { required: true, min: 1 });
  rd.done();
  const seasons: Season[] = (raw ?? []).map((x) => {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
    return { code: String(o.code ?? '').toUpperCase(), name: String(o.name ?? '').trim(), startMonth: Number(o.startMonth), endMonth: Number(o.endMonth) };
  });
  const problems = validateSeasons(seasons);
  for (const s of seasons) if (s.name.length < 2 || s.name.length > 40) problems.push(`${s.code}: name must be 2 to 40 characters`);
  if (problems.length)
    throw new DomainError('VALIDATION_FAILED', 'the seasons are not valid', { errors: problems.map((message) => ({ field: 'seasons', message })) });
  const current = await getSeasonSettings(tx);
  if (current.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the seasons were changed by someone else; reload and try again', { currentVersion: current.version });
  if (current.custom) {
    await tx.query(`UPDATE reporting.season_setting SET seasons = $1::jsonb, version = version + 1, updated_by = $2, updated_at = now()`, [
      JSON.stringify(seasons),
      userId ?? null,
    ]);
  } else {
    await tx.query(`INSERT INTO reporting.season_setting (tenant_id, seasons, version, updated_by) VALUES (shared.current_tenant(), $1::jsonb, 2, $2)`, [
      JSON.stringify(seasons),
      userId ?? null,
    ]);
  }
  await writeAudit(tx, { action: 'reports.seasons.update', targetType: 'reporting.season_setting', detail: { seasons: seasons.map((s) => s.code) } });
  return getSeasonSettings(tx);
}

const S_SALES = {
  category: { key: `category`, label: `category` },
  product: { key: `product`, label: `product` },
  brand: { key: `brand`, label: `brand` },
  crop: { key: `coalesce(crop, 'Unspecified')`, label: `coalesce(crop, 'Unspecified')` },
} as const;
const S_PURCHASE = {
  category: { key: `category`, label: `category` },
  product: { key: `coalesce(product, 'Return to supplier')`, label: `product` },
  brand: { key: `brand`, label: `brand` },
  supplier: { key: `supplier`, label: `supplier` },
} as const;

export async function seasonalReport(
  tx: Tx,
  a: ReportAccess,
  f: {
    source?: string | undefined;
    by?: string | undefined;
    season?: string | undefined;
    years?: number | undefined;
    branchId?: string | undefined;
    limit?: number | undefined;
  },
) {
  const todayIso = await today(tx);
  const source = oneOf(f.source, ['sales', 'purchases'] as const, 'source', 'sales');
  const dims = source === 'sales' ? S_SALES : S_PURCHASE;
  const by = oneOf(f.by, Object.keys(dims) as (keyof typeof dims)[], 'by', 'category');
  const years = f.years ?? 3;
  if (!Number.isInteger(years) || years < 1 || years > 6) throw fieldError('years', 'must be 1 to 6');
  const limit = limitOf(f.limit, 30, 200);
  const branchId = requireUuid(f.branchId, 'branchId');
  const settings = await getSeasonSettings(tx);
  if (f.season !== undefined && !settings.seasons.some((s) => s.code === f.season))
    throw fieldError('season', `must be one of ${settings.seasons.map((s) => s.code).join(', ')}`);
  const startYear = Number(todayIso.slice(0, 4)) - years;
  const p = new Params();
  const view = source === 'sales' ? 'reporting.ds_sales_lines' : 'reporting.ds_purchase_lines';
  const d = (dims as Record<string, { key: string; label: string }>)[by]!;
  const w = `"date" >= ${p.add(`${startYear}-01-01`)}::date AND "date" <= ${p.add(todayIso)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const rows = (
    await tx.query(
      `SELECT ${d.key} AS key, to_char("date", 'YYYY-MM') || '-01' AS date, sum(value)::float8 AS value FROM ${view} WHERE ${w} GROUP BY 1, 2`,
      p.list,
    )
  ).rows.map((x) => ({ date: x.date as string, key: x.key as string, value: x.value as number }));
  const wanted = f.season ? settings.seasons.filter((s) => s.code === f.season) : settings.seasons;
  const current = seasonOf(todayIso, settings.seasons);
  const seasons = wanted.map((s) => {
    const cmp = compareSeason(rows, s.code, settings.seasons);
    const byYear = new Map<number, number>();
    for (const r of cmp.rows) for (const y of r.years) byYear.set(y.year, (byYear.get(y.year) ?? 0) + y.value);
    const totals = [...byYear.entries()].sort((m, n) => m[0] - n[0]).map(([year, value]) => ({ year, value: Math.round(value * 100) / 100 }));
    const last = totals[totals.length - 1];
    const prev = totals[totals.length - 2];
    return {
      code: s.code,
      name: s.name,
      isCurrent: current?.code === s.code,
      totals,
      changePct: last && prev && prev.value !== 0 ? Math.round(((last.value - prev.value) / prev.value) * 1000) / 10 : null,
      rows: cmp.rows.slice(0, limit),
    };
  });
  return {
    source,
    by,
    years,
    seasons,
    seasonSettings: { custom: settings.custom, assumption: settings.assumption, seasons: settings.seasons },
    asOf: new Date().toISOString(),
  };
}

/** Sales so far in the current season against the same stretch of the previous season year (used by the owner dashboard). Null when the month belongs to no season. */
export async function currentSeasonToDate(tx: Tx, a: ReportAccess, todayIso: string, branchId?: string) {
  const settings = await getSeasonSettings(tx);
  const cur = seasonOf(todayIso, settings.seasons);
  if (!cur) return null;
  const s = settings.seasons.find((x) => x.code === cur.code)!;
  const startYear = cur.year; // a season is labelled by the year it starts in
  const from = `${startYear}-${String(s.startMonth).padStart(2, '0')}-01`;
  const lastYearFrom = `${startYear - 1}-${String(s.startMonth).padStart(2, '0')}-01`;
  const lastYearTo = `${Number(todayIso.slice(0, 4)) - 1}${todayIso.slice(4)}`;
  await ensureSalesSummary(tx, todayIso);
  const q = async (f: string, t: string): Promise<string> => {
    const p = new Params();
    const src = daySource(p, { from: f, to: t }, todayIso);
    return (await tx.query(`SELECT round(coalesce(sum(s.value),0),2)::text AS v FROM ${src} WHERE true${branchClause(p, 's.branch_id', a, branchId)}`, p.list))
      .rows[0]!.v as string;
  };
  const now = await q(from, todayIso);
  const before = await q(lastYearFrom, lastYearTo);
  return {
    season: s.code,
    name: s.name,
    year: cur.year,
    from,
    to: todayIso,
    netSales: now,
    sameStretchLastYear: before,
    changePct: Number(before) !== 0 ? (Math.round(((Number(now) - Number(before)) / Number(before)) * 1000) / 10).toFixed(1) : null,
    assumption: settings.assumption,
  };
}
