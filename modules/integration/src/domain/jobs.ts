// Scheduled jobs (UC-278): the decision whether a job runs now. Pure, so the rules are tested without a database.
// A franchise that is not ACTIVE runs nothing (closes CR-022: "job skipping (M16)"); a job a franchise switched off or that is not due yet is skipped and the skip is written down.

export type TenantStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'TERMINATED';
export type SkipReason = 'FRANCHISE_NOT_ACTIVE' | 'JOB_DISABLED' | 'NOT_DUE' | 'ALREADY_RUNNING';

export interface JobDef {
  key: string;
  title: string;
  /** Minutes between runs when the franchise sets nothing. A job that is not due is skipped, so a timer faster than this does no harm. */
  defaultIntervalMinutes: number;
  /** Which module owns the work (documentation only). */
  owner: string;
  /** A frequent job whose run did nothing (its result says `idle: true`) leaves no row in the history, or the history would be all noise. */
  quiet?: boolean;
}

/** The jobs the platform timer knows. The work itself is registered by the API layer (the modules do not know about M16). */
export const JOB_DEFS: readonly JobDef[] = [
  { key: 'crm.pass', title: 'CRM, collections, stock, compliance, finance and AI daily pass', defaultIntervalMinutes: 5, owner: 'M08/M09/M05/M11/M10/M15' },
  { key: 'sales.dayend', title: 'Close the day automatically at the branch closing time', defaultIntervalMinutes: 5, owner: 'M07', quiet: true },
  { key: 'webhooks.fanout', title: 'Turn new business events into webhook deliveries', defaultIntervalMinutes: 5, owner: 'M16', quiet: true },
  { key: 'webhooks.deliver', title: 'Send due webhook deliveries', defaultIntervalMinutes: 5, owner: 'M16', quiet: true },
  { key: 'health.sample', title: 'Record service health samples', defaultIntervalMinutes: 5, owner: 'M16' },
  { key: 'integrity.check', title: 'Database integrity checks', defaultIntervalMinutes: 1440, owner: 'M16' },
  { key: 'backup.run', title: 'Tenant backup', defaultIntervalMinutes: 1440, owner: 'M16' },
  { key: 'retention.purge', title: 'Delete data past its retention period', defaultIntervalMinutes: 1440, owner: 'M16' },
];
export const jobDef = (key: string): JobDef | undefined => JOB_DEFS.find((j) => j.key === key);

export interface RunInput {
  tenantStatus: TenantStatus | null;
  /** The franchise's own setting for the job, if any. */
  setting: { enabled: boolean; intervalMinutes: number | null } | null;
  defaultIntervalMinutes: number;
  /** When the last non-skipped run STARTED; null = never. */
  lastStartedAt: Date | null;
  /** True when a run of the same job started less than `staleRunMinutes` ago and has not finished. */
  runningNow: boolean;
  trigger: 'SCHEDULE' | 'MANUAL';
  now: Date;
  /** The caller's own timer already paces the job (the franchise timer, or a test): do not skip it as NOT_DUE. A disabled job and a franchise that is not active are still skipped. */
  ignoreInterval?: boolean;
}
export type RunDecision = { run: true } | { run: false; reason: SkipReason };

/**
 * A suspended or terminated franchise never runs a job, not even by hand. A MANUAL run ignores the "not due" rule and a disabled job (the owner asked for it) but still refuses to
 * overlap with a run that is in progress.
 */
export function decideRun(i: RunInput): RunDecision {
  if (i.tenantStatus !== 'ACTIVE') return { run: false, reason: 'FRANCHISE_NOT_ACTIVE' };
  if (i.runningNow) return { run: false, reason: 'ALREADY_RUNNING' };
  if (i.trigger === 'MANUAL') return { run: true };
  if (i.setting && !i.setting.enabled) return { run: false, reason: 'JOB_DISABLED' };
  if (i.ignoreInterval) return { run: true };
  const every = (i.setting?.intervalMinutes ?? i.defaultIntervalMinutes) * 60_000;
  if (i.lastStartedAt && i.now.getTime() - i.lastStartedAt.getTime() < every - 1000) return { run: false, reason: 'NOT_DUE' };
  return { run: true };
}

/** A run that started this long ago and never finished is treated as dead (the process stopped), so the next run is allowed. */
export const STALE_RUN_MINUTES = 30;
