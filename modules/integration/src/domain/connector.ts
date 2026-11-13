// The connector framework (D3401): capability manifests, the policy every outside call runs under (timeout, retries with backoff, unknown outcomes, circuit breaker), and the certification
// suite an adapter must pass before it is listed. Pure: the adapters and the clock are passed in, so the rules are tested without a network.
import { createHash } from 'node:crypto';

export type ConnectorCategory = 'PAYMENTS' | 'ACCOUNTING' | 'GST' | 'GOV_PORTAL' | 'CATALOGUE_FEED' | 'HARDWARE';
export interface Manifest {
  key: string;
  title: string;
  version: string;
  category: ConnectorCategory;
  /** Operations a franchise can switch on for a connection. */
  operations: readonly string[];
  auth: 'NONE' | 'API_KEY_REF' | 'OAUTH_REF' | 'OPERATOR';
  rateLimitPerMinute: number;
  timeoutMs: number;
  maxAttempts: number;
  idempotent: boolean;
  webhookEvents: readonly string[];
  supportOwner: string;
  dataResidency: string;
  /** What the adapter needs in `config` (names only). */
  configFields: readonly string[];
  /** True when nothing leaves the system: the adapter produces a file or a task for a person. */
  local: boolean;
}

export function manifestProblems(m: Manifest): string[] {
  const p: string[] = [];
  if (!/^[a-z][a-z0-9_.-]{2,60}$/.test(m.key)) p.push('key');
  if (!/^\d+\.\d+\.\d+$/.test(m.version)) p.push('version');
  if (m.operations.length === 0) p.push('operations');
  if (m.timeoutMs < 500 || m.timeoutMs > 60_000) p.push('timeoutMs');
  if (m.maxAttempts < 1 || m.maxAttempts > 6) p.push('maxAttempts');
  if (m.rateLimitPerMinute < 1) p.push('rateLimitPerMinute');
  if (!m.supportOwner.trim()) p.push('supportOwner');
  if (!m.dataResidency.trim()) p.push('dataResidency');
  if (!m.local && !m.idempotent) p.push('idempotent (a call that leaves the system must be repeatable safely)');
  return p;
}

/** What an adapter throws. `unknown` = the provider may have processed the call (timeout, connection lost after sending); `retryable` = worth another try. */
export class ProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly unknown: boolean;
  constructor(code: string, message: string, o: { retryable?: boolean; unknown?: boolean } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = o.retryable ?? false;
    this.unknown = o.unknown ?? false;
  }
}

export interface AdapterCall {
  /** Deterministic reference for this call: the same logical call always sends the same one, so the provider can recognise a repeat. */
  providerRef: string;
  config: Record<string, unknown>;
  credentialRef: string | null;
  environment: 'SANDBOX' | 'PRODUCTION';
  timeoutMs: number;
  /** The franchise the call is made for: a local adapter (one that works inside this system) opens its own tenant transaction with it. */
  tenantId: string;
}
export interface ConnectorAdapter {
  call(operation: string, input: Record<string, unknown>, ctx: AdapterCall): Promise<unknown>;
}

export const providerRefFor = (connectionId: string, operation: string, idempotencyKey: string): string =>
  `a360_${createHash('sha256').update(`${connectionId}|${operation}|${idempotencyKey}`).digest('hex').slice(0, 32)}`;

export type PolicyOutcome =
  { status: 'SUCCEEDED'; attempts: number; result: unknown } | { status: 'FAILED' | 'UNKNOWN' | 'DEAD'; attempts: number; code: string; message: string };

/** Retries 5xx-type failures with exponential backoff and jitter; a timeout is UNKNOWN and is never retried blindly; a permanent refusal is FAILED at once; running out of tries is DEAD. */
export async function executeWithPolicy(
  adapter: ConnectorAdapter,
  operation: string,
  input: Record<string, unknown>,
  ctx: AdapterCall,
  policy: { maxAttempts: number; sleep: (ms: number) => Promise<void>; baseMs?: number; jitter?: () => number },
): Promise<PolicyOutcome> {
  let attempts = 0;
  const base = policy.baseMs ?? 500;
  for (;;) {
    attempts++;
    try {
      return { status: 'SUCCEEDED', attempts, result: await adapter.call(operation, input, ctx) };
    } catch (e) {
      const err =
        e instanceof ProviderError ? e : new ProviderError('ADAPTER_ERROR', e instanceof Error ? e.message : String(e), { retryable: false, unknown: true });
      if (err.unknown) return { status: 'UNKNOWN', attempts, code: err.code, message: err.message.slice(0, 300) };
      if (!err.retryable) return { status: 'FAILED', attempts, code: err.code, message: err.message.slice(0, 300) };
      if (attempts >= policy.maxAttempts) return { status: 'DEAD', attempts, code: err.code, message: err.message.slice(0, 300) };
      await policy.sleep(Math.round(base * 2 ** (attempts - 1) * (1 + 0.2 * (policy.jitter ? policy.jitter() : 0))));
    }
  }
}

