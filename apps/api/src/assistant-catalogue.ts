// WP-T3a / WP-T3d: the catalogue of what the assistant's tools are, and the server-side review of what the model asks for.
// A tool call from the model is only a REQUEST. Before it reaches the browser, platform code (never the model) checks that the tool exists in this catalogue, that its arguments have the shape the
// tool declares, and - for a tool that needs a permission - that the signed-in person holds it. Anything else is refused and replaced by a fixed sentence; the refusal is recorded in the decision log.
// The browser still checks again and the API behind it is the final authority: this is one more independent layer, not a replacement for either.
//
// Classes follow the approved scheme: A read (and screen-only actions), B prepare or draft, C approved execution, D restricted or prohibited. No tool of class B or D exists in the chat today.
// What is NOT decided here: the control level of `add_customer` (a confirmation card today; whether it also needs a server-side approval is decision VF-04), hence its tier is null.
import type { Block } from './assistant-contract.ts';
import { TOOLS } from './assistant-core.ts';

export type ActionClass = 'A' | 'B' | 'C' | 'D';
export interface ToolMeta {
  class: ActionClass;
  /** Risk tier of the action registry's scheme; null while the owner's decision is open. */
  tier: 'T0' | 'T3' | null;
  /** Permissions the person must hold for the tool itself (the API checks the rest, route by route). */
  permissions: readonly string[];
  executor: 'browser';
  /** 'card' when the person confirms on screen before the tool runs. */
  confirm: 'none' | 'card';
}
const read: ToolMeta = { class: 'A', tier: 'T0', permissions: [], executor: 'browser', confirm: 'none' };
export const TOOL_META: Readonly<Record<string, ToolMeta>> = {
  get: read,
  navigate: read,
  open_customer: read,
  find_screen: read,
  see_screen: read,
  fill_field: read, // types into a field of the screen; never submits; protected fields are refused by the browser
  search_page: read,
  highlight: read,
  set_theme: read,
  set_language: read,
  toggle_header: read,
  sign_out: { class: 'A', tier: 'T0', permissions: [], executor: 'browser', confirm: 'card' },
  add_customer: { class: 'C', tier: null, permissions: ['customer.create'], executor: 'browser', confirm: 'card' },
  record_payment: { class: 'C', tier: 'T3', permissions: ['receipt.create'], executor: 'browser', confirm: 'card' },
};

export type Refusal = { tool: string; reason: 'UNKNOWN' | 'INVALID' | 'DENIED' | 'BLOCKED' };
export const REFUSED_TEXT = 'I could not run that request. Please check that your role allows it, or ask in another way.';
export const WRITES_OFF_TEXT =
  'Recording payments and adding customers through the assistant is switched off on this server. Please use the Receipts or Customers screen.';

type Schema = { type?: string; properties?: Record<string, { type?: string; enum?: readonly string[]; maxLength?: number }>; required?: readonly string[] };
const kindOf = (v: unknown): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * F1: the arguments have the shape the tool declares, and the two representations the browser tools already accept are normalised here, explicitly: a numeric string for a number
 * (digits with an optional fraction, nothing else; an empty or non-numeric string is refused) and the exact strings "true" and "false" for a boolean. Nothing else is coerced: no
 * truthiness, no NaN or Infinity, no other type. Required keys, declared types, allowed values and length limits are checked as before; extra keys are ignored (the browser reads only
 * what it knows). Returns the arguments the browser will receive, or null when they are refused.
 */
export function normaliseArgs(schema: Schema, input: unknown): Record<string, unknown> | null {
  if (kindOf(input) !== 'object') return null;
  const o: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const k of schema.required ?? []) if (!(k in o) || o[k] === undefined || o[k] === null) return null;
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (!(k in o) || o[k] === undefined) continue;
    if (p.type === 'number' && typeof o[k] === 'string') {
      const t = (o[k] as string).trim();
      if (!NUMERIC.test(t)) return null;
      o[k] = Number(t);
    } else if (p.type === 'boolean' && typeof o[k] === 'string') {
      if (o[k] !== 'true' && o[k] !== 'false') return null;
      o[k] = o[k] === 'true';
    }
    if (p.type && kindOf(o[k]) !== p.type) return null;
    if (p.type === 'number' && !Number.isFinite(o[k])) return null;
    if (p.enum && !p.enum.includes(o[k] as string)) return null;
    if (typeof o[k] === 'string' && p.maxLength !== undefined && (o[k] as string).length > p.maxLength) return null;
  }
  return o;
}
/** Whether the arguments are acceptable (after the normalisation above). */
export const argsMatch = (schema: Schema, input: unknown): boolean => normaliseArgs(schema, input) !== null;

/**
 * The review. `held` is the person's permission list as resolved by the server; when it is not established (a subject without a directory entry) the permission part is skipped and the API
 * remains the authority. Returns the answer with refused tool calls removed and the refusals; when anything was refused a fixed sentence is added and a stop reason of tool_use is corrected.
 */
export function reviewToolRequests(
  content: readonly Block[],
  stopReason: string,
  held: readonly string[] | undefined,
  /** false: class C tools (business writes) are removed (G22: no chat writes without server-side approval, WP-T3b). The default keeps the pure function permissive; the orchestrator passes the server setting. */
  allowWrites = true,
): { content: Block[]; stopReason: string; refusals: Refusal[] } {
  const refusals: Refusal[] = [];
  const kept: Block[] = [];
  for (const b of content) {
    if (b.type !== 'tool_use') {
      kept.push(b);
      continue;
    }
    const name = String(b.name);
    const meta = Object.hasOwn(TOOL_META, name) ? TOOL_META[name] : undefined;
    const def = TOOLS.find((t) => t.name === name);
    if (!meta || !def) refusals.push({ tool: name.slice(0, 40), reason: 'UNKNOWN' });
    else {
      const args = normaliseArgs(def.input_schema as Schema, b.input);
      if (meta.class === 'C' && !allowWrites) refusals.push({ tool: name, reason: 'BLOCKED' });
      else if (!args) refusals.push({ tool: name, reason: 'INVALID' });
      else if (held && meta.permissions.some((p) => !held.includes(p))) refusals.push({ tool: name, reason: 'DENIED' });
      else kept.push({ ...b, input: args }); // the browser receives the normalised arguments
    }
  }
  if (!refusals.length) return { content: kept, stopReason, refusals }; // `kept` holds every block, with the normalised arguments
  kept.push({ type: 'text', text: refusals.every((r) => r.reason === 'BLOCKED') ? WRITES_OFF_TEXT : REFUSED_TEXT });
  return { content: kept, stopReason: kept.some((b) => b.type === 'tool_use') ? stopReason : 'end_turn', refusals };
}
