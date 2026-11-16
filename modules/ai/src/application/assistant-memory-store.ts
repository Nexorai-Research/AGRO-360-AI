// Assistant memory (Prompt 13): the person's own PREFERENCES only (language, currency format, answer length). Memory never grants anything (no permission, role or approval can be
// stored: admitMemory refuses such keys) and never replaces current data: the assistant still reads the live record for every figure. Persists in schema `ai` only.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { admitMemory } from '../domain/assistant-memory.ts';

const invalid = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

export const MEMORY_VALUES = {
  language: ['en', 'hi', 'mr', 'ja'],
  verbosity: ['short', 'normal', 'detailed'],
  currency_format: ['indian', 'international'],
} as const;
export type MemoryKey = keyof typeof MEMORY_VALUES;
export const MEMORY_KEYS = Object.keys(MEMORY_VALUES) as MemoryKey[];

export interface MemoryItem {
  key: MemoryKey;
  value: string;
  recordedAt: string;
}
export interface AssistantPreferences {
  language?: 'en' | 'hi' | 'mr' | 'ja';
  verbosity?: 'short' | 'normal' | 'detailed';
  currency_format?: string;
}

const owner = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'a signed-in person is required');
  return tx.ctx.actorId;
};

/** Validates a key and value with the admission rules of assistant-memory.ts plus the allowed values; a bad one is a 400. */
export function assertPreference(key: string, value: string, tx: Tx): asserts key is MemoryKey {
  const rec = {
    kind: 'preference' as const,
    key,
    value,
    source: 'USER',
    recordedAt: new Date().toISOString(),
    conversationId: '',
    userId: owner(tx),
    tenantId: tx.ctx.tenantId,
  };
  const ok = admitMemory(rec, { userId: rec.userId, tenantId: rec.tenantId, conversationId: '', now: Date.now(), maxAgeMs: Number.MAX_SAFE_INTEGER });
  if (!ok.ok) throw invalid('key', 'not an assistant preference');
  const allowed = (MEMORY_VALUES as Record<string, readonly string[]>)[key];
  if (!allowed) throw invalid('key', 'not an assistant preference');
  if (typeof value !== 'string' || !allowed.includes(value)) throw invalid('value', `must be one of: ${allowed.join(', ')}`);
}

interface Row {
  key: MemoryKey;
  value: string;
  recorded_at: Date;
}
const item = (r: Row): MemoryItem => ({ key: r.key, value: r.value, recordedAt: r.recorded_at.toISOString() });

export async function listMemory(tx: Tx): Promise<{ items: MemoryItem[] }> {
  const r = await tx.query<Row>(`SELECT key, value, recorded_at FROM ai.assistant_memory WHERE owner_id = $1 ORDER BY key`, [owner(tx)]);
  return { items: r.rows.map(item) };
}

/** Upsert of the caller's own preference. */
export async function setMemory(tx: Tx, key: string, value: string): Promise<MemoryItem> {
  assertPreference(key, value, tx);
  const r = await tx.query<Row>(
    `INSERT INTO ai.assistant_memory (tenant_id, owner_id, key, value) VALUES (shared.current_tenant(), $1, $2, $3)
     ON CONFLICT (tenant_id, owner_id, key) DO UPDATE SET value = EXCLUDED.value, recorded_at = now()
     RETURNING key, value, recorded_at`,
    [owner(tx), key, value],
  );
  return item(r.rows[0]!);
}

/** Forgets one preference (a key that is not stored is a no-op). */
export async function forgetMemory(tx: Tx, key: string): Promise<void> {
  if (!(MEMORY_KEYS as string[]).includes(key)) throw invalid('key', 'not an assistant preference');
  await tx.query(`DELETE FROM ai.assistant_memory WHERE owner_id = $1 AND key = $2`, [owner(tx), key]);
}

export async function forgetAllMemory(tx: Tx): Promise<number> {
  const r = await tx.query(`DELETE FROM ai.assistant_memory WHERE owner_id = $1`, [owner(tx)]);
  return r.rowCount ?? 0;
}

/** The caller's own preferences as a plain object (empty when none). Only to shape answers: it never grants anything and never replaces current data. */
export async function getAssistantPreferences(tx: Tx): Promise<AssistantPreferences> {
  if (!tx.ctx.actorId) return {};
  const { items } = await listMemory(tx);
  const out: Record<string, string> = {};
  for (const i of items) out[i.key] = i.value;
  return out as AssistantPreferences;
}
