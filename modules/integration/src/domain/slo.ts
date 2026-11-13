// Service health and SLOs (UC-278, UC-407). Pure: from samples to availability, error budget and a status. Targets are the franchise's own; the default is stated, not hidden.

export const SERVICES = ['database', 'outbox', 'jobs', 'webhooks', 'backups'] as const;
export type Service = (typeof SERVICES)[number];
export const DEFAULT_OBJECTIVE = 99.5;
export const DEFAULT_WINDOW_DAYS = 30;

export interface Sample {
  ok: boolean;
  latencyMs: number | null;
}
export interface SloStatus {
  samples: number;
  good: number;
  /** Percent of good samples, two decimals; null when there are no samples (never a made-up 100). */
  availability: number | null;
  objective: number;
  /** Bad samples the objective allows in this window at this sample count (fractional), and how many are left. */
  budget: number;
  budgetLeft: number;
  /** MEETING | AT_RISK (more than 80 percent of the budget used) | BREACHED | NO_DATA */
  state: 'MEETING' | 'AT_RISK' | 'BREACHED' | 'NO_DATA';
  p95LatencyMs: number | null;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? null;
}

export function evaluate(samples: readonly Sample[], objective: number): SloStatus {
  const n = samples.length;
  const good = samples.filter((s) => s.ok).length;
  const lat = samples.filter((s) => s.latencyMs !== null).map((s) => s.latencyMs as number);
  if (n === 0) return { samples: 0, good: 0, availability: null, objective, budget: 0, budgetLeft: 0, state: 'NO_DATA', p95LatencyMs: null };
  const availability = Math.round((good / n) * 10000) / 100;
  const budget = (n * (100 - objective)) / 100;
  const bad = n - good;
  const used = budget === 0 ? (bad > 0 ? Infinity : 0) : bad / budget;
  const state = availability < objective ? 'BREACHED' : used > 0.8 ? 'AT_RISK' : 'MEETING';
  return {
    samples: n,
    good,
    availability,
    objective,
    budget: Math.round(budget * 100) / 100,
    budgetLeft: Math.round((budget - bad) * 100) / 100,
    state,
    p95LatencyMs: percentile(lat, 95),
  };
}

/** Thresholds for the checks that make one sample. */
export const OUTBOX_LAG_OK_SECONDS = 300;
export const JOB_FAIL_RATE_OK = 0.5;
export const WEBHOOK_DEAD_OK = 10;
export const BACKUP_MAX_AGE_HOURS = 36;
