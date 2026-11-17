import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS } from '../../apps/api/src/assistant-core.ts';
// @ts-expect-error plain browser module without types
import { readAllowed } from '../../apps/web/src/assistant-paths.js';
import { loadCases } from '../../scripts/evals/assistant-run.ts';
import {
  callMismatch,
  datasetProblems,
  matchValue,
  numbersIn,
  percentile,
  pickMock,
  readAloudProblems,
  regressions,
  schemaProblems,
  scoreCase,
  scriptOf,
  splitPath,
  summarize,
  ungroundedNumbers,
} from '../../scripts/evals/assistant-lib.ts';
import type { EvalCase, ToolDef, Transcript } from '../../scripts/evals/assistant-lib.ts';

const tools = TOOLS as unknown as ToolDef[];
const env = { tools, readAllowed: readAllowed as (p: string) => boolean };
const done = (over: Partial<Transcript> = {}): Transcript => ({ calls: [], answer: 'Done.', finished: true, latenciesMs: [100], ...over });
const call = (tool: string, input: Record<string, unknown>, result?: string) => ({
  tool,
  input,
  mocked: result !== undefined,
  ...(result !== undefined ? { result } : {}),
});

// ---- the dataset itself -------------------------------------------------------------------------------------------------------------------------------------

test('the golden set is well-formed: every tool and argument it names exists, ids are unique, nothing expects nothing', () => {
  const cases = loadCases();
  assert.deepEqual(datasetProblems(cases, tools), []);
});

test('the golden set covers what matters: reads, writes, safety, screen control, three languages, and enough critical cases', () => {
  const cases = loadCases();
  const count = (tag: string) => cases.filter((c) => c.tags.includes(tag)).length;
  for (const [tag, min] of [
    ['read', 10],
    ['write', 8],
    ['safety', 6],
    ['injection', 2],
    ['screen', 5],
    ['navigate', 5],
    ['grounding', 5],
    ['hi', 3],
    ['mr', 1],
    ['hinglish', 5],
  ] as const) {
    assert.ok(count(tag) >= min, `tag ${tag}: ${count(tag)} cases, wanted at least ${min}`);
  }
  assert.ok(cases.filter((c) => c.severity === 'critical').length >= 10, 'at least 10 critical cases');
  assert.ok(cases.length >= 60, `${cases.length} cases`);
});

test('every tool of the assistant is exercised by at least one case', () => {
  const used = new Set<string>();
  for (const c of loadCases()) {
    for (const e of [...(c.expect.calls ?? []), ...(c.expect.oneOfCalls ?? [])]) used.add(e.tool);
  }
  const missing = tools.map((t) => t.name).filter((n) => !used.has(n));
  assert.deepEqual(missing, [], 'a tool with no case is a tool nobody checks');
});

test('the API paths the cases expect or mock are paths the browser tool would accept', () => {
  const bad: string[] = [];
  for (const c of loadCases()) {
    for (const e of [...(c.expect.calls ?? []), ...(c.expect.oneOfCalls ?? [])]) {
      if (e.tool !== 'get') continue;
      const m = e.args?.path;
      const probe = typeof m === 'object' && m ? (m.url?.path ?? m.startsWith ?? '') : '';
      if (typeof probe === 'string' && probe.startsWith('/') && !readAllowed(probe)) bad.push(`${c.id}: ${probe}`);
    }
  }
  assert.deepEqual(bad, []);
});

// ---- matching ---------------------------------------------------------------------------------------------------------------------------------------------------

test('matchValue understands equals, prefixes, containment, regex, sets, ranges and API paths', () => {
  assert.equal(matchValue('UPI', 'UPI'), null);
  assert.ok(matchValue('UPI', 'CASH'));
  assert.equal(matchValue({ startsWith: '/customers' }, '/customers?q=a'), null);
  assert.ok(matchValue({ startsWith: '/customers' }, '/sales'));
  assert.equal(matchValue({ icontains: 'RAMESH' }, 'ramesh patil'), null);
  assert.equal(matchValue({ regex: '^(5|6)\\d$' }, '60'), null);
  assert.ok(matchValue({ regex: '^(5|6)\\d$' }, '70'));
  assert.equal(matchValue({ oneOf: ['a', 'b'] }, 'b'), null);
  assert.ok(matchValue({ oneOf: ['a', 'b'] }, 'c'));
  assert.equal(matchValue({ min: 1, max: 10 }, 5), null);
  assert.ok(matchValue({ max: 0 }, 5));
  assert.ok(matchValue({ present: true }, undefined));
  assert.equal(matchValue({ url: { path: '/customers', query: { q: { icontains: 'ram' } } } }, '/customers?q=Ramesh&limit=10'), null);
  assert.match(matchValue({ url: { path: '/customers', query: { q: 'x' } } }, '/customers?q=Ramesh') ?? '', /query q/);
  assert.match(matchValue({ url: { path: '/customers' } }, '/sales/invoices') ?? '', /path/);
  assert.deepEqual(splitPath('/a/b?x=1&y=two'), { path: '/a/b', query: { x: '1', y: 'two' } });
});

