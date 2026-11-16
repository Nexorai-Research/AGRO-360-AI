import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const mod = (await import('../../apps/web/src/assistant-briefing.js')) as {
  BRIEFING_PATHS: { key: string; path: string; permission: string }[];
  briefingPaths: (today: string) => { key: string; path: string; permission: string }[];
  buildBriefing: (r: Record<string, unknown>, o?: Record<string, unknown>) => { text: string; spoken: string; rows: string[][]; missing: string[] };
  groupIndian: (n: number) => string;
};
// @ts-expect-error plain browser module without types
const nlu = (await import('../../apps/web/src/assistant-nlu.js')) as { parseCommand: (t: string) => { intent: string } };
const { BRIEFING_PATHS, briefingPaths, buildBriefing, groupIndian } = mod;
const today = '2026-11-16';

// Shapes copied from the real code: GET /context/ai (toAiView over dashboardElement / salesElement), GET /alerts (listAlerts), GET /ai/digest (Digest).
const prov = (over: Record<string, unknown> = {}) => ({
  sourceModule: 'M13',
  sourceRef: 'reporting.ownerDashboard',
  sourceAsOf: '2026-11-16T08:00:00.000Z',
  processedAt: '2026-11-16T08:00:01.000Z',
  projectionVersion: 1,
  mode: 'LIVE',
  projectedAt: null,
  lagSeconds: null,
  pendingEvents: null,
  ...over,
});
const tile = (id: string, value: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  label: id,
  period: { from: today, to: today },
  asOf: '2026-11-16T08:00:00.000Z',
  link: '/api/v1/reports/x',
  state: value === null ? 'INSUFFICIENT_DATA' : 'OK',
  value,
  hint: null,
  unit: 'money',
  previous: null,
  changePct: null,
  ...extra,
});
const dashFact = (
  over: Record<string, unknown> = {},
  tiles = [
    tile('net_sales', '1234567.00', { changePct: '12.5' }),
    tile('bills', '48', { unit: 'count' }),
    tile('receivables_overdue', '85000.00'),
    tile('cash_position', '250000.00'),
  ],
) => ({
  kind: 'business.dashboard',
  valueKind: 'DERIVED',
  freshness: 'NEAR_REAL_TIME',
  provenance: prov(),
  data: { period: 'today', from: today, to: today, asOf: '2026-11-16T08:00:00.000Z', tiles, trend: [], topProducts: [] },
  ...over,
});
const ctx = (facts: unknown[], withheld: unknown[] = []) => ({
  asOf: '2026-11-16T08:00:01.000Z',
  scope: {},
  completeness: {},
  view: { tier: 'T0', facts, claims: [], withheld, limits: { maxRecordsPerKind: 25 } },
});
const alerts = { total: 3, items: [{ type: 'LOW_STOCK' }, { type: 'LOW_STOCK' }, { type: 'NEAR_EXPIRY' }] };
const digest = {
  date: today,
  counts: { HIGH: 1, MEDIUM: 2, LOW: 0 },
  total: 3,
  summary: '1 urgent, 2 to watch, 0 for information.',
  items: [{ severity: 'HIGH', title: 'Urea 45kg runs out in 3 days' }],
  notScanned: [],
  snoozed: 0,
};

test('paths are real read-only gets with permissions, at most four', () => {
  assert.ok(BRIEFING_PATHS.length <= 4);
  for (const p of BRIEFING_PATHS) assert.ok(p.path.startsWith('/') && p.permission && p.key);
  assert.deepEqual(
    BRIEFING_PATHS.map((p) => [p.key, p.permission]),
    [
      ['context', 'reports.sales'],
      ['alerts', 'inventory.view'],
      ['digest', 'ai.assistant.use'],
    ],
  );
  assert.equal(briefingPaths(today)[0]!.path, `/context/ai?from=${today}&to=${today}`);
  assert.equal(briefingPaths('nonsense')[0]!.path, '/context/ai');
});

test('Indian grouping and rupee sign in text, rupees in speech', () => {
  assert.equal(groupIndian(1234567), '12,34,567');
  assert.equal(groupIndian(999), '999');
  assert.equal(groupIndian(100000), '1,00,000');
  const b = buildBriefing({ context: ctx([dashFact()]), alerts, digest }, { today, hour: 8, name: 'Ravi Patil' });
  assert.match(b.text, /₹12,34,567/);
  assert.match(b.text, /48 bills/);
  assert.match(b.text, /Good morning Ravi/);
  assert.match(b.spoken, /12,34,567 rupees/);
  assert.doesNotMatch(b.spoken, /₹/);
  assert.match(b.text, /up 12.5 percent/);
  assert.deepEqual(b.rows[0], ['Sales', '₹12,34,567']);
  assert.match(b.text, /3 open stock alerts \(2 low stock, 1 near expiry\)/);
  assert.match(b.text, /3 exceptions to look at, 1 urgent: Urea 45kg runs out in 3 days/);
  assert.deepEqual(b.missing, []);
  assert.ok(b.spoken.split(/(?<=\.)\s/).length <= 4);
});

test('a denied part is said in words, listed as missing and never shown as zero', () => {
  const c = ctx([dashFact({}, [tile('net_sales', '5000.00'), tile('bills', '4', { unit: 'count' })])], []);
  const b = buildBriefing({ context: c, alerts: { error: { status: 403 } }, digest }, { today });
  assert.ok(b.missing.includes('alerts'));
  assert.ok(b.missing.includes('dues') && b.missing.includes('cash')); // tiles the role may not see are left out by the API
  assert.match(b.text, /I could not read overdue dues, cash, stock alerts: your role does not allow it/);
  assert.ok(!b.rows.some(([l]) => /alert/i.test(l!)));
  assert.match(b.spoken, /your role does not allow it/);
});

