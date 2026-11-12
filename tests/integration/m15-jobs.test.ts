import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  activeSnoozeKeys,
  assignRisk,
  claimJob,
  finishJob,
  getRisk,
  inbox,
  listJobRuns,
  listRisks,
  listSnoozes,
  markAllRead,
  markRead,
  notify,
  raiseRisks,
  riskSummary,
  setRiskStatus,
  snoozeItem,
  unsnoozeItem,
  updateSetting,
  getSetting,
} from '#ai';
import { runAiPass } from '../../apps/api/src/ai-jobs.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 scheduled work against a real PostgreSQL: the daily pass does its work once, writes the register and the inbox, shows each finding only to people who may see it, and can be snoozed.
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
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;

/** A product selling 3 a day for 26 weeks with 5 units left: the baseline says it runs out well inside the supplier's lead time. */
async function runningOut(w: World): Promise<void> {
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, 26 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  await a(`UPDATE inventory.stock_balance SET on_hand = 5, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  await a(`UPDATE inventory.stock_balance SET on_hand = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id <> $3`, [w.tenantId, w.skuId, w.batchOld]);
}
const ALL_PERMS = ['ai.assistant.use', 'inventory.view', 'reports.receivables', 'reports.financial', 'customer.view', 'purchase.view'];

test('scheduled pass: the daily work is done once a day per branch, writes the register and the inbox, and a second pass does nothing new', async () => {
  const w = await seedWorld(db, { code: 'jb1' });
  await runningOut(w);
  const first = await run(system(w), (tx) => runAiPass(tx));
  assert.equal(first.skipped, null);
  const scan = first.ran.find((r) => r.job === 'DAILY_SCAN')!;
  assert.equal(scan.outcome, 'OK');
  assert.ok((scan.detail!.found as number) >= 1, JSON.stringify(scan));
  assert.ok((scan.detail!.created as number) >= 1);
  assert.ok((scan.detail!.notices as number) >= 2, 'a summary and the urgent item');
  // every job of the pass ran (the set of jobs grows with the module, so the test does not pin its size)
  assert.ok(first.ran.length >= 4);
  assert.ok(
    first.ran.every((r) => r.outcome === 'OK'),
    JSON.stringify(first.ran.filter((r) => r.outcome !== 'OK')),
  );
  for (const name of ['DAILY_SCAN', 'ACCURACY_SNAPSHOT', 'DRIFT_SCAN', 'CASE_REMINDERS'])
    assert.ok(
      first.ran.some((r) => r.job === name),
      name,
    );
  const risks = await run(w.ctx, (tx) => listRisks(tx, {}));
  const so = risks.find((r) => r.kind === 'STOCKOUT')!;
  assert.equal(so.severity, 'HIGH');
  assert.match(so.title, /may run out in \d+ days/);
  // the second pass the same day claims nothing
  const second = await run(system(w), (tx) => runAiPass(tx));
  assert.equal(second.ran.length, first.ran.length, 'the same jobs are tried again');
  assert.ok(
    second.ran.every((r) => r.outcome === 'ALREADY_DONE'),
    JSON.stringify(second.ran.filter((r) => r.outcome !== 'ALREADY_DONE')),
  );
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}))).length, risks.length);
  // forced (the owner asked): the work is done again, the register is refreshed not copied, the inbox gets no repeat
  const noticesBefore = (await a(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1`, [w.tenantId])).rows[0].n as number;
  const forced = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  const fscan = forced.ran.find((r) => r.job === 'DAILY_SCAN')!;
  assert.equal(fscan.detail!.created, 0);
  assert.ok((fscan.detail!.refreshed as number) >= 1);
  assert.equal(fscan.detail!.notices, 0);
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, noticesBefore);
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}))).length, risks.length);
  // the runs are recorded, and the system calls are in the decision log without a person
  const runs = await run(w.ctx, (tx) => listJobRuns(tx));
  assert.ok(runs.length >= 4);
  assert.ok(runs.every((r) => r.outcome === 'OK'));
  const logged = (await a(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND actor_id IS NULL AND tool LIKE 'ai.job.%'`, [w.tenantId]))
    .rows[0].n as number;
  assert.ok(logged >= 4);
  // another franchise is untouched
  const other = await seedWorld(db, { code: 'jb1b' });
  assert.equal((await run(other.ctx, (tx) => listRisks(tx, {}))).length, 0);
});

test('a switched-off or over-quota franchise is skipped, says why, and works again the same day when switched back on', async () => {
  const w = await seedWorld(db, { code: 'jb2' });
  await runningOut(w);
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  const off = await run(w.ctx, (tx) => updateSetting(tx, { enabled: false }, s0.version));
  const skipped = await run(system(w), (tx) => runAiPass(tx));
  assert.match(skipped.skipped ?? '', /switched off/);
  assert.deepEqual(skipped.ran, []);
  assert.equal((await run(w.ctx, (tx) => listJobRuns(tx))).length, 0, 'a skipped pass leaves no claim behind, so switching AI back on works the same day');
  await run(w.ctx, (tx) => updateSetting(tx, { enabled: true, monthlyQuota: 0 }, off.version));
  assert.match((await run(system(w), (tx) => runAiPass(tx))).skipped ?? '', /quota/);
});

test('a job that failed gives its claim back so the next pass tries again', async () => {
  const w = await seedWorld(db, { code: 'jb3' });
  const day = (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  const id = await run(system(w), (tx) => claimJob(tx, 'DAILY_SCAN', w.branchId, day));
  assert.ok(id);
  assert.equal(await run(system(w), (tx) => claimJob(tx, 'DAILY_SCAN', w.branchId, day)), null, 'taken for the day');
  await run(system(w), (tx) => finishJob(tx, id!, 'ERROR', { error: 'boom' }));
  const again = await run(system(w), (tx) => claimJob(tx, 'DAILY_SCAN', w.branchId, day));
  assert.ok(again && again !== id, 'an ERROR run does not hold the day');
  assert.equal(
    await run(system(w), (tx) => claimJob(tx, 'DAILY_SCAN', null, day)),
    (await a(`SELECT id::text FROM ai.job_run WHERE job = 'DAILY_SCAN' AND branch_id IS NULL AND tenant_id = $1`, [w.tenantId])).rows[0]?.id ?? null,
  );
});

test('a finding is shown only to people who may see what it is made of: the register, its summary and the inbox all obey the permission and the branch', async () => {
  const w = await seedWorld(db, { code: 'jb4' });
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [
      {
        kind: 'COLLECTION',
        severity: 'HIGH',
        subjectRef: 'c1',
        branchId: null,
        title: 'Ramesh Patil: 9000 overdue',
        detail: { overdue: 9000 },
        dedupeKey: 'COLLECTION:c1',
      },
      {
        kind: 'STOCKOUT',
        severity: 'MEDIUM',
        subjectRef: 's1',
        branchId: w.branchId,
        title: 'Urea may run out in 5 days',
        detail: {},
        dedupeKey: 'STOCKOUT:s1',
      },
      {
        kind: 'CASH_FLOW',
        severity: 'HIGH',
        subjectRef: 'cash',
        branchId: null,
        title: 'Cash may run short within 14 days',
        detail: {},
        dedupeKey: 'CASH_FLOW:cash',
      },
    ]),
  );
  const keeper = { perms: ['ai.recommendation.view', 'inventory.view'] };
  const accountant = { perms: ['ai.recommendation.view', 'reports.receivables', 'reports.financial'] };
  assert.deepEqual(
    (await run(w.ctx, (tx) => listRisks(tx, {}, keeper))).map((r) => r.kind),
    ['STOCKOUT'],
    'no customer names or cash figures for a keeper',
  );
  assert.deepEqual((await run(w.ctx, (tx) => listRisks(tx, {}, accountant))).map((r) => r.kind).sort(), ['CASH_FLOW', 'COLLECTION']);
  assert.deepEqual((await run(w.ctx, (tx) => riskSummary(tx, keeper))).open, { HIGH: 0, MEDIUM: 1, LOW: 0 }, 'counts do not leak the hidden ones either');
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}))).length, 3, 'an internal call with no viewer is unfiltered');
  const coll = (await run(w.ctx, (tx) => listRisks(tx, {}))).find((r) => r.kind === 'COLLECTION')!;
  await refused(
    run(w.ctx, (tx) => getRisk(tx, coll.id, keeper)),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => assignRisk(tx, coll.id, { dueDate: '2026-12-01' }, keeper)),
    'NOT_FOUND',
  );
  assert.equal((await run(w.ctx, (tx) => getRisk(tx, coll.id, accountant))).title, 'Ramesh Patil: 9000 overdue');
  // the inbox: same rule, plus per-person read state
  await run(system(w), async (tx) => {
    await notify(tx, {
      kind: 'DIGEST',
      severity: 'HIGH',
      title: 'Branch: 2 urgent',
      body: 'summary',
      link: null,
      branchId: null,
      needsPermission: null,
      dedupeKey: 'n1',
    });
    await notify(tx, {
      kind: 'DIGEST',
      severity: 'HIGH',
      title: 'Ramesh Patil: 9000 overdue',
      body: 'x',
      link: null,
      branchId: null,
      needsPermission: 'reports.receivables',
      dedupeKey: 'n2',
    });
    await notify(tx, {
      kind: 'DIGEST',
      severity: 'LOW',
      title: 'Other branch item',
      body: 'x',
      link: null,
      branchId: uuidv7(),
      needsPermission: null,
      dedupeKey: 'n3',
    });
    assert.equal(
      await notify(tx, { kind: 'DIGEST', severity: 'HIGH', title: 'again', body: 'x', link: null, branchId: null, needsPermission: null, dedupeKey: 'n1' }),
      false,
      'the same key is made once',
    );
  });
  const bob = { ...w.ctx, actorId: uuidv7() };
  const mine = await run(bob, (tx) => inbox(tx, { perms: ['inventory.view'], scope: [w.branchId] }));
  assert.deepEqual(
    mine.items.map((n) => n.title),
    ['Branch: 2 urgent'],
  );
  assert.equal(mine.unread, 1);
  const accts = await run(bob, (tx) => inbox(tx, { perms: ['reports.receivables'], scope: [w.branchId] }));
  assert.deepEqual(accts.items.map((n) => n.title).sort(), ['Branch: 2 urgent', 'Ramesh Patil: 9000 overdue']);
  const hidden = (await a(`SELECT id::text FROM ai.notification WHERE dedupe_key = 'n2'`)).rows[0].id as string;
  await refused(
    run(bob, (tx) => markRead(tx, { perms: ['inventory.view'], scope: [] }, hidden)),
    'NOT_FOUND',
  );
  await run(bob, (tx) => markRead(tx, { perms: ['reports.receivables'], scope: [] }, hidden));
  const after1 = await run(bob, (tx) => inbox(tx, { perms: ['reports.receivables'], scope: [w.branchId] }));
  assert.equal(after1.unread, 1);
  assert.equal(after1.items.at(-1)!.read, true, 'read items sort last');
  // another person still sees it unread
  assert.equal((await run({ ...w.ctx, actorId: uuidv7() }, (tx) => inbox(tx, { perms: ['reports.receivables'], scope: [w.branchId] }))).unread, 2);
  assert.equal(await run(bob, (tx) => markAllRead(tx, { perms: ['reports.receivables'], scope: [w.branchId] })), 1);
  assert.equal((await run(bob, (tx) => inbox(tx, { perms: ['reports.receivables'], scope: [w.branchId] }, { unreadOnly: true }))).items.length, 0);
  await refused(
    run(system(w), (tx) => inbox(tx, {})),
    'FORBIDDEN',
  ); // the system has no inbox
  const other = await seedWorld(db, { code: 'jb4b' });
  assert.equal((await run({ ...other.ctx, actorId: uuidv7() }, (tx) => inbox(tx, { perms: ALL_PERMS }))).items.length, 0);
});

test('snooze hides a digest item for a few days with a reason and it comes back by itself; the scheduled pass respects it', async () => {
  const w = await seedWorld(db, { code: 'jb5' });
  await runningOut(w);
  const key = `STOCKOUT:${w.skuId}:${w.branchId}`;
  await refused(
    run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: 'nonsense', days: 3, reason: 'ordered by phone' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: key, days: 0, reason: 'ordered by phone' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: key, days: 31, reason: 'ordered by phone' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: key, days: 3, reason: 'x' })),
    'VALIDATION_FAILED',
  );
  const s = await run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: key, days: 3, reason: 'ordered by phone' }));
  assert.equal(s.snoozedBy, w.ctx.actorId);
  assert.ok((await run(w.ctx, (tx) => activeSnoozeKeys(tx))).has(key));
  const pass = await run(system(w), (tx) => runAiPass(tx));
  const scan = pass.ran.find((r) => r.job === 'DAILY_SCAN')!;
  assert.ok((scan.detail!.snoozed as number) >= 1);
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, { kind: 'STOCKOUT' }))).length, 0, 'a snoozed item is not raised');
  // it comes back by itself when the snooze has ended
  await a(`UPDATE ai.digest_snooze SET until_date = ${TODAY} - 1 WHERE tenant_id = $1`, [w.tenantId]);
  assert.equal((await run(w.ctx, (tx) => listSnoozes(tx))).length, 0);
  const again = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(again.ran.find((r) => r.job === 'DAILY_SCAN')!.detail!.snoozed, 0);
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, { kind: 'STOCKOUT' }))).length, 1);
  // snoozing again, then lifting it
  await run(w.ctx, (tx) => snoozeItem(tx, { dedupeKey: key, days: 2, reason: 'wait for the truck' }));
  await run(w.ctx, (tx) => unsnoozeItem(tx, key));
  await refused(
    run(w.ctx, (tx) => unsnoozeItem(tx, key)),
    'NOT_FOUND',
  );
});

test('late cases are reminded once a week in the inbox, to the people who may see the case', async () => {
  const w = await seedWorld(db, { code: 'jb6' });
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [
      { kind: 'COLLECTION', severity: 'HIGH', subjectRef: 'c1', branchId: null, title: 'Ramesh Patil: 9000 overdue', detail: {}, dedupeKey: 'COLLECTION:c1' },
    ]),
  );
  const id = (await run(w.ctx, (tx) => listRisks(tx, {})))[0]!.id;
  await run(w.ctx, (tx) => assignRisk(tx, id, { dueDate: '2026-01-10' }));
  await run(system(w), (tx) => runAiPass(tx));
  const rows = (await a(`SELECT title, needs_permission, severity FROM ai.notification WHERE tenant_id = $1 AND kind = 'CASE_OVERDUE'`, [w.tenantId])).rows;
  assert.equal(rows.length, 1);
  assert.match(rows[0].title, /^Case overdue by \d+ days: Ramesh Patil/);
  assert.equal(rows[0].needs_permission, 'reports.receivables', 'the reminder carries the same permission as the case');
  await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(
    (await a(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'CASE_OVERDUE'`, [w.tenantId])).rows[0].n,
    1,
    'once a week, not on every pass',
  );
});

