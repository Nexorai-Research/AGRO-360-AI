// Natural-language report planner (UC-250, UC-380; D02 F08). A question is turned into a PLAN: one of the governed M13 reports plus its parameters. The planner never produces SQL and
// never runs anything: the API layer shows the plan, checks the asker's permission for that report and (if asked) runs the existing M13 report under the asker's own access.
// Rules only (English, Hindi, Hinglish, Marathi keywords); a question it cannot map is UNSUPPORTED with the list of what it can do, never a guess (D07, D13).
export interface ReportDef {
  id: string;
  label: string;
  path: string;
  permission: string;
  /** group-by values the report accepts; empty = the report has none. */
  groups: readonly string[];
  defaultGroup?: string;
  /** Words that point to this report (lower case). */
  words: readonly string[];
  takesPeriod: boolean;
  /** Name filters the report can honour: a branch (all reports but the branch comparison), a product or customer (by keeping the row of that id in a report grouped by it). */
  filters?: readonly ('branch' | 'product' | 'customer')[];
}
export const REPORTS: readonly ReportDef[] = [
  {
    id: 'sales',
    label: 'Sales analysis',
    path: '/reports/sales/analysis',
    permission: 'reports.sales',
    groups: ['product', 'brand', 'category', 'village', 'cashier', 'branch', 'customer', 'crop', 'day', 'month'],
    defaultGroup: 'product',
    words: ['sale', 'sales', 'sold', 'selling', 'revenue', 'turnover', 'bikri', 'vikri', 'bika', 'becha', 'विक्री', 'बिक्री', 'विक', 'बिका'],
    takesPeriod: true,
    filters: ['branch', 'product', 'customer'],
  },
  {
    id: 'purchases',
    label: 'Purchase analysis',
    path: '/reports/purchases/analysis',
    permission: 'reports.purchase',
    groups: ['supplier', 'brand', 'product', 'category', 'branch', 'month', 'day'],
    defaultGroup: 'supplier',
    words: ['purchase', 'purchases', 'bought', 'buying', 'procurement', 'kharedi', 'kharidi', 'खरीदी', 'खरीद'],
    takesPeriod: true,
    filters: ['branch', 'product'],
  },
  {
    id: 'expiry',
    label: 'Stock close to expiry',
    path: '/reports/inventory/expiry',
    permission: 'inventory.view',
    groups: [],
    words: ['expiry', 'expiring', 'expire', 'expired', 'expiries', 'एक्सपायरी', 'मुदत'],
    takesPeriod: false,
    filters: ['branch', 'product'],
  },
  {
    id: 'lowstock',
    label: 'Products below reorder level',
    path: '/reports/inventory/lowstock',
    permission: 'inventory.view',
    groups: [],
    words: ['lowstock', 'low stock', 'reorder', 'running out', 'shortage', 'kam stock', 'stock kam', 'कम स्टॉक'],
    takesPeriod: false,
    filters: ['branch', 'product'],
  },
  {
    id: 'slow',
    label: 'Slow-moving stock',
    path: '/reports/inventory/slow',
    permission: 'inventory.view',
    groups: [],
    words: ['slow', 'slow-moving', 'dead stock', 'not selling', 'non-moving'],
    takesPeriod: false,
    filters: ['branch', 'product'],
  },
  {
    id: 'stock',
    label: 'Stock on hand',
    path: '/reports/inventory/stock',
    permission: 'inventory.view',
    groups: [],
    words: ['stock', 'inventory', 'on hand', 'maal', 'स्टॉक'],
    takesPeriod: false,
    filters: ['branch', 'product'],
  },
  {
    id: 'collections',
    label: 'Collection efficiency',
    path: '/reports/collections/efficiency',
    permission: 'reports.receivables',
    groups: ['branch', 'village', 'customer'],
    defaultGroup: 'branch',
    words: ['collection', 'collections', 'collected', 'recovery', 'udhari', 'udhar', 'outstanding', 'receivable', 'receivables', 'वसूली', 'उधारी'],
    takesPeriod: true,
    filters: ['branch', 'customer'],
  },
  {
    id: 'profit',
    label: 'Product profitability',
    path: '/reports/profitability',
    permission: 'reports.financial',
    groups: ['product', 'brand', 'category', 'batch'],
    defaultGroup: 'product',
    words: ['profit', 'profitability', 'margin', 'margins', 'munafa', 'नफा', 'मुनाफा'],
    takesPeriod: true,
    filters: ['branch', 'product'],
  },
  {
    id: 'dashboard',
    label: 'Business dashboard',
    path: '/reports/dashboard/owner',
    permission: 'reports.sales',
    groups: [],
    words: ['dashboard', 'kpi', 'kpis', 'scorecard', 'business summary', 'business overview', 'how is business', 'how is the business'],
    takesPeriod: true,
    filters: ['branch'],
  },
  {
    id: 'tax',
    label: 'Tax summary (GST)',
    path: '/reports/tax/summary',
    permission: 'reports.financial',
    groups: [],
    words: ['tax', 'taxes', 'gst', 'tax summary', 'gst summary'],
    takesPeriod: true,
    filters: ['branch'],
  },
  {
    id: 'branches',
    label: 'Branch comparison',
    path: '/reports/branches/comparison',
    permission: 'reports.financial',
    groups: [],
    words: ['branch comparison', 'compare branches', 'branches compared', 'branch ranking', 'best branch', 'branch performance'],
    takesPeriod: true,
    filters: [],
  },
];