test('context withheld by the API (DENIED) and a failed call', () => {
  const withheld = [
    { kind: 'business.dashboard', reason: 'the user may not see it' },
    { kind: 'sales.performance', reason: 'the user may not see it' },
  ];
  const b = buildBriefing({ context: ctx([], withheld), alerts, digest: { error: { status: 500 } } }, { today });
  assert.deepEqual(b.missing.slice(0, 4).sort(), ['cash', 'dues', 'exceptions', 'sales']);
  assert.match(b.text, /could not read sales/);
  assert.match(b.text, /the exception scan: the source did not answer/);
  assert.doesNotMatch(b.text, /₹0/);
  const whole = buildBriefing({ context: { error: { status: 403 } } }, { today });
  assert.ok(whole.missing.includes('sales'));
});

test('stale data is said with its age', () => {
  const stale = dashFact({
    freshness: 'STALE',
    provenance: prov({ mode: 'PROJECTION', projectedAt: '2026-11-16T06:00:00.000Z', lagSeconds: 7200 }),
  });
  const b = buildBriefing({ context: ctx([stale]), alerts, digest }, { today });
  assert.match(b.text, /figures are 2 hours old/i);
  assert.match(b.spoken, /2 hours old/i);
  const noAge = buildBriefing({ context: ctx([dashFact({ freshness: 'STALE' })]) }, { today });
  assert.match(noAge.text, /may be out of date/);
});

test('sales falls back to the sales.performance totals; no activity is not hidden', () => {
  const perf = {
    kind: 'sales.performance',
    valueKind: 'DERIVED',
    freshness: 'NEAR_REAL_TIME',
    provenance: prov(),
    data: { from: today, to: today, rows: [], totals: { netSales: '0.00', bills: 0 }, previous: { netSales: '100.00', changePct: null } },
  };
  const b = buildBriefing({ context: ctx([perf]) }, { today });
  assert.match(b.text, /no sales recorded today/);
  const perf2 = { ...perf, data: { ...perf.data, totals: { netSales: '2500.00', bills: 3 } } };
  assert.match(buildBriefing({ context: ctx([perf2]) }, { today }).text, /₹2,500 from 3 bills/);
});

test('a different range is named, an empty digest and no alerts are reported', () => {
  const f = dashFact();
  (f.data as { from: string }).from = '2026-11-01';
  const b = buildBriefing(
    {
      context: ctx([f]),
      alerts: { total: 0, items: [] },
      digest: { ...digest, total: 0, counts: { HIGH: 0, MEDIUM: 0, LOW: 0 }, items: [], notScanned: ['sales (needs reports.sales)'] },
    },
    { today },
  );
  assert.match(b.text, /for 2026-11-01 to 2026-11-16/);
  assert.match(b.text, /No open stock alerts/);
  assert.match(b.text, /No exceptions in the daily scan/);
  assert.ok(b.missing.includes('sales (needs reports.sales)'));
  assert.match(b.text, /1 check in the scan did not run/);
});

test('empty, unknown and hostile shapes never throw', () => {
  for (const r of [
    undefined,
    null,
    {},
    [],
    'x',
    5,
    { context: 5, alerts: [], digest: 'x' },
    { context: { view: {} }, alerts: {}, digest: {} },
    { context: { view: { facts: [null, 1, {}] } } },
  ]) {
    const b = buildBriefing(r as never, undefined);
    assert.equal(typeof b.text, 'string');
    assert.equal(typeof b.spoken, 'string');
    assert.ok(Array.isArray(b.rows) && Array.isArray(b.missing));
  }
  const b = buildBriefing({}, { today, lang: 'xx' as never, hour: 99 });
  assert.match(b.text, /could not read/);
  assert.doesNotMatch(b.text, /NaN|undefined|null/);
});

test('Hindi, Marathi and Japanese speech', () => {
  const r = { context: ctx([dashFact()]), alerts, digest };
  const hi = buildBriefing(r, { today, lang: 'hi', hour: 7 });
  assert.match(hi.spoken, /सुप्रभात/);
  assert.match(hi.spoken, /12,34,567 रुपये/);
  assert.match(hi.text, /₹12,34,567/);
  const mr = buildBriefing({ context: ctx([dashFact()]), alerts: { error: { status: 403 } } }, { today, lang: 'mr' });
  assert.match(mr.spoken, /परवानगी नाही/);
  const ja = buildBriefing(r, { today, lang: 'ja', hour: 8 });
  assert.match(ja.spoken, /おはようございます/);
  assert.match(ja.spoken, /ルピー/);
});

test('spoken stays within four sentences even when many parts fail', () => {
  const b = buildBriefing(
    { context: ctx([dashFact({ freshness: 'STALE' })]), alerts: { error: { status: 403 } }, digest: { error: { status: 500 } } },
    { today },
  );
  assert.ok(b.spoken.split(/(?<=\.)\s/).length <= 4);
  assert.match(b.spoken, /could not read/);
});

test('NLU: briefing phrases in five languages, hello stays a greeting', () => {
  const i = (s: string) => nlu.parseCommand(s).intent;
  for (const s of [
    'good morning',
    'Good morning!',
    'daily briefing',
    'morning briefing',
    'brief me',
    'what happened today',
    'summary of today',
    'aaj ka summary',
    'subah ki jaankari',
    'आज का सारांश',
    'सुप्रभात',
    'आजचा सारांश',
    '今日のまとめ',
    'おはよう',
  ])
    assert.equal(i(s), 'briefing', s);
  assert.equal(i('hello'), 'greet');
  assert.equal(i('hi'), 'greet');
  assert.equal(i('namaste'), 'greet');
  assert.notEqual(i("today's sales"), 'briefing');
  assert.notEqual(i('open sales'), 'briefing');
});
