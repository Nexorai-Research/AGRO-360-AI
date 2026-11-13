// Observability foundation (SAD V3.0 §13): OpenTelemetry tracing over OTLP/HTTP + correlation ids + structured JSON logs.
import { randomUUID } from 'node:crypto';
import { trace, SpanStatusCode } from '@opentelemetry/api';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';

export interface TracingHandle {
  shutdown(): Promise<void>;
}

/** Starts tracing. Returns a no-op handle when no endpoint is configured so tests and CI never need a collector. */
export function startTracing(serviceName: string, endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT): TracingHandle {
  if (!endpoint) return { shutdown: async () => undefined };
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ 'service.name': serviceName }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }))],
  });
  provider.register();
  return { shutdown: () => provider.shutdown() };
}

/** Runs fn inside a span; records errors. Attributes must never contain personal data or secrets. */
export async function withSpan<T>(name: string, attrs: Record<string, string | number | boolean>, fn: () => Promise<T>): Promise<T> {
  return trace.getTracer('agro360').startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      return await fn();
    } catch (e) {
      span.recordException(e as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw e;
    } finally {
      span.end();
    }
  });
}

export function newCorrelationId(): string {
  return randomUUID();
}
/** Accepts a caller-supplied correlation id only if it is a short safe token; otherwise generates one (prevents log injection). */
export function acceptCorrelationId(v: string | undefined): string {
  return v && /^[A-Za-z0-9._-]{8,64}$/.test(v) ? v : newCorrelationId();
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
// secrets, and personal data a log line has no business carrying (UC-278: personal-data redaction in logs)
const SECRET_KEYS = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|mobile|phone|e-?mail|aadhaar|aadhar|account_?(no|number)|ifsc|dob|birth_?date/i;
export function redact(o: unknown, depth = 0): unknown {
  if (depth > 5 || o === null || typeof o !== 'object') return o;
  if (Array.isArray(o)) return o.map((x) => redact(x, depth + 1));
  return Object.fromEntries(Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.test(k) ? '[redacted]' : redact(v, depth + 1)]));
}
export function log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(redact(fields) as object) })}\n`);
}