export interface Period {
  from: string;
  to: string;
  label: string;
}
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const day = (s: string): Date => new Date(`${s}T00:00:00Z`);
const add = (s: string, n: number): string => iso(new Date(day(s).getTime() + n * 86_400_000));
const monthStart = (s: string): string => `${s.slice(0, 7)}-01`;
const monthEnd = (s: string): string => iso(new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)), 0)));

/** A period named in the question, resolved against `today`; null when none is named. */
export function parsePeriod(q: string, today: string): Period | null {
  const t = q.toLowerCase();
  const has = (...w: string[]): boolean => w.some((x) => t.includes(x));
  const n = t.match(/(?:last|past|pichle|pichhle|agle|गेल्या|पिछले)\s+(\d{1,3})\s*(day|days|din|दिन|week|weeks|hafte|month|months|mahine|महीने)/);
  if (n) {
    const k = Number(n[1]);
    const unit = n[2] as string;
    const days = /week|hafte/.test(unit) ? k * 7 : /month|mahine|महीने/.test(unit) ? k * 30 : k;
    if (days >= 1 && days <= 730) return { from: add(today, -(days - 1)), to: today, label: `last ${days} days` };
  }
  if (has('yesterday', 'kal ', 'काल', 'कल ')) return { from: add(today, -1), to: add(today, -1), label: 'yesterday' };
  if (has('today', 'aaj', 'आज')) return { from: today, to: today, label: 'today' };
  if (has('last week', 'pichle hafte', 'पिछले हफ्ते', 'गेल्या आठवड्यात'))
    return { from: add(today, -13), to: add(today, -7), label: 'last week (7 days before the last 7)' };
  if (has('this week', 'is hafte', 'इस हफ्ते', 'या आठवड्यात')) return { from: add(today, -6), to: today, label: 'last 7 days' };
  if (has('last month', 'previous month', 'pichle mahine', 'pichhle mahine', 'पिछले महीने', 'गेल्या महिन्यात')) {
    const prev = add(monthStart(today), -1);
    return { from: monthStart(prev), to: monthEnd(prev), label: 'last month' };
  }
  if (has('this month', 'is mahine', 'इस महीने', 'या महिन्यात')) return { from: monthStart(today), to: today, label: 'this month so far' };
  if (has('this year', 'is saal', 'इस साल', 'या वर्षी')) return { from: `${today.slice(0, 4)}-01-01`, to: today, label: 'this calendar year so far' };
  if (has('this quarter')) {
    const m = Number(today.slice(5, 7));
    const qs = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: `${today.slice(0, 4)}-${String(qs).padStart(2, '0')}-01`, to: today, label: 'this quarter so far' };
  }
  return null;
}

export type PlanState = 'MATCHED' | 'NEEDS_CLARIFICATION' | 'UNSUPPORTED';
export interface ReportPlan {
  state: PlanState;
  report: string | null;
  label: string | null;
  /** Route to call, with the query string. Never SQL. */
  path: string | null;
  permission: string | null;
  params: Record<string, string>;
  period: Period | null;
  /** What the planner understood, in plain words, so the asker can see it before trusting the numbers. */
  understood: string[];
  /** For NEEDS_CLARIFICATION and UNSUPPORTED: what to ask or what is available. */
  message: string | null;
  options: { id: string; label: string }[];
}
const WRITE_WORDS = /\b(delete|remove|cancel|update|change|set|create|add|approve|pay|send|edit|reverse|write off)\b|हटा|मिटा|डिलीट/;

