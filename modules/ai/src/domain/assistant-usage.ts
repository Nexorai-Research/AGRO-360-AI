// Assistant usage metering, limits, abuse signals and request-size guard. In memory and per tenant; the clock is injected.
import { DomainError } from '#kernel';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Cost in micro-rupees-or-whatever-unit the price is in, per token. Null when no price is configured: prices are never invented. */
export function costOf(_model: string, usage: Usage, price: { inPerMTok: number; outPerMTok: number } | undefined): { costMicros: number | null } {
  if (!price) return { costMicros: null };
  // price is per million tokens, so price * tokens equals micro-units exactly.
  return { costMicros: Math.round(usage.inputTokens * price.inPerMTok + usage.outputTokens * price.outPerMTok) };
}

/** Upper-bound estimate: one token per 4 characters, rounded up. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export function assertRequestSize(req: { messages: readonly { content: unknown }[]; system: string }, limits: { maxInputTokens: number }): void {
  const body = req.system + req.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('');
  const est = estimateTokens(body);
  if (est > limits.maxInputTokens) {
    throw new DomainError('AI_CONTEXT_TOO_LARGE', 'The conversation is too long for the assistant. Please start a new one.', {
      estimatedTokens: est,
      maxInputTokens: limits.maxInputTokens,
    });
  }
}

export interface UsageRecord extends Usage {
  latencyMs: number;
  ok: boolean;
  /** Error category when ok is false. */
  category?: string;
}

interface Ev extends UsageRecord {
  t: number;
}
interface TenantData {
  events: Ev[];
  lat: number[]; // ring of latency samples
  latPos: number;
  denied: number[];
  injections: number[];
}

const HOUR = 3_600_000;
const MINUTE = 60_000;
const RING = 500;
const MAX_EVENTS = 5000;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!; // nearest rank
}

export class UsageMeter {
  private readonly tenants = new Map<string, TenantData>();
  private readonly now: () => number;
  constructor(now: () => number) {
    this.now = now;
  }

  private data(tenantId: string): TenantData {
    let d = this.tenants.get(tenantId);
    if (!d) this.tenants.set(tenantId, (d = { events: [], lat: [], latPos: 0, denied: [], injections: [] }));
    return d;
  }

  private prune(d: TenantData): void {
    const t = this.now();
    while (d.events.length > 0 && t - d.events[0]!.t >= HOUR) d.events.shift();
    if (d.events.length > MAX_EVENTS) d.events.splice(0, d.events.length - MAX_EVENTS);
    d.denied = d.denied.filter((x) => t - x < 5 * MINUTE);
    d.injections = d.injections.filter((x) => t - x < 5 * MINUTE);
  }

  record(tenantId: string, r: UsageRecord): void {
    const d = this.data(tenantId);
    d.events.push({ ...r, t: this.now() });
    if (d.lat.length < RING) d.lat.push(r.latencyMs);
    else {
      d.lat[d.latPos] = r.latencyMs;
      d.latPos = (d.latPos + 1) % RING;
    }
    this.prune(d);
  }

  /** Totals over the last hour; latency percentiles over the last 500 samples. */
  snapshot(tenantId: string): {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    errors: number;
    errorsByCategory: Record<string, number>;
    p50Ms: number;
    p95Ms: number;
  } {
    const d = this.data(tenantId);
    this.prune(d);
    const errorsByCategory: Record<string, number> = {};
    let inputTokens = 0;
    let outputTokens = 0;
    let errors = 0;
    for (const e of d.events) {
      inputTokens += e.inputTokens;
      outputTokens += e.outputTokens;
      if (!e.ok) {
        errors++;
        const c = e.category ?? 'UNKNOWN';
        errorsByCategory[c] = (errorsByCategory[c] ?? 0) + 1;
      }
    }
    const sorted = [...d.lat].sort((a, b) => a - b);
    return { requests: d.events.length, inputTokens, outputTokens, errors, errorsByCategory, p50Ms: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95) };
  }

  checkLimits(tenantId: string, limits: { maxTokensPerHour: number; maxRequestsPerMinute: number }): { ok: boolean; reason?: string } {
    const d = this.data(tenantId);
    this.prune(d);
    const t = this.now();
    const tokens = d.events.reduce((s, e) => s + e.inputTokens + e.outputTokens, 0);
    if (tokens >= limits.maxTokensPerHour) return { ok: false, reason: 'HOURLY_TOKEN_LIMIT' };
    if (d.events.filter((e) => t - e.t < MINUTE).length >= limits.maxRequestsPerMinute) return { ok: false, reason: 'REQUEST_RATE_LIMIT' };
    return { ok: true };
  }

  noteDeniedTool(tenantId: string): void {
    this.data(tenantId).denied.push(this.now());
  }

  noteInjectionHit(tenantId: string): void {
    this.data(tenantId).injections.push(this.now());
  }

  /** Flags a burst (last 5 minutes) of denied tool attempts or prompt-injection hits. */
  abuseSignals(tenantId: string, th: { deniedTools: number; injections: number } = { deniedTools: 5, injections: 3 }): { flag: boolean; reasons: string[] } {
    const d = this.data(tenantId);
    this.prune(d);
    const reasons: string[] = [];
    if (d.denied.length >= th.deniedTools) reasons.push('DENIED_TOOL_BURST');
    if (d.injections.length >= th.injections) reasons.push('INJECTION_HITS');
    return { flag: reasons.length > 0, reasons };
  }
}