// ---- circuit breaker -----------------------------------------------------------------------------------------------------------------------------------------------------
export const BREAKER_AFTER = 5;
/** Minutes the circuit stays open after the nth failure in a row beyond the threshold: 1, 2, 4, ... capped at 15. */
export const breakerMinutes = (streak: number): number => (streak < BREAKER_AFTER ? 0 : Math.min(15, 2 ** (streak - BREAKER_AFTER)));
export const circuitOpen = (openUntil: Date | null, now: Date): boolean => !!openUntil && openUntil.getTime() > now.getTime();

// ---- certification ----------------------------------------------------------------------------------------------------------------------------------------------------------
export interface Scenario {
  name: string;
  ok: boolean;
  detail?: string;
}
/** How a test provider should misbehave for the next calls. */
export type Misbehaviour = 'NONE' | 'FAIL_5XX_ONCE' | 'ALWAYS_5XX' | 'TIMEOUT' | 'REJECT';
export interface ProviderHarness {
  set(m: Misbehaviour): void;
  /** How many times the provider really processed the operation (not how many times it was called). */
  processed(): number;
}
/**
 * The standard contract suite (D3401 s8). `make` builds the adapter against a harness that can fail on command. The adapter passes only if it behaves under every scenario: succeeds, survives
 * one transient failure, records a timeout as unknown, does not retry a refusal, and does not process the same logical call twice.
 */
export async function certify(
  manifest: Manifest,
  operation: string,
  input: Record<string, unknown>,
  make: () => { adapter: ConnectorAdapter; harness: ProviderHarness },
): Promise<{ passed: boolean; scenarios: Scenario[] }> {
  const scenarios: Scenario[] = [];
  const problems = manifestProblems(manifest);
  scenarios.push({ name: 'manifest is complete', ok: problems.length === 0, ...(problems.length ? { detail: problems.join(', ') } : {}) });
  const ctx = (ref: string): AdapterCall => ({
    providerRef: ref,
    config: {},
    credentialRef: null,
    environment: 'SANDBOX',
    timeoutMs: manifest.timeoutMs,
    tenantId: 'certification',
  });
  const policy = { maxAttempts: manifest.maxAttempts, sleep: async () => undefined, jitter: () => 0 };
  const run = async (m: Misbehaviour, ref: string, times = 1) => {
    const { adapter, harness } = make();
    harness.set(m);
    let last: PolicyOutcome | undefined;
    for (let i = 0; i < times; i++) last = await executeWithPolicy(adapter, operation, input, ctx(ref), policy);
    return { last: last!, processed: harness.processed() };
  };
  const ok = await run('NONE', providerRefFor('c', operation, 'k1'));
  scenarios.push({ name: 'a normal call succeeds', ok: ok.last.status === 'SUCCEEDED' && ok.processed === 1 });
  const flaky = await run('FAIL_5XX_ONCE', providerRefFor('c', operation, 'k2'));
  scenarios.push({
    name: 'one transient failure is retried and the call succeeds once',
    ok: flaky.last.status === 'SUCCEEDED' && flaky.last.attempts === 2 && flaky.processed === 1,
  });
  const down = await run('ALWAYS_5XX', providerRefFor('c', operation, 'k3'));
  scenarios.push({
    name: 'a provider that stays down ends dead after the allowed attempts',
    ok: down.last.status === 'DEAD' && down.last.attempts === manifest.maxAttempts,
  });
  const slow = await run('TIMEOUT', providerRefFor('c', operation, 'k4'));
  scenarios.push({ name: 'a timeout is recorded as unknown and not retried', ok: slow.last.status === 'UNKNOWN' && slow.last.attempts === 1 });
  const no = await run('REJECT', providerRefFor('c', operation, 'k5'));
  scenarios.push({ name: 'a refusal is final and not retried', ok: no.last.status === 'FAILED' && no.last.attempts === 1 });
  const twice = await run('NONE', providerRefFor('c', operation, 'k6'), 2);
  scenarios.push({ name: 'the same call twice is processed once by the provider', ok: twice.last.status === 'SUCCEEDED' && twice.processed === 1 });
  return { passed: scenarios.every((s) => s.ok), scenarios };
}
