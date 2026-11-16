// M15 assistant memory and context window: pure, no I/O.
// Memory never replaces current authorization or current business data: it only carries harmless preferences and short summaries,
// each scoped to one user, tenant and conversation, and it can never carry a permission.
export type Block = { type: string; [k: string]: unknown };
export interface Message {
  role: 'user' | 'assistant';
  content: string | Block[];
}

const blocksOf = (m: Message): Block[] => (Array.isArray(m.content) ? m.content : []);
const hasType = (m: Message, t: string): boolean => blocksOf(m).some((b) => b.type === t);
const sizeOf = (m: Message): number => (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length);

export interface WindowOpts {
  maxMessages: number;
  maxChars: number;
  /** The newest messages that must survive trimming (their tool pairs come with them). */
  keepLast: number;
}

/** A unit is one message, or a tool_use message together with the tool_result that answers it; units are kept or dropped whole. */
function toUnits(messages: Message[]): Message[][] {
  const units: Message[][] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    const next = messages[i + 1];
    if (m.role === 'assistant' && hasType(m, 'tool_use') && next && next.role === 'user' && hasType(next, 'tool_result')) {
      units.push([m, next]);
      i++;
    } else units.push([m]);
  }
  return units;
}

export function buildWindow(messages: Message[], opts: WindowOpts): { messages: Message[]; dropped: Message[]; summaryNeeded: boolean } {
  const units = toUnits(messages);
  let start = units.length;
  let msgCount = 0;
  let chars = 0;
  let protectedLeft = Math.max(0, opts.keepLast);
  while (start > 0) {
    const u = units[start - 1]!;
    const add = u.length;
    const addChars = u.reduce((n, m) => n + sizeOf(m), 0);
    const mustKeep = protectedLeft > 0;
    if (!mustKeep && (msgCount + add > opts.maxMessages || chars + addChars > opts.maxChars)) break;
    start--;
    msgCount += add;
    chars += addChars;
    protectedLeft -= add;
  }
  // The window must open with a person's text turn: never an assistant turn, an orphan tool_result, or a tool_result at all.
  while (start < units.length) {
    const first = units[start]![0]!;
    if (first.role === 'user' && !hasType(first, 'tool_result')) break;
    start++;
  }
  const kept = units.slice(start).flat();
  const dropped = units.slice(0, start).flat();
  return { messages: kept, dropped, summaryNeeded: dropped.length > 0 };
}

/** Deterministic, not model-written: only counts and tool names (topics), never message text or business values. */
export function summariseOlder(dropped: Message[]): string {
  if (dropped.length === 0) return '';
  const people = dropped.filter((m) => m.role === 'user' && !hasType(m, 'tool_result')).length;
  const replies = dropped.filter((m) => m.role === 'assistant').length;
  const tools = new Map<string, number>();
  for (const m of dropped)
    for (const b of blocksOf(m)) if (b.type === 'tool_use' && typeof b.name === 'string') tools.set(b.name, (tools.get(b.name) ?? 0) + 1);
  const topics = [...tools.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([n, c]) => `${n} x${c}`);
  return `Earlier in this conversation ${dropped.length} messages were set aside (${people} from the person, ${replies} from the assistant).${topics.length ? ` Tools used: ${topics.join(', ')}.` : ''} Ask again if a detail is needed.`;
}

// ---- memory ------------------------------------------------------------------------------------------------------------------------------------------------------
export interface MemoryRecord {
  kind: 'preference' | 'summary' | 'fact';
  key: string;
  value: string;
  source: string;
  recordedAt: string;
  conversationId: string;
  userId: string;
  tenantId: string;
}

export interface MemoryContext {
  userId: string;
  tenantId: string;
  conversationId: string;
  now: number;
  maxAgeMs: number;
}

const PREFERENCE_KEYS = new Set(['language', 'currency_format', 'verbosity']);
const PERMISSION_LIKE = /role|permission|approv|grant|admin|privilege|scope|auth|token|password|secret|entitle/i;

export function isStale(rec: Pick<MemoryRecord, 'recordedAt'>, now: number, maxAgeMs: number): boolean {
  const t = Date.parse(rec.recordedAt);
  return Number.isNaN(t) || t > now || now - t > maxAgeMs;
}

export function admitMemory(rec: MemoryRecord, ctx: MemoryContext): { ok: boolean; reason?: string } {
  if (rec.tenantId !== ctx.tenantId) return { ok: false, reason: 'CROSS_TENANT' };
  if (rec.userId !== ctx.userId) return { ok: false, reason: 'CROSS_USER' };
  if (rec.conversationId !== ctx.conversationId) return { ok: false, reason: 'CROSS_CONVERSATION' };
  if (PERMISSION_LIKE.test(rec.key)) return { ok: false, reason: 'PERMISSION_KEY' };
  if (rec.kind === 'preference' && !PREFERENCE_KEYS.has(rec.key)) return { ok: false, reason: 'PREFERENCE_KEY_NOT_ALLOWED' };
  if (rec.kind !== 'preference' && isStale(rec, ctx.now, ctx.maxAgeMs)) return { ok: false, reason: 'STALE' };
  return { ok: true };
}