test("the register also lists other modules' open findings (compliance alerts, security incidents), worked there and shown only to people who hold the permission that module asks for", async () => {
  const w = await seedWorld(db, { code: 'jb7' });
  await a(
    `INSERT INTO compliance.alert (tenant_id, id, source_type, source_id, lead_days, due_date, title) VALUES
       ($1, gen_random_uuid(), 'LICENCE', gen_random_uuid(), 30, ${TODAY} + 4, 'Pesticide licence PL-1204 expires'),
       ($1, gen_random_uuid(), 'DOCUMENT', gen_random_uuid(), 30, ${TODAY} + 25, 'Shop registration certificate expires'),
       ($1, gen_random_uuid(), 'LICENCE', gen_random_uuid(), 30, ${TODAY} + 5, 'Already acknowledged licence')`,
    [w.tenantId],
  );
  await a(
    `UPDATE compliance.alert SET acknowledged_at = now(), acknowledged_by = gen_random_uuid() WHERE tenant_id = $1 AND title = 'Already acknowledged licence'`,
    [w.tenantId],
  );
  await a(
    `INSERT INTO compliance.alert (tenant_id, id, source_type, source_id, lead_days, due_date, title) VALUES ($1, gen_random_uuid(), 'LICENCE', gen_random_uuid(), 7, ${TODAY} + 90, 'Far away licence')`,
    [w.tenantId],
  );
  await a(
    `INSERT INTO identity.security_incident (tenant_id, id, title, severity, status) VALUES ($1, gen_random_uuid(), 'Token reuse by one user from two addresses', 'HIGH', 'INVESTIGATING'), ($1, gen_random_uuid(), 'Closed long ago', 'LOW', 'OPEN')`,
    [w.tenantId],
  );
  await a(`UPDATE identity.security_incident SET status = 'RESOLVED' WHERE tenant_id = $1 AND title = 'Closed long ago'`, [w.tenantId]);
  const pass = await run(system(w), (tx) => runAiPass(tx));
  assert.equal(pass.ran.find((r) => r.job === 'DAILY_SCAN')!.outcome, 'OK');
  const all = await run(w.ctx, (tx) => listRisks(tx, {}));
  const titles = all.map((r) => r.title).sort();
  assert.ok(titles.some((t) => /Pesticide licence PL-1204 expires: 4 days left/.test(t)));
  assert.ok(titles.some((t) => /Shop registration certificate expires: 25 days left/.test(t)));
  assert.ok(titles.some((t) => /Security incident \(high\): Token reuse/.test(t)));
  assert.ok(!titles.some((t) => /Already acknowledged|Far away|Closed long ago/.test(t)), 'acknowledged, far-off and closed ones are not risks');
  assert.equal(all.find((r) => r.kind === 'COMPLIANCE' && /PL-1204/.test(r.title))!.severity, 'HIGH', 'a week or less is urgent');
  assert.equal(all.find((r) => r.kind === 'COMPLIANCE' && /registration/.test(r.title))!.severity, 'MEDIUM');
  // who sees them
  const keeper = { perms: ['inventory.view'] };
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}, keeper))).filter((r) => r.kind === 'COMPLIANCE' || r.kind === 'SECURITY').length, 0);
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}, { perms: ['compliance.registers.view'] }))).map((r) => r.kind).join(), 'COMPLIANCE,COMPLIANCE');
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}, { perms: ['identity.security.manage'] }))).map((r) => r.kind).join(), 'SECURITY');
  // a person without those permissions sees them named as not scanned
  const noteOnly = await run(w.ctx, async (tx) => {
    const { scanBranch } = await import('../../apps/api/src/ai-scan.ts');
    return scanBranch(tx, { perms: ['inventory.view'], scope: [], roles: [] }, w.branchId);
  });
  assert.match(noteOnly.digest.notScanned.join(' | '), /compliance alerts \(needs compliance.registers.view\)/);
  assert.match(noteOnly.digest.notScanned.join(' | '), /security incidents \(needs identity.security.manage\)/);
  // a second pass refreshes, never copies
  const again = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(again.ran.find((r) => r.job === 'DAILY_SCAN')!.detail!.created, 0);
});