/**
 * Reports whose words appear in the question. A report is dropped when everything it matched is part of a longer phrase another report matched ("stock" inside "low stock"),
 * so only genuinely different topics ("sales and purchases") are left to be asked about.
 */
function pickReport(t: string): ReportDef[] {
  const inText = (w: string): boolean => {
    // whole-word match by hand (letters of any script count as word characters), so a word is never found inside a longer one
    for (let at = t.indexOf(w); at >= 0; at = t.indexOf(w, at + 1)) {
      const before = at === 0 ? '' : (t[at - 1] as string);
      const after = t[at + w.length] ?? '';
      if (!/\p{L}/u.test(before) && !/\p{L}/u.test(after)) return true;
    }
    return false;
  };
  const matched = REPORTS.map((r) => ({ r, words: r.words.filter(inText) })).filter((x) => x.words.length > 0);
  return matched
    .filter((x) => !matched.some((y) => y !== x && x.words.every((w) => y.words.some((v) => v.length > w.length && v.includes(w)))))
    .map((x) => x.r);
}

export function planReport(question: string, today: string): ReportPlan {
  const t = ` ${question.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const blank = (state: PlanState, message: string, options: ReportPlan['options'] = []): ReportPlan => ({
    state,
    report: null,
    label: null,
    path: null,
    permission: null,
    params: {},
    period: null,
    understood: [],
    message,
    options,
  });
  const menu = REPORTS.map((r) => ({ id: r.id, label: r.label }));
  if (question.trim().length < 3 || question.length > 500)
    return blank('UNSUPPORTED', 'Ask a question about sales, purchases, stock, expiry, collections or profit.', menu);
  if (WRITE_WORDS.test(t)) return blank('UNSUPPORTED', 'Reports only read data. To change something, use the screen for it; nothing was done.', menu);
  const hits = pickReport(t);
  if (hits.length === 0) return blank('UNSUPPORTED', 'I can only answer from these governed reports. Try asking about one of them.', menu);
  if (hits.length > 1)
    return blank(
      'NEEDS_CLARIFICATION',
      'That could be more than one report. Which do you mean?',
      hits.map((r) => ({ id: r.id, label: r.label })),
    );
  const rep = hits[0] as ReportDef;
  const understood = [`Report: ${rep.label}`];
  const params: Record<string, string> = {};
  const period = rep.takesPeriod ? parsePeriod(t, today) : null;
  if (rep.takesPeriod) {
    const p = period ?? { from: monthStart(today), to: today, label: 'this month so far (no period was named)' };
    params.from = p.from;
    params.to = p.to;
    understood.push(`Period: ${p.label} (${p.from} to ${p.to})`);
  }
  if (rep.groups.length) {
    const wise = t.match(/(?:by|per|wise|-wise|ke hisab se|nusar)\s*([\p{L}]+)|([\p{L}]+)\s*-?\s*wise/u);
    const asked = (wise?.[1] ?? wise?.[2] ?? '').toLowerCase();
    const found =
      rep.groups.find((g) => asked === g || asked === `${g}s`) ??
      rep.groups.find((g) => new RegExp(`(^|[^\\p{L}])${g}(s|wise)?([^\\p{L}]|$)`, 'u').test(t) && g !== 'day' && g !== 'month');
    const dayMonth = /per day|daily|day.?wise|roz/.test(t) ? 'day' : /per month|monthly|month.?wise/.test(t) ? 'month' : null;
    const pick = dayMonth && rep.groups.includes(dayMonth) ? dayMonth : (found ?? rep.defaultGroup);
    if (pick) {
      params.groupBy = pick;
      understood.push(`Grouped by: ${pick}${found || dayMonth ? '' : ' (default)'}`);
    }
  }
  const top = t.match(/(?:top|best|first|sabse zyada)\s+(\d{1,3})/);
  if (top) {
    params.limit = String(Math.min(200, Math.max(1, Number(top[1]))));
    understood.push(`Top ${params.limit}`);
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
