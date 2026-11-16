// Provider abstraction for the assistant: contract, error mapping, strict response parsing, retry rules, circuit breaker, model choice.
// Pure: time and randomness are injected. It only describes the providers that already exist; it adds none.
import { DomainError } from '#kernel';

export type Block = { type: string; [k: string]: unknown };
export type LlmMessage = { role: 'user' | 'assistant'; content: string | Block[] };

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: readonly unknown[];
  maxTokens: number;
  stream?: false;
}

export interface LlmResponse {
  content: Block[];
  stopReason: string;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
}

export interface LlmProvider {
  id: string;
  model: string;
  complete(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}

export type ProviderErrorCategory = 'TIMEOUT' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'AUTH' | 'BAD_REQUEST' | 'INVALID_RESPONSE';

// Fixed sentences only: provider text, headers and keys never reach the person.
const PUBLIC: Record<ProviderErrorCategory, string> = {
  TIMEOUT: 'The assistant took too long to answer. Please try again.',
  RATE_LIMITED: 'The assistant is busy right now. Please try again in a moment.',
  UNAVAILABLE: 'The assistant is not available right now. Please try again later.',
  AUTH: 'The assistant is not set up correctly. Please contact support.',
  BAD_REQUEST: 'The assistant could not handle that request.',
  INVALID_RESPONSE: 'The assistant gave an answer that could not be used. Please try again.',
};
const RETRYABLE = new Set<ProviderErrorCategory>(['TIMEOUT', 'RATE_LIMITED', 'UNAVAILABLE']);

export function normalizeProviderError(
  status: number | undefined,
  err?: unknown,
): { category: ProviderErrorCategory; retryable: boolean; publicMessage: string } {
  const name = err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : '';
  let category: ProviderErrorCategory;
  if (name === 'AbortError' || name === 'TimeoutError' || status === 408 || status === 504) category = 'TIMEOUT';
  else if (status === 429) category = 'RATE_LIMITED';
  else if (status === 401 || status === 403) category = 'AUTH';
  else if (status !== undefined && status >= 400 && status < 500) category = 'BAD_REQUEST';
  else if (err instanceof SyntaxError || (err instanceof DomainError && err.code === 'ASSISTANT_UNAVAILABLE')) category = 'INVALID_RESPONSE';
  else category = 'UNAVAILABLE'; // 5xx, 529 overloaded, network errors, anything unknown
  return { category, retryable: RETRYABLE.has(category), publicMessage: PUBLIC[category] };
}

const malformed = (): never => {
  throw new DomainError('ASSISTANT_UNAVAILABLE', PUBLIC.INVALID_RESPONSE);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Strictly validates a Messages-API style reply. Anything off is rejected: a malformed reply is never an answer. */
export function parseProviderResponse(raw: unknown): Omit<LlmResponse, 'latencyMs'> {
  if (!isObj(raw) || !Array.isArray(raw.content) || raw.content.length === 0) return malformed();
  const content: Block[] = [];
  for (const b of raw.content) {
    if (!isObj(b)) return malformed();
    if (b.type === 'text') {
      if (typeof b.text !== 'string') return malformed();
      content.push({ type: 'text', text: b.text });
    } else if (b.type === 'tool_use') {
      if (typeof b.id !== 'string' || !b.id || typeof b.name !== 'string' || !b.name || !isObj(b.input)) return malformed();
      content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input });
    } else return malformed();
  }
  const u = raw.usage;
  if (typeof raw.stop_reason !== 'string') return malformed();
  // usage is accounting, not part of the answer: absent = not reported (counted as 0, never guessed); present but malformed = the reply is not trusted
  if (u === undefined) return { content, stopReason: raw.stop_reason, usage: { inputTokens: 0, outputTokens: 0 } };
  if (!isObj(u) || !isCount(u.input_tokens) || !isCount(u.output_tokens)) return malformed();
  return { content, stopReason: raw.stop_reason, usage: { inputTokens: u.input_tokens, outputTokens: u.output_tokens } };
}

export const MAX_RETRIES = 2;

/** Delay before retry number `attempt` (0 = first retry): 500ms, 1s, ... with 50-100% jitter. `rand` returns [0,1). */
export function retryDelayMs(attempt: number, rand: () => number): number {
  const base = 500 * 2 ** Math.max(0, attempt);
  return Math.round(base * (0.5 + 0.5 * rand()));
}

/** `attempt` = retries already made. Never retry once a consequential tool ran: it could repeat a real action. */
export function mayRetry(a: { category: ProviderErrorCategory; attempt: number; hadConsequentialCall: boolean }): boolean {
  return RETRYABLE.has(a.category) && a.attempt < MAX_RETRIES && !a.hadConsequentialCall;
}

export type BreakerState = 'closed' | 'open' | 'half-open';

export class CircuitBreaker {
  private failures: number[] = [];
  private openedAt: number | null = null;
  private probing = false;
  private readonly now: () => number;
  private readonly threshold: number;
  private readonly windowMs: number;
  private readonly openMs: number;
  constructor(now: () => number, threshold = 5, windowMs = 60_000, openMs = 30_000) {
    this.now = now;
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.openMs = openMs;
  }

  state(): BreakerState {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt >= this.openMs ? 'half-open' : 'open';
  }

  /** True when a call may go out. In half-open exactly one probe is allowed until it reports. */
  allow(): boolean {
    const s = this.state();
    if (s === 'closed') return true;
    if (s === 'open' || this.probing) return false;
    this.probing = true;
    return true;
  }

  success(): void {
    this.failures = [];
    this.openedAt = null;
    this.probing = false;
  }

  failure(): void {
    const t = this.now();
    if (this.state() === 'half-open') {
      this.openedAt = t; // the probe failed: open again for a full period
      this.probing = false;
      return;
    }
    this.failures = this.failures.filter((f) => t - f < this.windowMs);
    this.failures.push(t);
    if (this.failures.length >= this.threshold) {
      this.openedAt = t;
      this.failures = [];
    }
  }
}

/** Only approved models are ever returned. The fallback must itself be approved or the config is rejected. */
export function selectModel(cfg: { primary: string; fallback?: string; allowed: readonly string[] }, circuitOpen: boolean): string {
  if (!cfg.allowed.includes(cfg.primary)) throw new DomainError('ASSISTANT_UNAVAILABLE', 'The configured assistant model is not approved.');
  if (cfg.fallback !== undefined && !cfg.allowed.includes(cfg.fallback)) {
    throw new DomainError('ASSISTANT_UNAVAILABLE', 'The configured fallback model is not approved.');
  }
  return circuitOpen && cfg.fallback !== undefined ? cfg.fallback : cfg.primary;
}