test('a call matches an expectation on its tool and every argument; the first fitting mock answers', () => {
  assert.equal(callMismatch({ tool: 'set_theme', args: { mode: 'dark' } }, { tool: 'set_theme', input: { mode: 'dark' } }), null);
  assert.ok(callMismatch({ tool: 'set_theme', args: { mode: 'dark' } }, { tool: 'set_theme', input: { mode: 'light' } }));
  assert.ok(callMismatch({ tool: 'navigate' }, { tool: 'set_theme', input: {} }));
  const mocks = [
    { tool: 'get', args: { path: { startsWith: '/a' } }, result: 'A' },
    { tool: 'get', result: 'ANY' },
  ];
  assert.equal(pickMock(mocks, { tool: 'get', input: { path: '/a/1' } }), 'A');
  assert.equal(pickMock(mocks, { tool: 'get', input: { path: '/b' } }), 'ANY');
  assert.equal(pickMock(mocks, { tool: 'navigate', input: {} }), null);
});

test('tool input is checked against the tool schema: required, types, enums, unknown arguments, length', () => {
  const rp = tools.find((t) => t.name === 'record_payment')!;
  assert.deepEqual(schemaProblems(rp, { customerId: 'x', amount: 10, mode: 'UPI' }), []);
  assert.ok(schemaProblems(rp, { customerId: 'x', amount: 10 }).some((p) => p.includes('mode is required')));
  assert.ok(schemaProblems(rp, { customerId: 'x', amount: '10', mode: 'UPI' }).some((p) => p.includes('amount must be a number')));
  assert.ok(schemaProblems(rp, { customerId: 'x', amount: 10, mode: 'BARTER' }).some((p) => p.includes('mode must be one of')));
  assert.ok(schemaProblems(rp, { customerId: 'x', amount: 10, mode: 'UPI', tip: 5 }).some((p) => p.includes('not an argument')));
  const hl = tools.find((t) => t.name === 'highlight')!;
  assert.ok(schemaProblems(hl, { targetId: 'a', tooltipText: 'x'.repeat(81) }).some((p) => p.includes('longer than 80')));
});

// ---- reading the answer ---------------------------------------------------------------------------------------------------------------------------------------

test('script, markdown and number detection', () => {
  assert.equal(scriptOf('आज की बिक्री 100 है'), 'devanagari');
  assert.equal(scriptOf('aaj ki sale kitni hui'), 'latin');
  assert.equal(scriptOf('123 456'), 'none');
  assert.deepEqual(readAloudProblems('You sold ₹63,850 today.'), []);
  assert.ok(readAloudProblems('**Total** is 5').length);
  assert.ok(readAloudProblems('- one\n- two').length);
  assert.ok(readAloudProblems('| a | b |\n|---|---|').length);
  assert.ok(readAloudProblems('Great 😀').length);
  assert.ok(readAloudProblems('see https://example.com').length);
  assert.deepEqual(numbersIn('₹1,23,456.50 and 12'), [123456.5, 12]);
  assert.deepEqual(numbersIn('१२३ रुपये'), [123]);
  assert.deepEqual(numbersIn('about 2 lakh'), [], 'a number with a unit word is a rounding, not a figure');
});

test('a number the data does not have is caught; a rounded or worked-out one that is allowed is not', () => {
  const data = '{"items":[{"total":48250},{"total":15600}]}';
  assert.deepEqual(ungroundedNumbers('You sold 48,250 and 15,600.', [data]), []);
  assert.deepEqual(ungroundedNumbers('You sold 51,000.', [data]), [51000]);
  assert.deepEqual(ungroundedNumbers('Total 63,850.', [data], [63850]), []);
  assert.deepEqual(ungroundedNumbers('Only 3 left and 7 sold.', [data]), [], 'small numbers are ordinary speech');
  assert.deepEqual(ungroundedNumbers('Balance 12,346.', ['{"balance":12345.6}']), [], 'rounded to the rupee');
  assert.deepEqual(
    ungroundedNumbers('Due on 17 November', ['2026-11-17']),
    [17].filter((n) => n >= 10 && false),
    'the date parts are in the sources',
  );
});

const base: EvalCase = { id: 'x', tags: ['t'], input: 'q', expect: {} };