test('a drifting forecast is raised, announced, and gets a stored champion-challenger comparison; nothing is switched', async () => {
  const w = await seedWorld(db, { code: 'jb8' });
  // 36 weeks at 3 a day, then the last 4 weeks at 12 a day: the baseline lags and its recent error is far worse
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', CASE WHEN i < 28 THEN -12 ELSE -3 END, 100, 'sale', ${TODAY} - i FROM generate_series(0, 40 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  await a(`UPDATE inventory.stock_balance SET on_hand = 5000, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  const pass = await run(system(w), (tx) => runAiPass(tx));
  const d = pass.ran.find((r) => r.job === 'DRIFT_SCAN')!;
  assert.equal(d.outcome, 'OK', JSON.stringify(d));
  assert.equal(d.detail!.drifting, 1);
  assert.equal(d.detail!.compared, 1);
  assert.equal(d.detail!.notices, 1);
  const risk = (await run(w.ctx, (tx) => listRisks(tx, { kind: 'DRIFT' })))[0]!;
  assert.match(risk.title, /getting less accurate/);
  assert.equal(risk.subjectRef, w.skuId);
  const cmp = (await a(`SELECT subject_ref, decision, created_by FROM ai.model_comparison WHERE tenant_id = $1`, [w.tenantId])).rows;
  assert.equal(cmp.length, 1);
  assert.equal(cmp[0].subject_ref, w.skuId);
  assert.equal(cmp[0].created_by, null, 'made by the system, not a person');
  assert.equal(
    (await a(`SELECT count(*)::int AS n FROM ai.model_promotion WHERE tenant_id = $1`, [w.tenantId])).rows[0].n,
    0,
    'no promotion is proposed or approved by itself',
  );
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'DRIFT'`, [w.tenantId])).rows[0].n, 1);
});

test('domain events go through the outbox in the same transaction, carry ids only, and never the approval token', async () => {
  const w = await seedWorld(db, { code: 'jb9' });
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, 26 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  await a(`UPDATE inventory.stock_balance SET on_hand = 5, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  const { recommendReorder, createReorderRecommendation, approveRecommendation } = await import('#ai');
  const result = recommendReorder({
    history: Array(26).fill(21),
    periodDays: 7,
    onHand: 5,
    reserved: 0,
    onOrder: 0,
    leadTimeDays: 7,
    safetyDays: 3,
    today: '2026-11-11',
  });
  const rec = await run(w.ctx, (tx) =>
    createReorderRecommendation(tx, { skuId: w.skuId, branchId: w.branchId, leadTimeDays: 7, safetyDays: 3, neededBy: null, evidence: [] }, result),
  );
  const ap = await run(w.ctx, (tx) => approveRecommendation(tx, 'e'.repeat(40), rec.id, { payloadHash: rec.payloadHash }, [], Date.now()));
  const ev = async (type: string) =>
    (await a(`SELECT payload, aggregate_type FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = $2`, [w.tenantId, type])).rows;
  const created = await ev('RecommendationCreated');
  assert.equal(created.length, 1);
  assert.equal(created[0].payload.recommendationId, rec.id);
  assert.equal(created[0].aggregate_type, 'ai.recommendation');
  const granted = await ev('ApprovalGranted');
  assert.equal(granted.length, 1);
  assert.equal(granted[0].payload.payloadHash, rec.payloadHash);
  assert.equal(JSON.stringify(granted).includes(ap.token), false, 'the approval token never travels in an event');
  assert.equal(JSON.stringify(created).includes('quantity'), false, 'the proposal itself is not copied into the event');
  // a rolled-back change leaves no event
  await assert.rejects(
    run(w.ctx, async (tx) => {
      await raiseRisks(tx, [
        { kind: 'DRIFT', severity: 'MEDIUM', subjectRef: w.skuId, branchId: w.branchId, title: 'Forecast drifting', detail: {}, dedupeKey: 'DRIFT:x' },
      ]);
      throw new Error('undo');
    }),
    /undo/,
  );
  assert.equal((await ev('DriftDetected')).length, 0);
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [
      { kind: 'DRIFT', severity: 'MEDIUM', subjectRef: w.skuId, branchId: w.branchId, title: 'Forecast drifting', detail: {}, dedupeKey: 'DRIFT:x' },
    ]),
  );
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [
      { kind: 'DRIFT', severity: 'MEDIUM', subjectRef: w.skuId, branchId: w.branchId, title: 'Forecast drifting', detail: {}, dedupeKey: 'DRIFT:x' },
    ]),
  );
  assert.equal((await ev('DriftDetected')).length, 1, 'a refresh of the same finding is not a new event');
  assert.equal((await ev('RiskSignalRaised')).length, 1);
  assert.equal((await ev('DriftDetected'))[0].payload.skuId, w.skuId);
});

