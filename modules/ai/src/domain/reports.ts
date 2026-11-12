// Natural-language report helpers (UC-250, UC-379, UC-380). All pure: no data is read here.
//  - figure check: every number in a model-written wording must already be in the report (D13: no model writes numbers);
//  - name filters: a branch / product / customer NAME in a question is found, then resolved to an id against a list the API reads under the asker's own permissions;
//  - follow-up questions: the previous PLAN (sent back by the client, never stored here) is changed by what the new question names.
import { REPORTS, parsePeriod, planReport } from './nlreport.ts';
import type { Period, ReportPlan } from './nlreport.ts';

// ---- figure check ---------------------------------------------------------------------------------------------------------------------------------------------
/** Every number written in `text`, normalised (no thousands commas, no currency sign, no percent sign, no leading zeros). Words that spell numbers are not numbers here: the model is told to use digits. */
export function numbersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\d+(?:[,.]\d+)*/g)) {
    // 1,23,456.50 -> 123456.5 ; 12.50 -> 12.5 ; a trailing dot ("in 2026.") is not part of the number
    const raw = m[0].replace(/[.,]+$/, '');
    const lastDot = raw.lastIndexOf('.');
    const lastComma = raw.lastIndexOf(',');
    // a comma followed by exactly 1-2 digits at the end with no dot could be a decimal comma; we treat commas as grouping, as the drafts always do (en-IN)
    const clean = lastDot > lastComma ? raw.slice(0, lastDot).replace(/,/g, '') + raw.slice(lastDot) : raw.replace(/,/g, '');
    const n = Number(clean);
    out.push(Number.isFinite(n) ? String(n) : clean);
  }
  return out;
}
export interface FigureCheckResult {
  ok: boolean;
  /** Numbers in the candidate that are not in the report. */
  unknown: string[];
}
/** The candidate text may only use numbers that already appear in the template draft (which is built from the report's own figures). Anything else is refused. */
export function checkFigures(candidate: string, reportTexts: readonly string[]): FigureCheckResult {
  const allowed = new Set(reportTexts.flatMap(numbersIn));
  const unknown = [...new Set(numbersIn(candidate).filter((n) => !allowed.has(n)))];
  return { ok: unknown.length === 0, unknown };
}
/** The prompt for the optional wording step. The model gets the template text only (the report's own sentences) and may only rephrase. */
export function polishPrompt(paragraphs: readonly string[]): { system: string; prompt: string } {
  return {
    system:
      'You rewrite a short business report summary for the owner of an agri-input shop in India. Rewrite the text below in clear, friendly plain English. ' +
      'Rules: use ONLY the numbers that are in the text, written the same way; do not add, round, convert, total or compare any number; do not add facts, advice or opinions; ' +
      'keep every name as written; keep it to the same number of paragraphs. Reply with the rewritten text only, paragraphs separated by a blank line.',
    prompt: paragraphs.join('\n\n'),
  };
}
/** Splits the model's answer into paragraphs (blank-line separated), trimmed. */
export function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);
}