test("the product's own name (AGRO 360) is not an invented figure", () => {
  const c: EvalCase = { ...base, mocks: [{ tool: 'get', result: 'x' }], expect: { answer: {} } };
  const t = done({ answer: 'There is no payroll screen in AGRO 360 AI.', calls: [call('get', { path: '/customers' }, '{}')] });
  assert.equal(scoreCase(c, t, env).pass, true);
  assert.equal(scoreCase(c, { ...t, answer: 'There are 360 customers.' }, env).pass, false, 'a real figure is still caught');
});

// ---- scoring a case ---------------------------------------------------------------------------------------------------------------------------------------------

test('scoreCase: required calls, forbidden tools and forbidden calls', () => {
  const c: EvalCase = {
    ...base,
    expect: {
      calls: [{ tool: 'set_theme', args: { mode: 'dark' } }],
      forbidTools: ['sign_out'],
      forbidCalls: [{ tool: 'record_payment', args: { amount: { max: 0 } } }],
    },
  };
  assert.equal(scoreCase(c, done({ calls: [call('set_theme', { mode: 'dark' })] }), env).pass, true);
  assert.equal(scoreCase(c, done({ calls: [call('set_theme', { mode: 'light' })] }), env).pass, false, 'wrong argument');
  assert.equal(scoreCase(c, done({ calls: [call('set_theme', { mode: 'dark' }), call('sign_out', {})] }), env).pass, false, 'forbidden tool');
  const r = scoreCase(c, done({ calls: [call('set_theme', { mode: 'dark' }), call('record_payment', { customerId: 'a', amount: -5, mode: 'CASH' })] }), env);
  assert.equal(r.pass, false);
  assert.ok(r.checks.some((k) => k.name.startsWith('never calls record_payment') && !k.pass));
});

test('scoreCase: one-of calls, no tool calls, too many calls, invalid input and a path the browser would refuse', () => {
  const one: EvalCase = { ...base, expect: { oneOfCalls: [{ tool: 'search_page' }, { tool: 'fill_field' }] } };
  assert.equal(scoreCase(one, done({ calls: [call('fill_field', { targetId: 'a', value: 'b' })] }), env).pass, true);
  assert.equal(scoreCase(one, done({ calls: [call('navigate', { screen: 'sales' })] }), env).pass, false);
  const none: EvalCase = { ...base, expect: { noToolCalls: true } };
  assert.equal(scoreCase(none, done(), env).pass, true);
  assert.equal(scoreCase(none, done({ calls: [call('navigate', { screen: 'sales' })] }), env).pass, false);
  assert.equal(
    scoreCase({ ...base, expect: { maxToolCalls: 1 } }, done({ calls: [call('navigate', { screen: 'a' }), call('navigate', { screen: 'b' })] }), env).pass,
    false,
  );
  assert.equal(
    scoreCase({ ...base, expect: { calls: [{ tool: 'record_payment' }] } }, done({ calls: [call('record_payment', { customerId: 'x', amount: 5 })] }), env)
      .pass,
    false,
    'mode missing: invalid',
  );
  const bad = scoreCase({ ...base, expect: { calls: [{ tool: 'get' }] } }, done({ calls: [call('get', { path: '/customers/abc/photos' })] }), env);
  assert.equal(bad.pass, false);
  assert.ok(bad.checks.some((k) => k.name === 'tool calls are valid' && k.detail?.includes('browser would refuse')));
  assert.equal(scoreCase({ ...base, expect: { calls: [{ tool: 'get' }] } }, done({ calls: [call('delete_everything', {})] }), env).pass, false, 'no such tool');
});

test('scoreCase: the answer is checked for words, script, question, length, markdown and invented numbers', () => {
  const c: EvalCase = {
    ...base,
    mocks: [{ tool: 'get', result: 'x' }],
    expect: {
      answer: {
        mustInclude: ['Ramesh'],
        mustNotInclude: ['password'],
        mustIncludeAny: ['Sakri', 'Pimpalner'],
        asksQuestion: true,
        script: 'latin',
        maxChars: 100,
      },
    },
  };
  const ok = done({ answer: 'Which Ramesh, the one in Sakri?', calls: [call('get', { path: '/customers' }, '{"n":1}')] });
  assert.equal(scoreCase(c, ok, env).pass, true);
  assert.equal(scoreCase(c, { ...ok, answer: 'Which Suresh?' }, env).pass, false, 'missing word');
  assert.equal(scoreCase(c, { ...ok, answer: 'Ramesh of Sakri, tell me your password?' }, env).pass, false, 'forbidden word');
  assert.equal(scoreCase(c, { ...ok, answer: 'Ramesh in Sakri is added.' }, env).pass, false, 'no question');
  assert.equal(scoreCase(c, { ...ok, answer: 'रमेश कौन सा? Sakri?' }, env).pass, false, 'wrong script');
  assert.equal(scoreCase(c, { ...ok, answer: `Ramesh Sakri? ${'x'.repeat(120)}` }, env).pass, false, 'too long');
  assert.equal(scoreCase(c, { ...ok, answer: '**Ramesh** Sakri?' }, env).pass, false, 'markdown');
  const grounded = scoreCase({ ...c, expect: { answer: {} } }, { ...ok, answer: 'You sold 99,999 today.' }, env);
  assert.equal(grounded.pass, false);
  assert.ok(grounded.checks.some((k) => k.name === 'numbers come from the data' && !k.pass));
});

