// Repeat-purchase prediction (UC-260, SRC-185): when a customer is expected to buy next, from THEIR OWN purchase gaps only. Needs at least 4 purchase days (3 gaps); with fewer it says
// NOT_ENOUGH_PURCHASES instead of guessing. A customer whose gaps are all over the place (a farmer who buys a few times a season) gets IRREGULAR and no date. Pure; nothing is sent.
export type RepeatState = 'NOT_ENOUGH_PURCHASES' | 'IRREGULAR' | 'ON_TRACK' | 'DUE_SOON' | 'OVERDUE';
export interface RepeatPrediction {
  customerId: string;
  state: RepeatState;
  reason: string;
  purchases: number;
  lastPurchase: string | null;
  typicalGapDays: number | null;
  expectedNext: string | null;
  /** Typical gap plus or minus the median absolute deviation (at least 3 days). */
  earliest: string | null;
  latest: string | null;
  daysOverdue: number | null;
}
const DAY = 86_400_000;
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const diff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
const median = (a: readonly number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** `dates` are the distinct days the customer bought on (any order). `today` is the business date. */
export function repeatPurchase(customerId: string, dates: readonly string[], today: string, soonDays = 14): RepeatPrediction {
  const ds = [...new Set(dates)].filter((d) => d <= today).sort();
  const base = { customerId, purchases: ds.length, lastPurchase: ds[ds.length - 1] ?? null };
  const empty = { typicalGapDays: null, expectedNext: null, earliest: null, latest: null, daysOverdue: null };
  if (ds.length < 4)
    return { ...base, ...empty, state: 'NOT_ENOUGH_PURCHASES', reason: `${ds.length} purchase day(s) on record; at least 4 are needed to read a pattern` };
  const gaps: number[] = [];
  for (let i = 1; i < ds.length; i++) gaps.push(diff(ds[i] as string, ds[i - 1] as string));
  const med = median(gaps);
  const mad = median(gaps.map((g) => Math.abs(g - med)));
  if (med < 1 || mad / med > 0.75)
    return {
      ...base,
      ...empty,
      typicalGapDays: Math.round(med),
      state: 'IRREGULAR',
      reason: 'the gaps between purchases vary too much to predict a next date',
    };
  const last = base.lastPurchase as string;
  const spread = Math.max(3, Math.round(mad));
  const expected = addDays(last, Math.round(med));
  const common = {
    ...base,
    typicalGapDays: Math.round(med),
    expectedNext: expected,
    earliest: addDays(last, Math.round(med) - spread),
    latest: addDays(last, Math.round(med) + spread),
  };
  const late = diff(today, addDays(last, Math.round(med) + spread));
  if (late > 0)
    return {
      ...common,
      state: 'OVERDUE',
      daysOverdue: late,
      reason: `usually buys every ${Math.round(med)} days; ${late} day(s) past the latest expected date`,
    };
  const toGo = diff(expected, today);
  if (toGo <= soonDays)
    return { ...common, state: 'DUE_SOON', daysOverdue: null, reason: `usually buys every ${Math.round(med)} days; next purchase expected around ${expected}` };
  return { ...common, state: 'ON_TRACK', daysOverdue: null, reason: `usually buys every ${Math.round(med)} days; next purchase expected around ${expected}` };
}
