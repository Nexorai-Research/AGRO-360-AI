import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  addModelVersion,
  buildStrategy,
  claimJob,
  createDraft,
  decideStrategy,
  deleteFilterSet,
  draftVersions,
  editDraft,
  editStrategy,
  getDraft,
  getFilterSet,
  getSetting,
  getStrategy,
  inbox,
  listDrafts,
  listFilterSets,
  listJobRuns,
  listStrategies,
  planReport,
  saveFilterSet,
  saveStrategy,
  strategyHash,
  templateParagraphs,
  updateSetting,
} from '#ai';
import { runWeeklyInsights, weekStart } from '../../apps/api/src/ai-jobs.ts';
import { healthFor, resolveNames, runReport, strategyFor } from '../../apps/api/src/ai-reports-data.ts';
import { systemWho } from '../../apps/api/src/ai-scan.ts';
import type { Who } from '../../apps/api/src/ai-scan.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// UC-250, 379, 380, 268 against a real PostgreSQL: saved filter sets and drafts are the person's own, a draft keeps every version, the strategy is a DRAFT bound to the exact content the owner approves,
// the weekly insight is delivered once a week to the people who may see it, and a report is run only under the access given.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const system = (w: World): RequestContext => ({ ...w.ctx, actorId: null });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = '2026-11-12';
const who = (perms: string[], scope: string[] = []): Who => ({ perms, scope, roles: [] });

const strategyInput = {
  kind: 'MONTHLY' as const,
  periodLabel: '2026-10',
  asOf: TODAY,
  salesCurrent: 120000,
  salesPrevious: 100000,
  marginPctCurrent: 18,
  marginPctPrevious: 20,
  lowStockProducts: 12,
  stockValue: 500000,
  slowStockValue: 150000,
  expiringValue: 10000,
  collectionEfficiencyPct: 55,
  overdueTotal: 80000,
};

