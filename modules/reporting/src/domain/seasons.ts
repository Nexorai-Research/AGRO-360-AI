// M13 seasonal comparison (UC-231). Season date ranges are configurable per franchise; these defaults are an ASSUMPTION (Kharif Jun-Oct, Rabi Nov-Mar, Zaid Apr-May)
// until the franchise sets its own (M13-OD-02). Pure: the caller supplies the sales rows; this module only slices them by season and year.
export interface Season {
  code: string;
  name: string;
  /** First month (1-12) and last month (1-12). A season may wrap the year end (Rabi: 11 to 3). */
  startMonth: number;
  endMonth: number;
}
export const DEFAULT_SEASONS: readonly Season[] = [
  { code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 },
  { code: 'RABI', name: 'Rabi', startMonth: 11, endMonth: 3 },
  { code: 'ZAID', name: 'Zaid', startMonth: 4, endMonth: 5 },
];

/** Validates a franchise's season set: 1-6 seasons, valid months, no month in two seasons, every month covered at most once. */
export function validateSeasons(seasons: readonly Season[]): string[] {
  const errs: string[] = [];
  if (seasons.length < 1 || seasons.length > 6) errs.push('between 1 and 6 seasons are required');
  const used = new Map<number, string>();
  const codes = new Set<string>();
  for (const s of seasons) {
    if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(s.code)) errs.push(`${s.code}: code must be 2-20 capital letters, digits or _`);
    if (codes.has(s.code)) errs.push(`${s.code}: duplicate code`);
    codes.add(s.code);
    if (![s.startMonth, s.endMonth].every((m) => Number.isInteger(m) && m >= 1 && m <= 12)) {
      errs.push(`${s.code}: months must be 1 to 12`);
      continue;
    }
    for (const m of monthsOf(s)) {
      const other = used.get(m);
      if (other) errs.push(`${s.code}: month ${m} is already in ${other}`);
      else used.set(m, s.code);
    }
  }
  return errs;
}
export function monthsOf(s: Season): number[] {
  const out: number[] = [];
  for (let m = s.startMonth; ; m = (m % 12) + 1) {
    out.push(m);
    if (m === s.endMonth) break;
  }
  return out;
}

/** The season year a month belongs to: a wrapping season (Rabi Nov-Mar) is labelled by the year it STARTS in, so Jan 2027 belongs to Rabi 2026. */
export function seasonOf(date: string, seasons: readonly Season[] = DEFAULT_SEASONS): { code: string; year: number } | null {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  for (const s of seasons) {
    if (!monthsOf(s).includes(m)) continue;
    const wraps = s.startMonth > s.endMonth;
    return { code: s.code, year: wraps && m <= s.endMonth ? y - 1 : y };
  }
  return null;
}

export interface SaleRow {
  date: string; // YYYY-MM-DD
  key: string; // category, product or customer id/name the report groups by
  value: number;
}
export interface SeasonCell {
  year: number;
  value: number;
}
export interface SeasonalComparison {
  season: string;
  rows: { key: string; years: SeasonCell[]; changePct: number | null }[];
}

/** Same season across years, per key. `changePct` compares the latest year with the one before (null when there is no earlier value or it is zero). */
export function compareSeason(rows: readonly SaleRow[], season: string, seasons: readonly Season[] = DEFAULT_SEASONS): SeasonalComparison {
  const byKey = new Map<string, Map<number, number>>();
  for (const r of rows) {
    const s = seasonOf(r.date, seasons);
    if (!s || s.code !== season) continue;
    const years = byKey.get(r.key) ?? new Map<number, number>();
    years.set(s.year, (years.get(s.year) ?? 0) + r.value);
    byKey.set(r.key, years);
  }
  const out = [...byKey.entries()].map(([key, ys]) => {
    const years = [...ys.entries()].sort((a, b) => a[0] - b[0]).map(([year, value]) => ({ year, value: Math.round(value * 100) / 100 }));
    const last = years[years.length - 1];
    const prev = years[years.length - 2];
    const changePct = last && prev && prev.value !== 0 ? Math.round(((last.value - prev.value) / prev.value) * 1000) / 10 : null;
    return { key, years, changePct };
  });
  out.sort((a, b) => (b.years[b.years.length - 1]?.value ?? 0) - (a.years[a.years.length - 1]?.value ?? 0) || a.key.localeCompare(b.key));
  return { season, rows: out };
}
