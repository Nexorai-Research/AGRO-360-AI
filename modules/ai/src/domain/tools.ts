// Typed tool registry (D3305). An agent never gets SQL, a shell or an arbitrary URL; it can only call a registered tool, which is a thin wrapper over a domain port.
// This file is the pure part: definition checks, the allow-list and argument validation. Wiring to real ports happens in the API layer (ADR 0018 decision 1).
import { DomainError } from '#kernel';
import { tierRule, type RiskTier } from './risk.ts';

export type ToolKind = 'READ' | 'DRAFT' | 'COMMAND';
export interface ToolField {
  type: 'string' | 'number' | 'integer' | 'boolean';
  required?: boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  pattern?: RegExp;
}
export interface ToolDefinition {
  name: string;
  version: number;
  kind: ToolKind;
  tier: RiskTier;
  /** Permission the end user must hold; the tool runs with the user's identity, not a service identity. */
  permission: string;
  input: Readonly<Record<string, ToolField>>;
  timeoutMs: number;
}

const NAME = /^[a-z][a-z0-9_.]{2,63}$/;
const PERMISSION = /^[a-z]+\.[a-z_]+\.[a-z_]+$/;

export function validateDefinition(d: ToolDefinition): void {
  const bad = (m: string): never => {
    throw new DomainError('AI_TOOL_INVALID', `tool ${d.name}: ${m}`);
  };
  if (!NAME.test(d.name)) bad('name must be lower-case letters, digits, dot or underscore');
  if (!Number.isInteger(d.version) || d.version < 1) bad('version must be a positive integer');
  if (!PERMISSION.test(d.permission)) bad('permission must look like <domain>.<resource>.<verb>');
  if (d.timeoutMs <= 0 || d.timeoutMs > 60_000) bad('timeout must be 1..60000 ms');
  if (d.tier === 'PROHIBITED') bad('a prohibited action cannot be a tool');
  if (d.kind === 'READ' && tierRule(d.tier).needsApproval) bad('a READ tool cannot need approval');
  if (d.kind !== 'READ' && !tierRule(d.tier).needsApproval) bad('a DRAFT or COMMAND tool needs approval (tier T2 or T3)');
}

export class ToolRegistry {
  readonly #tools = new Map<string, ToolDefinition>();
  readonly #disabled = new Set<string>();

  register(d: ToolDefinition): void {
    validateDefinition(d);
    if (this.#tools.has(d.name)) throw new DomainError('AI_TOOL_DUPLICATE', `tool ${d.name} is already registered`);
    this.#tools.set(d.name, Object.freeze({ ...d }));
  }
  /** Kill switch per tool (D3305): a disabled tool answers like an unknown one. */
  disable(name: string): void {
    this.#disabled.add(name);
  }
  enable(name: string): void {
    this.#disabled.delete(name);
  }
  get(name: string, userPermissions: readonly string[]): ToolDefinition {
    const t = this.#tools.get(name);
    if (!t || this.#disabled.has(name)) throw new DomainError('AI_TOOL_UNKNOWN', 'unknown tool');
    if (!userPermissions.includes(t.permission)) throw new DomainError('AI_TOOL_DENIED', 'you may not use this tool');
    return t;
  }
  /** Tools this user may see, for the model's tool list. */
  listFor(userPermissions: readonly string[]): ToolDefinition[] {
    return [...this.#tools.values()].filter((t) => !this.#disabled.has(t.name) && userPermissions.includes(t.permission));
  }
}

/** Arguments come from the model, so they are checked independently of it (D07 prompt-injection defence). Unknown fields are refused. */
export function validateArgs(def: ToolDefinition, args: unknown): Record<string, unknown> {
  const bad = (m: string): never => {
    throw new DomainError('AI_ARGS_INVALID', m);
  };
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return bad('arguments must be an object');
  const a = args as Record<string, unknown>;
  for (const k of Object.keys(a)) if (!(k in def.input)) bad(`unknown argument ${k}`);
  for (const [k, f] of Object.entries(def.input)) {
    const v = a[k];
    if (v === undefined || v === null) {
      if (f.required) bad(`${k} is required`);
      continue;
    }
    if (typeof v !== (f.type === 'integer' ? 'number' : f.type)) bad(`${k} must be a ${f.type}`);
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) bad(`${k} must be finite`);
      if (f.type === 'integer' && !Number.isInteger(v)) bad(`${k} must be an integer`);
      if (f.min !== undefined && v < f.min) bad(`${k} is below ${f.min}`);
      if (f.max !== undefined && v > f.max) bad(`${k} is above ${f.max}`);
    }
    if (typeof v === 'string') {
      if (v.length > (f.maxLength ?? 500)) bad(`${k} is too long`);
      if (f.pattern && !f.pattern.test(v)) bad(`${k} has a wrong format`);
    }
  }
  return a;
}