// ---- filter sets ---------------------------------------------------------------------------------------------------------------------------------------------
test('saved filter sets belong to one person, are limited to 20, replace a set of the same name and keep only structure', async () => {
  const w = await seedWorld(db, { code: 'rp1' });
  const me = as(w, uuidv7());
  const other = as(w, uuidv7());
  const s = await run(me, (tx) =>
    saveFilterSet(tx, { name: 'Pune month', filters: { report: 'sales', groupBy: 'village', period: { lastDays: 30 }, branchId: w.branchId } }),
  );
  assert.equal(s.name, 'Pune month');
  assert.deepEqual(s.filters, { report: 'sales', groupBy: 'village', period: { lastDays: 30 }, branchId: w.branchId });
  // the same name replaces, it does not add
  await run(me, (tx) => saveFilterSet(tx, { name: 'Pune month', filters: { report: 'sales', groupBy: 'product' } }));
  assert.equal((await run(me, (tx) => listFilterSets(tx))).length, 1);
  assert.equal((await run(me, (tx) => getFilterSet(tx, s.id))).filters.groupBy, 'product');
  // another person sees none of it and cannot delete it
  assert.equal((await run(other, (tx) => listFilterSets(tx))).length, 0);
  await refused(
    run(other, (tx) => getFilterSet(tx, s.id)),
    'NOT_FOUND',
  );
  await refused(
    run(other, (tx) => deleteFilterSet(tx, s.id)),
    'NOT_FOUND',
  );
  // validation: text, unknown report, a filter the report does not have
  await refused(
    run(me, (tx) => saveFilterSet(tx, { name: '', filters: { report: 'sales' } })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(me, (tx) => saveFilterSet(tx, { name: 'x', filters: { report: 'nope' } })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(me, (tx) => saveFilterSet(tx, { name: 'x', filters: { report: 'branches', branchId: w.branchId } })),
    'VALIDATION_FAILED',
  );
  // the limit
  for (let i = 2; i <= 20; i++) await run(me, (tx) => saveFilterSet(tx, { name: `set ${i}`, filters: { report: 'stock' } }));
  assert.equal((await run(me, (tx) => listFilterSets(tx))).length, 20);
  await refused(
    run(me, (tx) => saveFilterSet(tx, { name: 'one too many', filters: { report: 'stock' } })),
    'AI_LIMIT_REACHED',
  );
  await run(me, (tx) => saveFilterSet(tx, { name: 'set 2', filters: { report: 'expiry' } })); // replacing is allowed at the limit
  await run(me, (tx) => deleteFilterSet(tx, s.id));
  assert.equal((await run(me, (tx) => listFilterSets(tx))).length, 19);
  // another franchise is untouched
  const w2 = await seedWorld(db, { code: 'rp1b' });
  assert.equal((await run(w2.ctx, (tx) => listFilterSets(tx))).length, 0);
});

// ---- drafts ---------------------------------------------------------------------------------------------------------------------------------------------------
test('a report draft keeps every version, is read only by its author and an edit lists numbers that are not in the report', async () => {
  const w = await seedWorld(db, { code: 'rp2' });
  const me = as(w, uuidv7());
  const other = as(w, uuidv7());
  const d = await run(me, (tx) =>
    createDraft(tx, {
      report: 'sales',
      title: 'Sales, 2026-11-01 to 2026-11-12',
      params: { from: '2026-11-01', to: '2026-11-12' },
      paragraphs: ['Sales, 2026-11-01 to 2026-11-12: net sales ₹1,00,000 across 10 bills.'],
      figures: { total: 100000, bills: 10 },
      source: 'TEMPLATE',
    }),
  );
  assert.equal(d.currentVersion, 1);
  assert.equal(d.current.source, 'TEMPLATE');
  // someone else's draft is the same as none
  await refused(
    run(other, (tx) => getDraft(tx, d.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other, (tx) => listDrafts(tx))).length, 0);
  await refused(
    run(other, (tx) => editDraft(tx, d.id, { paragraphs: ['x'], baseVersion: 1 })),
    'NOT_FOUND',
  );
  // an edit is a new version; the text is the person's own
  const e1 = await run(me, (tx) =>
    editDraft(tx, d.id, {
      paragraphs: ['Net sales were ₹1,00,000 from 10 bills.', 'We should reach 150000 next month.'],
      baseVersion: 1,
      note: 'for the owner',
    }),
  );
  assert.equal(e1.draft.currentVersion, 2);
  assert.equal(e1.draft.current.source, 'EDIT');
  assert.deepEqual(e1.unknownNumbers, ['150000'], 'the number the report does not have is listed, not hidden');
  // two windows: the second edit on the old version is a conflict, nothing is overwritten
  await refused(
    run(me, (tx) => editDraft(tx, d.id, { paragraphs: ['other'], baseVersion: 1 })),
    'VERSION_CONFLICT',
  );
  await refused(
    run(me, (tx) => editDraft(tx, d.id, { paragraphs: [], baseVersion: 2 })),
    'VALIDATION_FAILED',
  );
  // a model wording is another version on top of the one it was shown
  const m = await run(me, (tx) =>
    addModelVersion(tx, d.id, { paragraphs: ['Net sales: ₹1,00,000 from 10 bills.'], baseVersion: 2, modelVersion: 'claude-test' }),
  );
  assert.equal(m.currentVersion, 3);
  assert.equal(m.current.source, 'MODEL');
  assert.equal(m.current.modelVersion, 'claude-test');
  await refused(
    run(me, (tx) => addModelVersion(tx, d.id, { paragraphs: ['late'], baseVersion: 2, modelVersion: 'claude-test' })),
    'VERSION_CONFLICT',
  );
  const versions = await run(me, (tx) => draftVersions(tx, d.id));
  assert.deepEqual(
    versions.map((v) => [v.version, v.source]),
    [
      [1, 'TEMPLATE'],
      [2, 'EDIT'],
      [3, 'MODEL'],
    ],
  );
  assert.deepEqual(await run(me, (tx) => templateParagraphs(tx, d.id)), ['Sales, 2026-11-01 to 2026-11-12: net sales ₹1,00,000 across 10 bills.']);
  // versions cannot be changed or removed, even by the application role
  await assert.rejects(run(me, (tx) => tx.query(`UPDATE ai.report_draft_version SET paragraphs = '[]'::jsonb WHERE draft_id = $1`, [d.id])));
  await assert.rejects(run(me, (tx) => tx.query(`DELETE FROM ai.report_draft_version WHERE draft_id = $1`, [d.id])));
  // the audit trail names the actions, never the text
  const audit = await a(
    `SELECT action, detail::text AS detail FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'ai.report_draft.%' ORDER BY action`,
    [w.tenantId],
  );
  assert.deepEqual(
    audit.rows.map((r: { action: string }) => r.action),
    ['ai.report_draft.create', 'ai.report_draft.edit', 'ai.report_draft.polish'],
  );
  assert.ok(audit.rows.every((r: { detail: string }) => !/Net sales/.test(r.detail)));
});

// ---- job table widened ---------------------------------------------------------------------------------------------------------------------------------------
test('the job table accepts the weekly job by name format and still refuses a malformed name', async () => {
  const w = await seedWorld(db, { code: 'rp3' });
  const id = await run(system(w), (tx) => claimJob(tx, 'WEEKLY_INSIGHTS', w.branchId, '2026-11-09'));
  assert.ok(id);
  assert.equal(await run(system(w), (tx) => claimJob(tx, 'WEEKLY_INSIGHTS', w.branchId, '2026-11-09')), null, 'claimed once for the week');
  const old = await run(system(w), (tx) => claimJob(tx, 'DAILY_SCAN', w.branchId, '2026-11-09'));
  assert.ok(old, 'the four original jobs still work');
  await assert.rejects(
    a(`INSERT INTO ai.job_run (tenant_id, id, job, run_on, outcome) VALUES ($1, $2, 'drop table; --', now(), 'OK')`, [w.tenantId, uuidv7()]),
    /job_run_job_format/,
  );
  assert.equal(weekStart('2026-11-12'), '2026-11-09');
  assert.equal(weekStart('2026-11-09'), '2026-11-09');
  assert.equal(weekStart('2026-11-15'), '2026-11-09');
  assert.equal(weekStart('2026-11-16'), '2026-11-16');
});

// ---- strategy -------------------------------------------------------------------------------------------------------------------------------------------------
test('a strategy is a DRAFT; the owner edits it and approves exactly what was reviewed; a decided period is never rewritten', async () => {
  const w = await seedWorld(db, { code: 'rp4' });
  const owner = as(w, uuidv7());
  const s0 = buildStrategy(strategyInput);
  const first = await run(owner, (tx) => saveStrategy(tx, w.branchId, s0));
  assert.equal(first.kept, false);
  assert.equal(first.strategy.status, 'DRAFT');
  assert.equal(first.strategy.payloadHash, strategyHash(s0, {}));
  assert.equal(first.strategy.content.status, 'DRAFT');
  // a thin draft cannot be stored
  await refused(
    run(owner, (tx) =>
      saveStrategy(tx, w.branchId, buildStrategy({ ...strategyInput, salesCurrent: null, lowStockProducts: null, collectionEfficiencyPct: null })),
    ),
    'AI_INSUFFICIENT_DATA',
  );
  // regenerating while still a draft rewrites it (same row, new version); the owner's edits are reset because the content under them changed
  const edited = await run(owner, (tx) => editStrategy(tx, first.strategy.id, { notes: 'push DAP before sowing', dropped: ['STOCK'], expectedVersion: 1 }));
  assert.equal(edited.version, 2);
  assert.notEqual(edited.payloadHash, first.strategy.payloadHash, 'an edit changes the hash');
  assert.deepEqual(edited.ownerEdits, { notes: 'push DAP before sowing', dropped: ['STOCK'] });
  await refused(
    run(owner, (tx) => editStrategy(tx, first.strategy.id, { notes: 'x', expectedVersion: 1 })),
    'VERSION_CONFLICT',
  );
  await refused(
    run(owner, (tx) => editStrategy(tx, first.strategy.id, { dropped: ['NOT_AN_AREA'], expectedVersion: 2 })),
    'VALIDATION_FAILED',
  );
  // approving the hash of the OLD content is refused: the owner must approve what they now see
  await refused(
    run(owner, (tx) => decideStrategy(tx, first.strategy.id, { decision: 'APPROVE', payloadHash: first.strategy.payloadHash })),
    'PAYLOAD_CHANGED',
  );
  await refused(
    run(owner, (tx) => decideStrategy(tx, first.strategy.id, { decision: 'APPROVE', payloadHash: 'nope' })),
    'PAYLOAD_CHANGED',
  );
  await refused(
    run(owner, (tx) => decideStrategy(tx, first.strategy.id, { decision: 'REJECT', payloadHash: edited.payloadHash })),
    'VALIDATION_FAILED',
  ); // a rejection needs a reason
  const approved = await run(owner, (tx) =>
    decideStrategy(tx, first.strategy.id, { decision: 'APPROVE', payloadHash: edited.payloadHash, note: 'ok for November' }),
  );
  assert.equal(approved.status, 'APPROVED');
  assert.ok(approved.decidedBy && approved.decidedAt);
  // decided: no more edits, no second decision, no rewrite
  await refused(
    run(owner, (tx) => editStrategy(tx, first.strategy.id, { notes: 'late', expectedVersion: 2 })),
    'VERSION_CONFLICT',
  );
  await refused(
    run(owner, (tx) => decideStrategy(tx, first.strategy.id, { decision: 'REJECT', payloadHash: edited.payloadHash, note: 'changed my mind' })),
    'VERSION_CONFLICT',
  );
  const again = await run(owner, (tx) => saveStrategy(tx, w.branchId, buildStrategy({ ...strategyInput, salesCurrent: 1 })));
  assert.equal(again.kept, true);
  assert.equal(again.strategy.id, first.strategy.id);
  assert.equal(again.strategy.content.findings.find((f) => f.area === 'GROWTH')!.basis.current, 120000, 'the approved draft stands as approved');
  // a new period is a new draft; a quarterly roadmap is stored the same way; a rejected one needs a reason
  const q = await run(owner, (tx) => saveStrategy(tx, w.branchId, buildStrategy({ ...strategyInput, kind: 'QUARTERLY', periodLabel: '2026-Q3' })));
  assert.equal(q.strategy.kind, 'QUARTERLY');
  assert.ok(q.strategy.content.roadmap);
  const rej = await run(owner, (tx) =>
    decideStrategy(tx, q.strategy.id, { decision: 'REJECT', payloadHash: q.strategy.payloadHash, note: 'targets too high' }),
  );
  assert.equal(rej.status, 'REJECTED');
  assert.equal(rej.decisionNote, 'targets too high');
  // branch scope: a person confined to another branch cannot read it
  const elsewhere = uuidv7();
  await refused(
    run(owner, (tx) => getStrategy(tx, first.strategy.id, [elsewhere])),
    'NOT_FOUND',
  );
  assert.equal((await run(owner, (tx) => listStrategies(tx, {}, [elsewhere]))).length, 0);
  assert.equal((await run(owner, (tx) => listStrategies(tx, { status: 'APPROVED' }, [w.branchId]))).length, 1);
  // the audit trail has the decisions
  const audit = await a(`SELECT action FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'ai.strategy.%' ORDER BY action`, [w.tenantId]);
  assert.deepEqual(
    audit.rows.map((r: { action: string }) => r.action),
    ['ai.strategy.approved', 'ai.strategy.edit', 'ai.strategy.rejected'],
  );
  // another franchise sees nothing
  const w2 = await seedWorld(db, { code: 'rp4b' });
  assert.equal((await run(w2.ctx, (tx) => listStrategies(tx, {}))).length, 0);
});

// ---- the data side: names, reports under the given access, strategy input, health --------------------------------------------------------------------------
test('names resolve through the list ports with the caller own permissions; an ambiguous name asks which; a missing one says so', async () => {
  const w = await seedWorld(db, { code: 'rp5' });
  const second = uuidv7();
  await a(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'EAST', 'Main branch East')`, [w.tenantId, second]);
  const ctx = as(w, uuidv7());
  const all = ['branch', 'product', 'customer'];
  const names = (kind: 'branch' | 'product' | 'customer', text: string) => [{ kind, text }];
  const full = who(['product.view', 'customer.view']);
  // one branch by its full name, one product by a word of its name
  const b = await run(ctx, (tx) => resolveNames(tx, full, {}, all, names('branch', 'Main branch East')));
  assert.deepEqual(b.filters, { branchId: second });
  const p = await run(ctx, (tx) => resolveNames(tx, full, {}, all, names('product', 'NPK')));
  assert.equal(p.filters.productId, w.skuId);
  assert.deepEqual(
    p.resolved.map((x) => x.kind),
    ['product'],
  );
  // "Main branch" is the exact name of one and part of the name of the other: the exact one wins; "Main" matches both and asks
  const exact = await run(ctx, (tx) => resolveNames(tx, full, {}, all, names('branch', 'main branch')));
  assert.deepEqual(exact.filters, { branchId: w.branchId });
  const amb = await run(ctx, (tx) => resolveNames(tx, full, {}, all, names('branch', 'Main')));
  assert.equal(amb.ask.length, 1);
  assert.deepEqual(amb.ask[0]!.candidates.map((c) => c.id).sort(), [w.branchId, second].sort());
  assert.deepEqual(amb.filters, {});
  // not found
  const none = await run(ctx, (tx) => resolveNames(tx, full, {}, all, names('branch', 'Mumbai')));
  assert.match(none.notes[0]!, /No branch named "Mumbai"/);
  // a person confined to one branch finds only that branch
  const scoped = await run(ctx, (tx) => resolveNames(tx, who([], [w.branchId]), {}, all, names('branch', 'East')));
  assert.match(scoped.notes[0]!, /No branch named "East"/);
  // permissions: no product.view = no product lookup; no customer.view = no customer lookup (a customer name is personal data)
  const noProduct = await run(ctx, (tx) => resolveNames(tx, who([]), {}, all, names('product', 'NPK')));
  assert.match(noProduct.notes[0]!, /product access/);
  assert.deepEqual(noProduct.filters, {});
  const noCustomer = await run(ctx, (tx) => resolveNames(tx, who(['product.view']), {}, all, names('customer', 'Ramesh')));
  assert.match(noCustomer.notes[0]!, /customer access/);
  // a filter the report does not have
  const notHere = await run(ctx, (tx) => resolveNames(tx, full, {}, ['branch'], names('product', 'NPK')));
  assert.match(notHere.notes[0]!, /no product filter/);
});

test('a planned report is run under the access it is given: stock with and without value access, a product filter, every report id has a runner', async () => {
  const w = await seedWorld(db, { code: 'rp6', stockOld: '40', stockNew: '60' });
  const ctx = as(w, uuidv7());
  const plan = planReport('stock on hand', TODAY);
  assert.equal(plan.report, 'stock');
  const withValue = await run(ctx, (tx) => runReport(tx, who(['inventory.view', 'inventory.value.view', 'reports.financial']), plan, {}));
  assert.equal(withValue.title, 'Stock on hand');
  assert.equal(withValue.rows.length, 1);
  assert.equal(withValue.rows[0]!.label, 'NPK 10-26-26 50kg');
  assert.notEqual(withValue.total, null);
  const noValue = await run(ctx, (tx) => runReport(tx, who(['inventory.view']), plan, {}));
  assert.equal(noValue.total, null);
  assert.equal(noValue.summaryOnly, true);
  assert.ok(!(noValue.lines ?? []).some((l) => /₹/.test(l.text)), 'no money figure for a role without value access');
  // a product filter keeps only that product; another id gives the "no stock" sentence
  const kept = await run(ctx, (tx) => runReport(tx, who(['inventory.view']), plan, { productId: w.skuId }));
  assert.match((kept.lines ?? []).map((l) => l.text).join(' '), /NPK 10-26-26 50kg: 100 on hand/);
  const other = await run(ctx, (tx) => runReport(tx, who(['inventory.view']), plan, { productId: uuidv7() }));
  assert.match((other.lines ?? []).map((l) => l.text).join(' '), /no stock of this product/);
  // every report the planner can name can be run (no sales in this world: real zeros, no failure)
  const questions = [
    'sales by product',
    'purchases by supplier',
    'expiring products',
    'low stock',
    'slow moving items',
    'profit by product',
    'collections by branch',
    'dashboard',
    'gst summary',
    'compare branches',
  ];
  const all = who(['inventory.view', 'inventory.value.view', 'reports.sales', 'reports.purchase', 'reports.financial', 'reports.receivables', 'customer.view']);
  for (const q of questions) {
    const p = planReport(q, TODAY);
    assert.equal(p.state, 'MATCHED', q);
    const f = await run(ctx, (tx) => runReport(tx, all, p, {}));
    assert.ok(f.title.length > 0, q);
  }
  // a branch filter reaches the report: a branch with nothing in it
  const salesPlan = planReport('sales by product this month', TODAY);
  const empty = await run(ctx, (tx) => runReport(tx, all, salesPlan, { branchId: uuidv7() }));
  assert.equal(empty.total, 0);
});

test('the strategy input and the health score are read under the given access and say what they could not read', async () => {
  const w = await seedWorld(db, { code: 'rp7', stockOld: '10', stockNew: '0' });
  const ctx = as(w, uuidv7());
  // a person who may see nothing financial or about stock: nothing to base a strategy on
  const blind = await run(ctx, (tx) => strategyFor(tx, who([]), w.branchId, 'MONTHLY'));
  assert.equal(blind.state, 'INSUFFICIENT_DATA');
  // the system's read access: findings for the parts it may read, the rest named
  const s = await run(ctx, (tx) => strategyFor(tx, systemWho(), w.branchId, 'QUARTERLY'));
  assert.equal(s.state, 'OK');
  assert.equal(s.kind, 'QUARTERLY');
  assert.match(s.periodLabel, /^\d{4}-Q[1-4]$/);
  assert.ok(s.findings.length >= 1);
  const h = await run(ctx, (tx) => healthFor(tx, who(['inventory.view', 'reports.receivables']), w.branchId));
  assert.equal(h.health.components.length, 6);
  assert.ok(h.health.components.find((c) => c.key === 'OPEN_RISKS')!.available);
  assert.ok(h.health.score === null || (h.health.score >= 0 && h.health.score <= 100));
  const blindHealth = await run(ctx, (tx) => healthFor(tx, who([]), w.branchId));
  assert.deepEqual(
    blindHealth.health.components.filter((c) => c.available).map((c) => c.key),
    ['OPEN_RISKS'],
    'without stock and collections access only the open-risk count is known',
  );
  assert.equal(blindHealth.health.complete, false);
});

// ---- weekly insight delivery ----------------------------------------------------------------------------------------------------------------------------------
test('the weekly insight is made once a week per branch and delivered to people who hold reports.sales; a forced run does not repeat the notice', async () => {
  const w = await seedWorld(db, { code: 'rp8' });
  const first = await run(system(w), (tx) => runWeeklyInsights(tx));
  assert.equal(first.skipped, null);
  assert.equal(first.ran.length, 1);
  assert.equal(first.ran[0]!.job, 'WEEKLY_INSIGHTS');
  assert.equal(first.ran[0]!.outcome, 'OK', JSON.stringify(first.ran[0]));
  assert.equal(first.ran[0]!.detail!.notice, true);
  // delivered: visible with reports.sales, invisible without it
  const seen = await run(as(w, uuidv7()), (tx) => inbox(tx, { scope: [], perms: ['reports.sales'] }));
  const weekly = seen.items.filter((n) => n.kind === 'WEEKLY');
  assert.equal(weekly.length, 1);
  assert.match(weekly[0]!.title, /Main branch: the week to /);
  assert.match(weekly[0]!.body, /Shop health score/);
  assert.equal(weekly[0]!.link, `/ai/insights/weekly?branch=${w.branchId}`);
  const unseen = await run(as(w, uuidv7()), (tx) => inbox(tx, { scope: [], perms: ['ai.assistant.use'] }));
  assert.equal(unseen.items.filter((n) => n.kind === 'WEEKLY').length, 0);
  // the next pass in the same week does nothing
  const second = await run(system(w), (tx) => runWeeklyInsights(tx));
  assert.equal(second.ran[0]!.outcome, 'ALREADY_DONE');
  // forced (the owner asked): the work is done again, the notice is not copied
  const forced = await run(system(w), (tx) => runWeeklyInsights(tx, { force: true }));
  assert.equal(forced.ran[0]!.outcome, 'OK');
  assert.equal(forced.ran[0]!.detail!.notice, false);
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'WEEKLY'`, [w.tenantId])).rows[0].n, 1);
  // recorded in the job log and the decision log (a system call, no person)
  const runs = await run(as(w, uuidv7()), (tx) => listJobRuns(tx));
  assert.equal(runs.filter((r) => r.job === 'WEEKLY_INSIGHTS').length, 2);
  assert.ok(runs.every((r) => r.outcome === 'OK'));
  assert.equal(
    (await a(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND actor_id IS NULL AND tool = 'ai.job.weekly_insights'`, [w.tenantId]))
      .rows[0].n,
    2,
  );
  // the notice carries the headline, counts and the score only: no action titles (they can name customers)
  assert.doesNotMatch(weekly[0]!.body, /may run out|overdue|credit/i);
});

test('a franchise with AI switched off gets no weekly insight and no claim is left behind', async () => {
  const w = await seedWorld(db, { code: 'rp9' });
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  const off = await run(w.ctx, (tx) => updateSetting(tx, { enabled: false }, s0.version));
  const skipped = await run(system(w), (tx) => runWeeklyInsights(tx));
  assert.match(skipped.skipped ?? '', /switched off/);
  assert.deepEqual(skipped.ran, []);
  assert.equal((await run(w.ctx, (tx) => listJobRuns(tx))).length, 0);
  await run(w.ctx, (tx) => updateSetting(tx, { enabled: true }, off.version));
  assert.equal((await run(system(w), (tx) => runWeeklyInsights(tx))).ran[0]!.outcome, 'OK', 'works the same day once switched back on');
});