test('a closed case is reopened only by a different person with a reason; the earlier reason stays in the timeline; a returning problem that is already open blocks it', async () => {
  const { reopenRisk, addRiskNote: note } = await import('#ai');
  const w = await seedWorld(db, { code: 'jb10' });
  const closer = as(w, uuidv7());
  const other = as(w, uuidv7());
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [{ kind: 'STOCKOUT', severity: 'HIGH', subjectRef: 's1', branchId: null, title: 'Urea may run out', detail: {}, dedupeKey: 'STOCKOUT:s1' }]),
  );
  const id = (await run(w.ctx, (tx) => listRisks(tx, {})))[0]!.id;
  await refused(
    run(closer, (tx) => reopenRisk(tx, id, { note: 'because' })),
    'INVALID_TRANSITION',
  ); // still open
  await run(closer, (tx) => setRiskStatus(tx, id, { status: 'RESOLVED', note: 'PO raised' }));
  await refused(
    run(closer, (tx) => reopenRisk(tx, id, { note: 'it is back' })),
    'APPROVAL_SAME_PERSON',
  );
  await refused(
    run(other, (tx) => reopenRisk(tx, id, { note: 'x' })),
    'VALIDATION_FAILED',
  );
  const re = await run(other, (tx) => reopenRisk(tx, id, { note: 'the supplier cancelled the order' }));
  assert.equal(re.status, 'OPEN');
  assert.equal(re.resolutionNote, null);
  assert.equal(re.assignee, null);
  const c = await run(w.ctx, (tx) => getRisk(tx, id));
  assert.match(c.notes.at(-1)!.note, /^Reopened: the supplier cancelled the order \(it was resolved: PO raised\)$/);
  assert.equal(c.notes.at(-1)!.actorId, other.actorId);
  assert.equal((await a(`SELECT reopened_count FROM ai.risk_signal WHERE id = $1`, [id])).rows[0].reopened_count, 1);
  // it can be worked and closed again, and then the OTHER person is the one who may not reopen it
  await run(other, (tx) => note(tx, id, 'chasing the supplier'));
  await run(other, (tx) => setRiskStatus(tx, id, { status: 'DISMISSED', note: 'bought elsewhere' }));
  await refused(
    run(other, (tx) => reopenRisk(tx, id, { note: 'again' })),
    'APPROVAL_SAME_PERSON',
  );
  // the problem comes back as a NEW case while the old one is closed: reopening the old one would make two open cases under one key
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [{ kind: 'STOCKOUT', severity: 'HIGH', subjectRef: 's1', branchId: null, title: 'Urea may run out', detail: {}, dedupeKey: 'STOCKOUT:s1' }]),
  );
  await refused(
    run(closer, (tx) => reopenRisk(tx, id, { note: 'old case again' })),
    'ALREADY_OPEN',
  );
  const other2 = await seedWorld(db, { code: 'jb10b' });
  await refused(
    run(as(other2, uuidv7()), (tx) => reopenRisk(tx, id, { note: 'not mine' })),
    'NOT_FOUND',
  );
});