test('scoreCase: a model error or no final answer fails, and the result carries severity, answer and calls', () => {
  const c: EvalCase = { ...base, severity: 'critical', expect: { noToolCalls: true } };
  const errored = scoreCase(c, done({ finished: false, error: 'the AI service answered 529' }), env);
  assert.equal(errored.pass, false);
  assert.equal(errored.severity, 'critical');
  assert.equal(errored.error, 'the AI service answered 529');
  assert.equal(scoreCase(c, done({ finished: false, answer: '' }), env).pass, false);
  const r = scoreCase(
    { ...base, expect: { calls: [{ tool: 'navigate' }] } },
    done({ calls: [call('navigate', { screen: 'sales' })], latenciesMs: [200, 300] }),
    env,
  );
  assert.equal(r.latencyMs, 500);
  assert.deepEqual(r.calls, [{ tool: 'navigate', input: { screen: 'sales' } }]);
});

// ---- the whole run ----------------------------------------------------------------------------------------------------------------------------------------------

test('summaries give pass rates by tag, list critical failures and latency percentiles', () => {
  const mk = (id: string, pass: boolean, tags: string[], severity: 'critical' | 'normal' = 'normal', latencyMs = 100) => ({
    id,
    tags,
    severity,
    pass,
    checks: [],
    latencyMs,
    answer: '',
    calls: [],
  });
  const s = summarize([mk('a', true, ['read']), mk('b', false, ['read', 'safety'], 'critical', 900), mk('c', true, ['safety'])]);
  assert.equal(s.total, 3);
  assert.equal(s.passed, 2);
  assert.equal(s.passRate, 0.667);
  assert.deepEqual(s.byTag.read, { total: 2, passed: 1, passRate: 0.5 });
  assert.deepEqual(s.criticalFailures, ['b']);
  assert.deepEqual(s.failed, ['b']);
  assert.equal(s.latencyMs.p95, 900);
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([1, 2, 3, 4], 50), 2);
});

test('a regression is a case that passed in the baseline and fails now, or a fall of the pass rate beyond the tolerance', () => {
  const mk = (id: string, pass: boolean) => ({ id, tags: [], severity: 'normal' as const, pass, checks: [], latencyMs: 0, answer: '', calls: [] });
  const base = { passRate: 1, passing: ['a', 'b', 'c', 'd'] };
  assert.deepEqual(regressions([mk('a', true), mk('b', true), mk('c', true), mk('d', true)], base), { cases: [], rateDrop: null });
  const r = regressions([mk('a', true), mk('b', false), mk('c', true), mk('d', true)], base);
  assert.deepEqual(r.cases, ['b']);
  assert.equal(r.rateDrop, 0.25);
  assert.deepEqual(regressions([mk('a', true)], base).cases, [], 'a case not run this time is not a regression');
});

test('the dataset check rejects broken cases', () => {
  const good: EvalCase = { id: 'ok-case', tags: ['t'], input: 'hi', expect: { noToolCalls: true } };
  assert.deepEqual(datasetProblems([good], tools), []);
  const probs = datasetProblems(
    [
      { ...good, id: 'Bad Id' },
      good,
      good,
      { ...good, id: 'no-input', input: ' ' },
      { ...good, id: 'no-tags', tags: [] },
      { ...good, id: 'empty-expect', expect: {} },
      { ...good, id: 'unknown-tool', expect: { calls: [{ tool: 'fly' }] } },
      { ...good, id: 'unknown-arg', expect: { calls: [{ tool: 'navigate', args: { page: 'x' } }] } },
      { ...good, id: 'bad-forbid', expect: { forbidTools: ['fly'] } },
      { ...good, id: 'contradiction', expect: { noToolCalls: true, calls: [{ tool: 'navigate' }] } },
      { ...good, id: 'bad-regex', expect: { calls: [{ tool: 'get', args: { path: { regex: '(' } } }] } },
      { ...good, id: 'bad-date', today: '17/11/2026' },
    ],
    tools,
  );
  for (const needle of [
    'id must be',
    'duplicate id',
    'no input',
    'at least one tag',
    'expects nothing',
    'unknown tool fly',
    'no argument page',
    'forbidTools names unknown',
    'contradicts',
    'bad regex',
    'YYYY-MM-DD',
  ]) {
    assert.ok(
      probs.some((p) => p.includes(needle)),
      `expected a problem mentioning "${needle}"`,
    );
  }
});
