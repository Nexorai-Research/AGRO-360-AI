import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner } from '#identity';
import {
  createFinancialYear,
  deleteFinancialYear,
  editFinancialYear,
  listFinancialYears,
  listPeriods,
  listSeries,
  lockFinancialYear,
  orgProvisioner,
} from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

// UC-040: a financial year nothing has been booked in can have its dates changed and can be removed (migration 0083); anything else stays immutable.
let db: TestDb;
const registry = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
let n = 0;
const ctx = (t: { id: string }) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'fy-edit-test' });
const run = <R>(t: { id: string }, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);
const fieldErr = (p: Promise<unknown>, field: string) =>
  assert.rejects(
    p,
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED' && JSON.stringify(e.details).includes(`"field":"${field}"`),
    `validation error on ${field}`,
  );
const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

async function franchise(): Promise<{ id: string }> {
  const plan = await publishedPlan(db, `FYE${++n}`, fullEntitlements({ 'limit.branches': 5 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  return { id: r.created.tenantId };
}

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('a future year can be re-dated (months and series rebuilt) and removed; a started, used or locked year cannot; direct SQL is still refused', async () => {
  const t = await franchise();
  const [current] = await run(t, (x) => listFinancialYears(x));
  assert.equal(current!.inUse, false);
  assert.equal(current!.future, false);

  const next = await run(t, (x) => createFinancialYear(x, { startDate: addDays(current!.endDate, 1) }));
  assert.equal(next.future, true);
  assert.equal(next.inUse, false);

  // the start must stay the day after the previous year; the end may move (nothing follows this year)
  await fieldErr(
    run(t, (x) => editFinancialYear(x, next.id, { startDate: addDays(next.startDate, 3), endDate: next.endDate })),
    'startDate',
  );
  await fieldErr(
    run(t, (x) => editFinancialYear(x, next.id, { startDate: next.startDate, endDate: addDays(next.startDate, -2) })),
    'endDate',
  );
  const shorter = addDays(next.endDate, -40);
  const edited = await run(t, (x) => editFinancialYear(x, next.id, { startDate: next.startDate, endDate: shorter }));
  assert.equal(edited.endDate, shorter);
  const periods = await run(t, (x) => listPeriods(x, next.id));
  assert.equal(periods.at(-1)!.endDate, shorter, 'the months were rebuilt for the new dates');
  assert.equal(periods[0]!.startDate, next.startDate);

  // an earlier year cannot move its end away from the day before the next year starts (no gap, no overlap)
  await fieldErr(
    run(t, (x) => editFinancialYear(x, current!.id, { startDate: current!.startDate, endDate: addDays(current!.endDate, -5) })),
    'endDate',
  );

  // direct SQL, without the controlled path, is still refused
  await assert.rejects(db.admin.query(`DELETE FROM org.financial_year WHERE id = $1`, [next.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`UPDATE org.financial_year SET end_date = end_date - 1 WHERE id = $1`, [next.id]), /IMMUTABLE_RECORD/);

  // removing needs a reason, a year that has not started, and the last year
  await fieldErr(
    run(t, (x) => deleteFinancialYear(x, next.id, {})),
    'reason',
  );
  await codeOf(
    run(t, (x) => deleteFinancialYear(x, current!.id, { reason: 'created by mistake' })),
    'INVALID_STATE',
  );

  // a number issued from the year's series makes it used: no edit, no delete
  await db.admin.query(`UPDATE org.document_series SET next_no = 4 WHERE tenant_id = $1 AND fy = $2 AND doc_type = 'TAX_INVOICE'`, [t.id, edited.label]);
  assert.equal((await run(t, (x) => listFinancialYears(x))).find((f) => f.id === next.id)!.inUse, true);
  await codeOf(
    run(t, (x) => editFinancialYear(x, next.id, { startDate: next.startDate, endDate: addDays(shorter, -3) })),
    'FY_IN_USE',
  );
  await codeOf(
    run(t, (x) => deleteFinancialYear(x, next.id, { reason: 'created by mistake' })),
    'FY_IN_USE',
  );
  await db.admin.query(`UPDATE org.document_series SET next_no = 1 WHERE tenant_id = $1 AND fy = $2`, [t.id, edited.label]);

  const seriesBefore = await run(t, (x) => listSeries(x, { fy: edited.label }));
  assert.ok(seriesBefore.length > 0);
  await run(t, (x) => deleteFinancialYear(x, next.id, { reason: 'created by mistake' }));
  assert.equal((await run(t, (x) => listFinancialYears(x))).length, 1);
  assert.equal((await run(t, (x) => listSeries(x, { fy: edited.label }))).length, 0, 'its unused number series went with it');

  // a locked year is immutable as before
  const again = await run(t, (x) => createFinancialYear(x, { startDate: addDays(current!.endDate, 1) }));
  await run(t, (x) => lockFinancialYear(x, again.id, { reason: 'closing this year for the test' }));
  await codeOf(
    run(t, (x) => editFinancialYear(x, again.id, { startDate: again.startDate, endDate: addDays(again.endDate, -1) })),
    'INVALID_STATE',
  );
  await codeOf(
    run(t, (x) => deleteFinancialYear(x, again.id, { reason: 'created by mistake' })),
    'INVALID_STATE',
  );
});
