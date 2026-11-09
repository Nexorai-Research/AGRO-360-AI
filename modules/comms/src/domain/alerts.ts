// M14 event alert rules (UC-246) and campaign planning (UC-247). Pure.
import { EVENT_SCHEMAS } from './templates.ts';

export const ALERT_CHANNELS = ['IN_APP', 'SMS', 'WHATSAPP', 'EMAIL'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** Events an owner may choose alerts for (UC-246 list). Some carry a threshold; an approval request is always sent at once, never as a digest. */
export const ALERT_EVENTS: Readonly<
  Record<string, { label: string; threshold: boolean; digestAllowed: boolean; category: 'ALERT' | 'APPROVAL' | 'REMINDER' }>
> = {
  LOW_STOCK: { label: 'Low stock', threshold: false, digestAllowed: true, category: 'ALERT' },
  NEAR_EXPIRY: { label: 'Near expiry', threshold: false, digestAllowed: true, category: 'ALERT' },
  LICENCE_EXPIRY: { label: 'Licence expiry', threshold: false, digestAllowed: true, category: 'REMINDER' },
  OVERDUE: { label: 'Overdue payment', threshold: true, digestAllowed: true, category: 'REMINDER' },
  LARGE_DISCOUNT: { label: 'Large discount', threshold: true, digestAllowed: true, category: 'ALERT' },
  INVOICE_CANCELLED: { label: 'Invoice cancellation', threshold: false, digestAllowed: true, category: 'ALERT' },
  CASH_VARIANCE: { label: 'Cash variance', threshold: true, digestAllowed: false, category: 'ALERT' },
  APPROVAL_PENDING: { label: 'Approval pending', threshold: false, digestAllowed: false, category: 'APPROVAL' },
};

export interface RuleInput {
  eventKey: unknown;
  audience: unknown;
  channel: unknown;
  digest?: unknown;
  threshold?: unknown;
  enabled?: unknown;
}
export interface Rule {
  eventKey: string;
  audience: string; // role:<system key> or user:<uuid>
  channel: AlertChannel;
  digest: boolean;
  threshold: number | null;
  enabled: boolean;
}
export function validateRule(i: RuleInput): { rule: Rule | null; errors: { field: string; message: string }[] } {
  const errors: { field: string; message: string }[] = [];
  const ev = typeof i.eventKey === 'string' ? ALERT_EVENTS[i.eventKey] : undefined;
  if (!ev || !((i.eventKey as string) in EVENT_SCHEMAS)) errors.push({ field: 'eventKey', message: `must be one of ${Object.keys(ALERT_EVENTS).join(', ')}` });
  if (typeof i.audience !== 'string' || !/^(role:[a-z][a-z0-9_]{1,59}|user:[0-9a-f-]{36})$/.test(i.audience))
    errors.push({ field: 'audience', message: 'must be role:<role key> or user:<user id>' });
  if (!(ALERT_CHANNELS as readonly string[]).includes(i.channel as string))
    errors.push({ field: 'channel', message: `must be one of ${ALERT_CHANNELS.join(', ')}` });
  const digest = i.digest === true;
  if (digest && ev && !ev.digestAllowed) errors.push({ field: 'digest', message: `${ev.label} is always sent at once, not as a digest` });
  if (digest && i.channel === 'IN_APP')
    errors.push({ field: 'digest', message: 'the in-app centre already groups by day; digest is for SMS, WhatsApp and e-mail' });
  let threshold: number | null = null;
  if (i.threshold !== undefined && i.threshold !== null) {
    threshold = Number(i.threshold);
    if (!Number.isFinite(threshold) || threshold < 0) errors.push({ field: 'threshold', message: 'must be a number, zero or more' });
    else if (ev && !ev.threshold) errors.push({ field: 'threshold', message: `${ev.label} has no threshold` });
  }
  if (errors.length) return { rule: null, errors };
  return {
    rule: {
      eventKey: i.eventKey as string,
      audience: i.audience as string,
      channel: i.channel as AlertChannel,
      digest,
      threshold,
      enabled: i.enabled !== false,
    },
    errors,
  };
}

/** The rules a new franchise starts with (UC-246 acceptance: default rules provisioned): everything in-app for the owner, approvals and cash variance also for the branch manager. */
export const DEFAULT_RULES: readonly Rule[] = [
  ...Object.keys(ALERT_EVENTS).map((e) => ({
    eventKey: e,
    audience: 'role:franchise_admin',
    channel: 'IN_APP' as const,
    digest: false,
    threshold: null,
    enabled: true,
  })),
  { eventKey: 'APPROVAL_PENDING', audience: 'role:branch_manager', channel: 'IN_APP', digest: false, threshold: null, enabled: true },
  { eventKey: 'CASH_VARIANCE', audience: 'role:branch_manager', channel: 'IN_APP', digest: false, threshold: null, enabled: true },
  { eventKey: 'LOW_STOCK', audience: 'role:inventory_keeper', channel: 'IN_APP', digest: false, threshold: null, enabled: true },
  { eventKey: 'NEAR_EXPIRY', audience: 'role:inventory_keeper', channel: 'IN_APP', digest: false, threshold: null, enabled: true },
];

/** Whether an event with a measured value passes the rule's threshold (no threshold = always). */
export const passesThreshold = (rule: Pick<Rule, 'threshold'>, value: number | undefined): boolean =>
  rule.threshold === null || (value !== undefined && Number.isFinite(value) && value >= rule.threshold);

/** Digest mode groups the day's alerts of one kind into one line (UC-246 alternative flow). */
export function groupDigest(items: readonly { eventKey: string; title: string }[]): { eventKey: string; count: number; titles: string[] }[] {
  const m = new Map<string, string[]>();
  for (const i of items) m.set(i.eventKey, [...(m.get(i.eventKey) ?? []), i.title]);
  return [...m.entries()].map(([eventKey, titles]) => ({ eventKey, count: titles.length, titles: titles.slice(0, 5) }));
}

// ---- UC-247 campaign planning ------------------------------------------------------------------------------------------------------------------------------------------------
export interface Candidate {
  customerId: string;
  /** true when the customer has an explicit consent for this purpose and channel */
  consented: boolean;
  /** true when the address is on the channel's opt-out list */
  optedOut: boolean;
  hasAddress: boolean;
}
export interface CampaignPlan {
  eligible: string[];
  excluded: Record<string, number>;
  estimatedCost: number;
  needsApproval: boolean;
  batches: number;
}
/** Only promotional-consented recipients with an address who have not opted out are included (UC-247 validation); everyone else is counted by reason. */
export function planCampaign(c: readonly Candidate[], o: { costPerMessage: number; approvalThreshold: number; batchSize: number }): CampaignPlan {
  const excluded: Record<string, number> = {};
  const eligible: string[] = [];
  const seen = new Set<string>();
  for (const x of c) {
    const why = seen.has(x.customerId) ? 'DUPLICATE' : !x.hasAddress ? 'NO_ADDRESS' : x.optedOut ? 'OPTED_OUT' : !x.consented ? 'NO_CONSENT' : null;
    seen.add(x.customerId);
    if (why) excluded[why] = (excluded[why] ?? 0) + 1;
    else eligible.push(x.customerId);
  }
  const batchSize = Math.max(1, Math.trunc(o.batchSize));
  return {
    eligible,
    excluded,
    estimatedCost: Math.round(eligible.length * o.costPerMessage * 10000) / 10000,
    needsApproval: eligible.length > o.approvalThreshold,
    batches: Math.ceil(eligible.length / batchSize),
  };
}