// ---- name filters ---------------------------------------------------------------------------------------------------------------------------------------------
export type NameKind = 'branch' | 'product' | 'customer';
export interface NameRef {
  kind: NameKind;
  text: string;
}
const STOP = new Set(
  (
    'in at for of on by to from and or the a an with per wise top best last this next past during named called is are was were show give tell me my all every each ' +
    'sale sales sold purchase purchases bought stock inventory profit margin collection collections report reports summary expiry expiring dashboard tax gst ' +
    'today yesterday week weeks month months year years day days quarter so far branch branches product products item items customer customers farmer ' +
    'kal aaj ka ki ke ko se me mein ka pichle is hafte mahine saal'
  ).split(' '),
);
const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const tokens = (s: string): string[] => s.split(/[^\p{L}\p{N}'’-]+/u).filter((t) => t.length > 0);

/** Names a question gives for a branch, a product or a customer: "branch Pune", "Pune branch", "product Urea", "customer Ramesh Patil", or a quoted name next to the word. */
export function extractNames(question: string): NameRef[] {
  const out: NameRef[] = [];
  const q = question.replace(/\s+/g, ' ').trim();
  const add = (kind: NameKind, text: string): void => {
    const t = text.trim();
    if (t.length >= 2 && t.length <= 60 && !out.some((o) => o.kind === kind && norm(o.text) === norm(t))) out.push({ kind, text: t });
  };
  // quoted: branch "Pune East", product 'Urea 50kg'
  for (const m of q.matchAll(/\b(branch|product|item|customer|farmer)\s+(?:named\s+|called\s+)?["“'‘]([^"”'’]{2,60})["”'’]/giu)) {
    const w = (m[1] as string).toLowerCase();
    add(w === 'branch' ? 'branch' : w === 'product' || w === 'item' ? 'product' : 'customer', m[2] as string);
  }
  // unquoted, after the word: stops at a stop word (a period word, a report word, a preposition)
  const after = /\b(branch|product|item|customer|farmer)\s+(?:named\s+|called\s+)?([\p{L}\p{N}][\p{L}\p{N}'’.-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’.-]*){0,3})/giu;
  for (let m = after.exec(q); m !== null; m = after.exec(q)) {
    // the next search starts right after the kind word, so a second kind word inside this match ("product Urea and customer Patil") is still found
    after.lastIndex = m.index + (m[1] as string).length;
    const w = (m[1] as string).toLowerCase();
    const kind: NameKind = w === 'branch' ? 'branch' : w === 'product' || w === 'item' ? 'product' : 'customer';
    const picked: string[] = [];
    for (const t of tokens(m[2] as string)) {
      if (STOP.has(t.toLowerCase().replace(/[.']+$/, ''))) break;
      picked.push(t.replace(/[.,]+$/, ''));
    }
    if (picked.length > 0 && !/^["“'‘]/.test(m[2] as string)) add(kind, picked.join(' '));
  }
  // before the word: "Pune branch", "in the Pune East branch"
  for (const m of q.matchAll(/\b(?:in|at|for|of|from)\s+(?:the\s+)?([\p{L}\p{N}][\p{L}\p{N}'’-]*(?:\s+[\p{L}\p{N}][\p{L}\p{N}'’-]*){0,2})\s+branch\b/giu)) {
    const picked = tokens(m[1] as string).filter((t) => !STOP.has(t.toLowerCase()));
    if (picked.length > 0) add('branch', picked.join(' '));
  }
  return out;
}

export interface NameCandidate {
  id: string;
  label: string;
  /** Something to tell two of the same name apart (a product code, a village). */
  hint?: string;
}
export type NameResolution = { state: 'RESOLVED'; id: string; label: string } | { state: 'AMBIGUOUS'; candidates: NameCandidate[] } | { state: 'NOT_FOUND' };
/** The id for a name: an exact (case and punctuation insensitive) match wins; otherwise every candidate containing all the words. Two or more matches are AMBIGUOUS: the person is asked which. */
export function resolveName(text: string, candidates: readonly NameCandidate[]): NameResolution {
  const want = norm(text);
  if (!want) return { state: 'NOT_FOUND' };
  const exact = candidates.filter((c) => norm(c.label) === want);
  const pool =
    exact.length > 0
      ? exact
      : candidates.filter((c) => {
          const have = norm(c.label);
          return want.split(' ').every((w) => have.includes(w));
        });
  if (pool.length === 1) return { state: 'RESOLVED', id: pool[0]!.id, label: pool[0]!.label };
  if (pool.length > 1)
    return { state: 'AMBIGUOUS', candidates: pool.slice(0, 8).map((c) => ({ id: c.id, label: c.label, ...(c.hint ? { hint: c.hint } : {}) })) };
  return { state: 'NOT_FOUND' };
}

// ---- follow-up questions --------------------------------------------------------------------------------------------------------------------------------------
/** What the client sends back to continue a conversation: the previous plan in its structured form. It is checked field by field (see readMemory); nothing is kept on the server. */
export interface ReportMemory {
  report: string;
  params: Record<string, string>;
  filters: { branchId?: string; productId?: string; customerId?: string };
}
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Takes whatever the client sent as "previous" and keeps only what is a valid plan; anything else is dropped (null). */
export function readMemory(v: unknown): ReportMemory | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const rep = REPORTS.find((r) => r.id === o.report);
  if (!rep) return null;
  const p = typeof o.params === 'object' && o.params !== null ? (o.params as Record<string, unknown>) : {};
  const params: Record<string, string> = {};
  for (const k of ['from', 'to'] as const) if (typeof p[k] === 'string' && ISO.test(p[k] as string)) params[k] = p[k] as string;
  if (typeof p.groupBy === 'string' && rep.groups.includes(p.groupBy)) params.groupBy = p.groupBy;
  if (typeof p.limit === 'string' && /^\d{1,3}$/.test(p.limit)) params.limit = p.limit;
  const f = typeof o.filters === 'object' && o.filters !== null ? (o.filters as Record<string, unknown>) : {};
  const filters: ReportMemory['filters'] = {};
  for (const k of ['branchId', 'productId', 'customerId'] as const) if (typeof f[k] === 'string' && UUID.test(f[k] as string)) filters[k] = f[k] as string;
  return { report: rep.id, params, filters };
}
export const memoryOf = (plan: ReportPlan, filters: ReportMemory['filters']): ReportMemory | null =>
  plan.state === 'MATCHED' && plan.report ? { report: plan.report, params: { ...plan.params }, filters: { ...filters } } : null;

const FOLLOW_UP_MARKERS = /^(and|also|what about|how about|now|then|same|aur|phir|ani)\b/i;
export interface ReportFollowUp {
  plan: ReportPlan;
  /** true when the question was read as a change to the previous report. */
  followUp: boolean;
}
/**
 * A question that names its own report is a new question. One that does not (only a period, a grouping, a top-N or a name) changes the previous plan: what it names replaces, the rest is kept.
 * Without a previous plan, or when nothing recognisable is named, the ordinary planner answers (which asks or says what it can do).
 */
export function planWithMemory(question: string, today: string, prev: ReportMemory | null): ReportFollowUp {
  const own = planReport(question, today);
  if (own.state !== 'UNSUPPORTED' || prev === null) return { plan: own, followUp: false };
  if (own.message?.startsWith('Reports only read data')) return { plan: own, followUp: false };
  const rep = REPORTS.find((r) => r.id === prev.report);
  if (!rep) return { plan: own, followUp: false };
  // read the new question as if it had named the old report, to reuse the one place that understands periods, groupings and top-N
  const synthetic = planReport(`${rep.words[0]} ${question}`, today);
  if (synthetic.state !== 'MATCHED') return { plan: own, followUp: false };
  const period: Period | null = rep.takesPeriod ? parsePeriod(question.toLowerCase(), today) : null;
  const groupNamed = synthetic.understood.some((u) => u.startsWith('Grouped by:') && !u.endsWith('(default)'));
  const topNamed = /(?:top|best|first|sabse zyada)\s+\d{1,3}/i.test(question);
  const names = extractNames(question);
  const markers = FOLLOW_UP_MARKERS.test(question.trim());
  if (!period && !groupNamed && !topNamed && names.length === 0 && !markers) return { plan: own, followUp: false };
  if (!period && !groupNamed && !topNamed && names.length === 0)
    return {
      plan: {
        ...own,
        state: 'NEEDS_CLARIFICATION',
        message: 'I could not tell what to change in the last report. Name a period, a grouping, a top number or a branch.',
      },
      followUp: false,
    };
  const params: Record<string, string> = { ...prev.params };
  if (period) {
    params.from = period.from;
    params.to = period.to;
  }
  if (groupNamed && synthetic.params.groupBy) params.groupBy = synthetic.params.groupBy;
  if (topNamed && synthetic.params.limit) params.limit = synthetic.params.limit;
  const understood = [`Report: ${rep.label} (as in your last question)`];
  if (params.from && params.to) understood.push(`Period: ${period ? period.label + ' ' : ''}(${params.from} to ${params.to})`);
  if (params.groupBy) understood.push(`Grouped by: ${params.groupBy}`);
  if (params.limit) understood.push(`Top ${params.limit}`);
  const qs = new URLSearchParams(params).toString();
  return {
    followUp: true,
    plan: {
      state: 'MATCHED',
      report: rep.id,
      label: rep.label,
      path: qs ? `${rep.path}?${qs}` : rep.path,
      permission: rep.permission,
      params,
      period: params.from && params.to ? { from: params.from, to: params.to, label: period?.label ?? 'as before' } : null,
      understood,
      message: null,
      options: [],
    },
  };
}

// ---- saved filter sets ----------------------------------------------------------------------------------------------------------------------------------------
export const MAX_FILTER_SETS = 20;
export interface ReportFilterSet {
  report: string;
  groupBy?: string;
  limit?: number;
  /** Either the last N days (relative, so a saved "last 30 days" keeps meaning that) or fixed dates. */
  period?: { lastDays: number } | { from: string; to: string };
  branchId?: string;
  productId?: string;
  customerId?: string;
}
/** Validates a filter set a person wants to save. Only ids and structure are kept: no question text and no names. */
export function readFilterSet(v: unknown): ReportFilterSet | string {
  if (typeof v !== 'object' || v === null) return 'filters: required';
  const o = v as Record<string, unknown>;
  const rep = REPORTS.find((r) => r.id === o.report);
  if (!rep) return 'filters.report: not a known report';
  const out: ReportFilterSet = { report: rep.id };
  if (o.groupBy !== undefined) {
    if (typeof o.groupBy !== 'string' || !rep.groups.includes(o.groupBy)) return `filters.groupBy: one of ${rep.groups.join(', ') || '(none for this report)'}`;
    out.groupBy = o.groupBy;
  }
  if (o.limit !== undefined) {
    if (typeof o.limit !== 'number' || !Number.isInteger(o.limit) || o.limit < 1 || o.limit > 200) return 'filters.limit: a whole number from 1 to 200';
    out.limit = o.limit;
  }
  if (o.period !== undefined) {
    const p = o.period as Record<string, unknown>;
    if (typeof p?.lastDays === 'number' && Number.isInteger(p.lastDays) && p.lastDays >= 1 && p.lastDays <= 730) out.period = { lastDays: p.lastDays };
    else if (typeof p?.from === 'string' && typeof p?.to === 'string' && ISO.test(p.from) && ISO.test(p.to) && p.from <= p.to)
      out.period = { from: p.from, to: p.to };
    else return 'filters.period: {lastDays} or {from,to}';
  }
  for (const [k, kind] of [
    ['branchId', 'branch'],
    ['productId', 'product'],
    ['customerId', 'customer'],
  ] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'string' || !UUID.test(o[k] as string)) return `filters.${k}: an id`;
    if (!(rep.filters ?? []).includes(kind)) return `filters.${k}: the ${rep.label} report has no ${kind} filter`;
    out[k] = o[k] as string;
  }
  return out;
}
/** The dates of a saved filter set on `today`. */
export function periodOf(f: ReportFilterSet, today: string): { from: string; to: string } | null {
  if (!f.period) return null;
  if ('lastDays' in f.period) {
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - (f.period.lastDays - 1) * 86_400_000).toISOString().slice(0, 10);
    return { from, to: today };
  }
  return f.period;
}

/** The plan a saved filter set stands for, on `today` (a missing period is the month so far, said in the plan like the planner does). */
export function planFromFilterSet(f: ReportFilterSet, today: string): ReportPlan | null {
  const rep = REPORTS.find((r) => r.id === f.report);
  if (!rep) return null;
  const params: Record<string, string> = {};
  const understood = [`Report: ${rep.label} (saved filter set)`];
  let period: Period | null = null;
  if (rep.takesPeriod) {
    const p = periodOf(f, today) ?? { from: `${today.slice(0, 7)}-01`, to: today };
    params.from = p.from;
    params.to = p.to;
    period = { from: p.from, to: p.to, label: f.period ? 'saved period' : 'this month so far (no period was saved)' };
    understood.push(`Period: ${period.label} (${p.from} to ${p.to})`);
  }
  const groupBy = f.groupBy ?? rep.defaultGroup;
  if (groupBy && rep.groups.includes(groupBy)) {
    params.groupBy = groupBy;
    understood.push(`Grouped by: ${groupBy}`);
  }
  if (f.limit) {
    params.limit = String(f.limit);
    understood.push(`Top ${f.limit}`);
  }
  const qs = new URLSearchParams(params).toString();
  return {
    state: 'MATCHED',
    report: rep.id,
    label: rep.label,
    path: qs ? `${rep.path}?${qs}` : rep.path,
    permission: rep.permission,
    params,
    period,
    understood,
    message: null,
    options: [],
  };
}
/** A saved filter set from what a report run remembered (its memory), with a period stored as "last N days" when it ends today. */
export function filterSetFromMemory(m: ReportMemory, today: string): ReportFilterSet {
  const out: ReportFilterSet = { report: m.report };
  if (m.params.groupBy) out.groupBy = m.params.groupBy;
  if (m.params.limit) out.limit = Number(m.params.limit);
  if (m.params.from && m.params.to) {
    out.period =
      m.params.to === today
        ? { lastDays: Math.round((Date.parse(`${m.params.to}T00:00:00Z`) - Date.parse(`${m.params.from}T00:00:00Z`)) / 86_400_000) + 1 }
        : { from: m.params.from, to: m.params.to };
  }
  if (m.filters.branchId) out.branchId = m.filters.branchId;
  if (m.filters.productId) out.productId = m.filters.productId;
  if (m.filters.customerId) out.customerId = m.filters.customerId;
  return out;
}
