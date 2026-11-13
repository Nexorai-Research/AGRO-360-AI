// The connectors this build knows (UC-425). A manifest is what a franchise sees in the catalogue before it creates a connection. Nothing here promises a real provider: D3401 says no
// integration is promised until the provider's terms, sandbox and data rights are verified, so the payment connector is a SANDBOX reference adapter that passes the same certification a real
// one would have to pass. A real provider is added by writing an adapter and a manifest for it.
import { ProviderError } from './connector.ts';
import type { ConnectorAdapter, Manifest, Misbehaviour, ProviderHarness } from './connector.ts';

const base = { version: '1.0.0', supportOwner: 'Integration lead', dataResidency: 'India', webhookEvents: [] as string[], configFields: [] as string[] };

export const MANIFESTS: readonly Manifest[] = [
  {
    ...base,
    key: 'sandbox-pay',
    title: 'Sandbox payment gateway (reference adapter, no real money)',
    category: 'PAYMENTS',
    operations: ['createIntent', 'getStatus', 'refund'],
    auth: 'API_KEY_REF',
    rateLimitPerMinute: 120,
    timeoutMs: 8000,
    maxAttempts: 3,
    idempotent: true,
    webhookEvents: ['payment.captured', 'payment.failed'],
    configFields: ['merchantName'],
    local: false,
  },
  {
    ...base,
    key: 'tally-export',
    title: 'Accounting export: Tally voucher file',
    category: 'ACCOUNTING',
    operations: ['exportVouchers'],
    auth: 'NONE',
    rateLimitPerMinute: 30,
    timeoutMs: 30_000,
    maxAttempts: 1,
    idempotent: true,
    configFields: [],
    local: true,
  },
  {
    ...base,
    key: 'csv-export',
    title: 'Accounting export: generic voucher CSV (for any accounting package that imports CSV)',
    category: 'ACCOUNTING',
    operations: ['exportVouchers'],
    auth: 'NONE',
    rateLimitPerMinute: 30,
    timeoutMs: 30_000,
    maxAttempts: 1,
    idempotent: true,
    configFields: [],
    local: true,
  },
  {
    ...base,
    key: 'gst-offline-json',
    title: 'GST software hand-off: GSTR-1 offline-tool JSON and GSTR-3B summary',
    category: 'GST',
    operations: ['buildGstr1', 'buildGstr3b'],
    auth: 'NONE',
    rateLimitPerMinute: 30,
    timeoutMs: 30_000,
    maxAttempts: 1,
    idempotent: true,
    local: true,
  },
  {
    ...base,
    key: 'gov-assisted',
    title: 'Government portal, operator-assisted (a task with a checklist and evidence)',
    category: 'GOV_PORTAL',
    operations: ['createTask'],
    auth: 'OPERATOR',
    rateLimitPerMinute: 60,
    timeoutMs: 5000,
    maxAttempts: 1,
    idempotent: true,
    local: true,
  },
  {
    ...base,
    key: 'catalogue-feed',
    title: 'Manufacturer or supplier catalogue feed (staged for approval, never applied by itself)',
    category: 'CATALOGUE_FEED',
    operations: ['stageFeed'],
    auth: 'NONE',
    rateLimitPerMinute: 30,
    timeoutMs: 30_000,
    maxAttempts: 1,
    idempotent: true,
    local: true,
  },
  {
    ...base,
    key: 'esl-sandbox',
    title: 'Electronic shelf-label gateway (sandbox)',
    category: 'HARDWARE',
    operations: ['pushPrice'],
    auth: 'API_KEY_REF',
    rateLimitPerMinute: 300,
    timeoutMs: 5000,
    maxAttempts: 3,
    idempotent: true,
    configFields: ['gatewayName'],
    local: false,
  },
];
export const manifestOf = (key: string): Manifest | undefined => MANIFESTS.find((m) => m.key === key);

// ---- the sandbox provider --------------------------------------------------------------------------------------------------------------------------------------------------
/** An in-memory payment provider that can be told to misbehave. It remembers what it processed by the reference it was sent, like a real idempotent provider. */
export function sandboxProvider(): { adapter: ConnectorAdapter; harness: ProviderHarness; state: Map<string, Record<string, unknown>> } {
  const state = new Map<string, Record<string, unknown>>();
  let mode: Misbehaviour = 'NONE';
  let failedOnce = false;
  let processed = 0;
  const adapter: ConnectorAdapter = {
    async call(operation, input, ctx) {
      if (mode === 'TIMEOUT') throw new ProviderError('TIMEOUT', 'the provider did not answer in time', { unknown: true });
      if (mode === 'REJECT') throw new ProviderError('REJECTED', 'the provider refused the request', { retryable: false });
      if (mode === 'ALWAYS_5XX' || (mode === 'FAIL_5XX_ONCE' && !failedOnce)) {
        failedOnce = true;
        throw new ProviderError('HTTP_503', 'the provider is unavailable', { retryable: true });
      }
      const seen = state.get(`${operation}:${ctx.providerRef}`);
      if (seen) return seen; // a repeat of the same logical call gets the same answer and is not processed again
      processed++;
      let out: Record<string, unknown>;
      if (operation === 'createIntent')
        out = { providerRef: ctx.providerRef, status: 'PENDING', payUrl: `https://sandbox-pay.example.com/pay/${ctx.providerRef}`, amount: input.amount };
      else if (operation === 'getStatus')
        out = { providerRef: String(input.providerRef ?? ''), status: String(input.simulate ?? 'PENDING'), amount: input.amount ?? null };
      else if (operation === 'refund') out = { providerRef: ctx.providerRef, status: 'COMPLETED', amount: input.amount };
      else if (operation === 'pushPrice') out = { providerRef: ctx.providerRef, status: 'CONFIRMED', shownPrice: input.price };
      else throw new ProviderError('UNSUPPORTED', `operation ${operation} is not supported`, { retryable: false });
      state.set(`${operation}:${ctx.providerRef}`, out);
      return out;
    },
  };
  return {
    adapter,
    state,
    harness: {
      set(m) {
        mode = m;
        failedOnce = false;
      },
      processed: () => processed,
    },
  };
}
