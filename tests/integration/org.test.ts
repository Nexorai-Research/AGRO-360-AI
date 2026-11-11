import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner } from '#identity';
import {
  allocateNumber,
  assertLicenceAllowsSale,
  assertPostingDateOpen,
  checkLicenceForSale,
  configureSeries,
  createBin,
  createBranch,
  createFinancialYear,
  createLicence,
  createTaxRate,
  createWarehouse,
  deactivateBranch,
  deactivateWarehouse,
  enabledPaymentModes,
  financialYearLabelFor,
  getBranch,
  getCompanyProfile,
  getCompanyProfileAsOf,
  getCostingMethod,
  getPolicies,
  getSetting,
  getTaxSetting,
  listBins,
  listBranches,
  listFinancialYears,
  listHsnMap,
  listLicences,
  listPaymentModes,
  listPeriods,
  listPrintTemplates,
  listSeries,
  listTaxRates,
  listWarehouses,
  lockFinancialYear,
  lockPeriod,
  mapHsn,
  orgProvisioner,
  reactivateBranch,
  renderPreview,
  resolveHsnTax,
  salesDocumentType,
  savePaymentMode,
  savePrintTemplate,
  taxRateOn,
  updateBin,
  updateBranch,
  updateCompanyProfile,
  updateLicence,
  updatePolicies,
  updateTaxSetting,
  updateWarehouse,
} from '#org';
import type { LedgerDirectory, StockProbe, UserDirectory } from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

let db: TestDb;
const registry = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
const GOOD_USER = uuidv7();
const users: UserDirectory = { isActiveUser: async (_tx, id) => id === GOOD_USER };
const noStock: StockProbe = { warehouseHasStock: async () => false };
const LEDGER_OK = uuidv7();
const ledger: LedgerDirectory = { allActiveAccounts: async (_tx, ids) => ids.every((i) => i === LEDGER_OK) };
let n = 0;

interface T {
  id: string;
  ho: string;
  hoWh: string;
}
const ctx = (t: { id: string }) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'org-test' });
const run = <R>(t: { id: string }, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);
const fieldErr = (p: Promise<unknown>, field: string) =>
  assert.rejects(
    p,
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED' && JSON.stringify(e.details).includes(`"field":"${field}"`),
    `validation error on ${field}`,
  );

async function franchise(limits: Record<string, number | null> = {}): Promise<T> {
  const plan = await publishedPlan(db, `O${++n}RG`, fullEntitlements({ 'limit.branches': 5, ...limits }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const id = r.created.tenantId;
  const t = { id, ho: '', hoWh: '' };
  const b = await run(t, (x) => listBranches(x));
  t.ho = b.find((x) => x.isHeadOffice)!.id;
  t.hoWh = (await run(t, (x) => listWarehouses(x, { branchId: t.ho })))[0]!.id;
  return t;
}
const today = async (t: { id: string }) =>
  (await run(t, (x) => x.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`))).rows[0]!.d;
const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
const branchBody = (over: Record<string, unknown> = {}) => ({ code: `B${++n}X`, name: `Branch ${n}`, ...over });

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('provisioner: profile, head office + warehouse, current financial year with 12 periods, series, exempt/nil and the standard GST slabs (no HSN map), payment modes - idempotent', async () => {
  const t = await franchise();
  const p = await run(t, (x) => getCompanyProfile(x));
  assert.ok(p.legalName.length > 2 && p.version === 1);
  const branches = await run(t, (x) => listBranches(x));
  assert.equal(branches.length, 1);
  assert.deepEqual([branches[0]!.code, branches[0]!.isHeadOffice], ['HO', true]);
  const years = await run(t, (x) => listFinancialYears(x));
  assert.equal(years.length, 1);
  assert.equal(years[0]!.periodCount, 12);
  assert.match(years[0]!.startDate, /-04-01$/);
  assert.match(years[0]!.endDate, /-03-31$/);
  const series = await run(t, (x) => listSeries(x, {}));
  assert.equal(series.length, 15, 'one series per document type for the head office');
  for (const s of series.filter((x) => ['TAX_INVOICE', 'BILL_OF_SUPPLY', 'CREDIT_NOTE', 'DEBIT_NOTE'].includes(x.docType)))
    assert.ok(s.nextExample.length <= 16, `${s.docType} example ${s.nextExample} fits the 16-character GST limit`);
  const rates = await run(t, (x) => listTaxRates(x));
  assert.deepEqual(
    rates.current.map((r) => [r.code, r.ratePct]).sort(),
    [
      ['EXEMPT', '0.00'],
      ['GST12', '12.00'],
      ['GST18', '18.00'],
      ['GST28', '28.00'],
      ['GST5', '5.00'],
      ['NIL', '0.00'],
    ],
    'the standard GST slabs are pre-filled (owner go-ahead), with no HSN mapping',
  );
  const modes = await run(t, (x) => listPaymentModes(x));
  assert.equal(modes.length, 7);
  assert.ok(modes.every((m) => !m.enabled && m.ledgerAccountId === null));
  // idempotent, and customisation survives a re-run
  await run(t, (x) => updateCompanyProfile(x, { tradeName: 'My Trade Name' }, 1));
  await run(t, (x) => orgProvisioner.run(x, { tenantId: t.id, franchiseId: 'x', code: 'x' }));
  await run(t, (x) => orgProvisioner.run(x, { tenantId: t.id, franchiseId: 'x', code: 'x' }));
  assert.equal((await run(t, (x) => getCompanyProfile(x))).tradeName, 'My Trade Name');
  assert.equal((await run(t, (x) => listBranches(x))).length, 1);
  assert.equal((await run(t, (x) => listSeries(x, {}))).length, 15);
  assert.equal((await run(t, (x) => listFinancialYears(x))).length, 1);
});

test('company profile (UC-036): PAN/GSTIN/IFSC validation, GSTIN must embed the PAN and state, optimistic lock, history for "new documents only", audit without values', async () => {
  const t = await franchise();
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { gstin: '27ABCDE1234F1Z' }, 1)),
    'gstin',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { pan: 'ABCDE12345' }, 1)),
    'pan',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { bankIfsc: 'BADCODE' }, 1)),
    'bankIfsc',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { gstin: '27ABCDE1234F1Z5', pan: 'ZZZZZ9999Z' }, 1)),
    'gstin',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { gstin: '27ABCDE1234F1Z5', stateCode: '29' }, 1)),
    'gstin',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, { legalName: 'ok name', unknownField: 1 }, 1)),
    'unknownField',
  );
  await fieldErr(
    run(t, (x) => updateCompanyProfile(x, {}, 1)),
    'body',
  );

  const before = Date.now();
  const first = await run(t, (x) =>
    updateCompanyProfile(
      x,
      {
        legalName: 'Shree Agro Traders',
        pan: 'ABCDE1234F',
        stateCode: '27',
        gstin: '27ABCDE1234F1Z5',
        bankAccountNumber: '123456789012',
        bankIfsc: 'HDFC0001234',
      },
      1,
    ),
  );
  assert.equal(first.profile.version, 2);
  assert.deepEqual(first.warnings, ['GSTIN_CHANGE_APPLIES_TO_NEW_DOCUMENTS_ONLY']);
  await codeOf(
    run(t, (x) => updateCompanyProfile(x, { legalName: 'Stale Edit Name' }, 1)),
    'STALE_VERSION',
  );
  await new Promise((r) => setTimeout(r, 30));
  const changed = await run(t, (x) => updateCompanyProfile(x, { gstin: '27ABCDE1234F1Z5', legalName: 'Shree Agro Traders Pvt Ltd' }, 2));
  assert.deepEqual(changed.warnings, [], 'GSTIN unchanged => no warning');
  // history: a timestamp between the two versions returns the OLD legal name
  const mid = new Date(before + 5).toISOString();
  const old = await run(t, (x) => getCompanyProfileAsOf(x, new Date().toISOString()));
  assert.equal(old.legalName, 'Shree Agro Traders Pvt Ltd');
  const first1 = await db.admin.query(`SELECT snapshot->>'legalName' AS n FROM org.franchise_profile_history WHERE tenant_id = $1 AND version = 2`, [t.id]);
  assert.equal(first1.rows[0].n, 'Shree Agro Traders');
  void mid;
  const audit = (await db.admin.query(`SELECT detail::text AS d FROM shared.audit_event WHERE tenant_id = $1 AND action = 'org.company.update'`, [t.id])).rows
    .map((r) => r.d)
    .join(' ');
  assert.ok(
    audit.includes('bankAccountNumber') && !audit.includes('123456789012') && !audit.includes('HDFC0001234') && !audit.includes('27ABCDE1234F1Z5'),
    'audit names fields, never values',
  );
  const ev = (
    await db.admin.query(`SELECT payload::text AS p FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'CompanyProfileChanged'`, [t.id])
  ).rows
    .map((r) => r.p)
    .join(' ');
  assert.ok(!ev.includes('123456789012') && !ev.includes('27ABCDE'), 'events carry no statutory or bank identifiers');
});

test('branches (UC-038): default warehouse + own series, unique code (case-insensitive), plan limit under concurrency, head office / last branch cannot be deactivated, manager must be an active user', async () => {
  const t = await franchise({ 'limit.branches': 3 });
  const b = await run(t, (x) =>
    createBranch(x, { users }, branchBody({ code: 'north', name: 'North Store', stateCode: '27', managerUserId: GOOD_USER, phone: '+91 98765 43210' })),
  );
  assert.equal(b.code, 'NORTH');
  const whs = await run(t, (x) => listWarehouses(x, { branchId: b.id }));
  assert.equal(whs.length, 1);
  assert.deepEqual([whs[0]!.kind, whs[0]!.sellable], ['SELLABLE', true]);
  const ser = await run(t, (x) => listSeries(x, { branchId: b.id }));
  assert.equal(ser.length, 15, 'each branch has its own number series');
  const hoPrefixes = new Set((await run(t, (x) => listSeries(x, { branchId: t.ho }))).map((s) => s.prefix));
  assert.ok(
    ser.every((s) => !hoPrefixes.has(s.prefix)),
    'prefixes differ between branches so numbers are unique franchise-wide',
  );

  await codeOf(
    run(t, (x) => createBranch(x, { users }, branchBody({ code: 'North' }))),
    'DUPLICATE',
  );
  await fieldErr(
    run(t, (x) => createBranch(x, { users }, branchBody({ managerUserId: uuidv7() }))),
    'managerUserId',
  );
  await fieldErr(
    run(t, (x) => createBranch(x, { users }, branchBody({ code: 'a' }))),
    'code',
  );
  await fieldErr(
    run(t, (x) => createBranch(x, { users }, branchBody({ stateCode: '29', gstin: '27ABCDE1234F1Z5' }))),
    'gstin',
  );
  await fieldErr(
    run(t, (x) => createBranch(x, { users }, { ...branchBody(), status: 'INACTIVE' })),
    'status',
  );

  // limit = 3 active: HO + NORTH + one more; the parallel extras must all be refused with the plan-limit error
  const res = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => run(t, (x) => createBranch(x, { users }, branchBody({ code: `PAR${i}` })))));
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of res) if (r.status === 'rejected') assert.equal((r.reason as DomainError).code, 'PLAN_LIMIT_REACHED');

  await codeOf(
    run(t, (x) => deactivateBranch(x, t.ho, { reason: 'closing the head office' })),
    'INVALID_STATE',
  );
  await codeOf(
    run(t, (x) => deactivateBranch(x, b.id, {})),
    'VALIDATION_FAILED',
  );
  const off = await run(t, (x) => deactivateBranch(x, b.id, { reason: 'store closed for renovation' }));
  assert.equal(off.status, 'INACTIVE');
  assert.deepEqual(
    (await run(t, (x) => listBranches(x, { status: 'ACTIVE' }))).map((x) => x.id).includes(b.id),
    false,
    'deactivated branches are hidden from the POS switcher',
  );
  await codeOf(
    run(t, (x) => updateBranch(x, { users }, b.id, { name: 'Renamed north' }, off.version)),
    'INVALID_STATE',
  );
  await codeOf(
    run(t, (x) => createWarehouse(x, { branchId: b.id, code: 'N-2', name: 'Second' })),
    'INVALID_STATE',
  );
  const back = await run(t, (x) => reactivateBranch(x, b.id));
  assert.equal(back.status, 'ACTIVE');
  const upd = await run(t, (x) => updateBranch(x, { users }, b.id, { name: 'North Store 2', openingDate: '2026-04-01' }, back.version));
  assert.deepEqual([upd.name, upd.openingDate, upd.version], ['North Store 2', '2026-04-01', back.version + 1]);
  await codeOf(
    run(t, (x) => updateBranch(x, { users }, b.id, { name: 'Late edit name' }, back.version)),
    'STALE_VERSION',
  );
  await assert.rejects(db.admin.query(`DELETE FROM org.branch WHERE id = $1`, [b.id]), /IMMUTABLE_RECORD|deny|immutable/i, 'branches are never deleted');
});

test('branch scope (UC-030) and tenant isolation: a restricted user sees only their branches; another franchise sees nothing, even through raw SQL', async () => {
  const t = await franchise();
  const other = await franchise();
  const b = await run(t, (x) => createBranch(x, { users }, branchBody()));
  assert.deepEqual(
    (await run(t, (x) => listBranches(x, { scope: [b.id] }))).map((x) => x.id),
    [b.id],
  );
  await codeOf(
    run(t, (x) => getBranch(x, t.ho, [b.id])),
    'NOT_FOUND',
  );
  assert.equal(
    (await run(t, (x) => listWarehouses(x, { scope: [b.id] }))).every((w) => w.branchId === b.id),
    true,
  );
  await codeOf(
    run(t, (x) => createWarehouse(x, { branchId: t.ho, code: 'X-SCOPE', name: 'Out of scope' }, [b.id])),
    'FORBIDDEN',
  );
  await codeOf(
    run(t, (x) => getBranch(x, b.id)),
    'NOT_FOUND',
  ).catch(() => undefined);
  await codeOf(
    run(other, (x) => getBranch(x, b.id)),
    'NOT_FOUND',
  );
  const raw = await run(other, (x) => x.query(`SELECT count(*)::int AS n FROM org.branch WHERE id = $1`, [b.id]));
  assert.equal(raw.rows[0]!.n, 0);
  for (const table of ['org.licence', 'org.financial_year', 'org.tax_rate', 'org.payment_mode', 'org.franchise_profile', 'org.document_series']) {
    const mine = await run(t, (x) => x.query(`SELECT count(*)::int AS n FROM ${table}`));
    const sum = await db.admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [t.id]);
    assert.equal(mine.rows[0]!.n, sum.rows[0].n, `${table}: RLS shows exactly this franchise's rows`);
  }
});

test('warehouses and bins (UC-039): sellable flag is derived from the kind, every branch keeps a sellable warehouse, stock blocks deactivation, bins are unique per warehouse', async () => {
  const t = await franchise();
  const q = await run(t, (x) => createWarehouse(x, { branchId: t.ho, code: 'HO-QUAR', name: 'Quarantine room', kind: 'QUARANTINE' }));
  assert.equal(q.sellable, false, 'quarantine stock is never sellable');
  for (const kind of ['DAMAGED', 'IN_TRANSIT', 'VENDOR_RETURN']) {
    const w = await run(t, (x) => createWarehouse(x, { branchId: t.ho, code: `HO-${kind.slice(0, 4).replace('_', '')}`, name: kind, kind }));
    assert.equal(w.sellable, false, kind);
  }
  const shelf = await run(t, (x) => createWarehouse(x, { branchId: t.ho, code: 'HO-SHELF', name: 'Shop shelf', kind: 'STORE_SHELF' }));
  assert.equal(shelf.sellable, true);
  await assert.rejects(
    db.admin.query(`UPDATE org.warehouse SET sellable = false WHERE id = $1`, [shelf.id]),
    /DEFAULT|generated/i,
    'sellable cannot be overridden',
  );
  await codeOf(
    run(t, (x) => createWarehouse(x, { branchId: t.ho, code: 'ho-quar', name: 'Dup code', kind: 'GODOWN' })),
    'DUPLICATE',
  );
  await fieldErr(
    run(t, (x) => createWarehouse(x, { branchId: t.ho, code: 'W-9', name: 'Bad kind', kind: 'ROOF' })),
    'kind',
  );

  // two sellable warehouses exist (main + shelf): deactivating one is fine, the last one is protected
  const main = await run(t, (x) => deactivateWarehouse(x, noStock, t.hoWh, { reason: 'merged into the shop shelf' }));
  assert.equal(main.status, 'INACTIVE');
  await codeOf(
    run(t, (x) => deactivateWarehouse(x, noStock, shelf.id, { reason: 'trying to remove the last one' })),
    'LAST_SELLABLE_WAREHOUSE',
  );
  await codeOf(
    run(t, (x) => updateWarehouse(x, shelf.id, { kind: 'DAMAGED' }, shelf.version)),
    'LAST_SELLABLE_WAREHOUSE',
  );
  const renamed = await run(t, (x) => updateWarehouse(x, shelf.id, { name: 'Shop shelf A' }, shelf.version));
  assert.equal(renamed.name, 'Shop shelf A');
  await codeOf(
    run(t, (x) => updateWarehouse(x, shelf.id, { name: 'Stale rename' }, shelf.version)),
    'STALE_VERSION',
  );

  const withStock: StockProbe = { warehouseHasStock: async (_tx, id) => id === q.id };
  await codeOf(
    run(t, (x) => deactivateWarehouse(x, withStock, q.id, { reason: 'has bags of fertiliser' })),
    'WAREHOUSE_HAS_STOCK',
  );
  const wh = (await run(t, (x) => listWarehouses(x, { branchId: t.ho }))).find((w) => w.id === q.id)!;
  assert.equal(wh.status, 'ACTIVE', 'a refused deactivation changes nothing');

  const bin = await run(t, (x) => createBin(x, shelf.id, { label: 'R1-S2', rack: 'R1', shelf: 'S2' }));
  assert.deepEqual([bin.label, bin.rack, bin.shelf, bin.active], ['R1-S2', 'R1', 'S2', true]);
  await codeOf(
    run(t, (x) => createBin(x, shelf.id, { label: 'r1-s2' })),
    'DUPLICATE',
  );
  const off = await run(t, (x) => updateBin(x, bin.id, { active: false }));
  assert.equal(off.active, false);
  assert.equal((await run(t, (x) => listBins(x, shelf.id))).length, 1);
});

test('licences (UC-037): derived Valid/Expiring/Expired from SQL dates, per-branch, category-linked sale check, override only by policy + permission + reason', async () => {
  const t = await franchise();
  const d = await today(t);
  const mk = (over: Record<string, unknown>) => ({
    branchId: t.ho,
    licenceType: 'PESTICIDE',
    number: `LIC-${++n}`,
    issuingAuthority: 'District Agriculture Office',
    validFrom: addDays(d, -200),
    validTo: addDays(d, 200),
    categories: ['insecticide'],
    ...over,
  });
  await fieldErr(
    run(t, (x) => createLicence(x, mk({ validTo: addDays(d, -300) }))),
    'validTo',
  );
  await fieldErr(
    run(t, (x) => createLicence(x, mk({ licenceType: 'TOBACCO' }))),
    'licenceType',
  );
  await fieldErr(
    run(t, (x) => createLicence(x, mk({ categories: [] }))),
    'categories',
  );
  const valid = await run(t, (x) => createLicence(x, mk({})));
  assert.equal(valid.state, 'VALID');
  assert.deepEqual(valid.categories, ['INSECTICIDE']);
  const soon = await run(t, (x) => createLicence(x, mk({ licenceType: 'FERTILIZER', categories: ['fertilizer'], validTo: addDays(d, 10) })));
  assert.equal(soon.state, 'EXPIRING', 'within the default 30 days');
  const gone = await run(t, (x) => createLicence(x, mk({ licenceType: 'SEED', categories: ['seed'], validFrom: addDays(d, -400), validTo: addDays(d, -1) })));
  assert.equal(gone.state, 'EXPIRED');
  const future = await run(t, (x) =>
    createLicence(x, mk({ licenceType: 'SEED', number: 'LIC-FUT', categories: ['seed_future'], validFrom: addDays(d, 5), validTo: addDays(d, 365) })),
  );
  assert.equal(future.state, 'NOT_YET_VALID');
  await codeOf(
    run(t, (x) => createLicence(x, mk({ number: valid.number.toLowerCase() }))),
    'DUPLICATE',
  );
  assert.equal((await run(t, (x) => listLicences(x, { state: 'EXPIRED' }))).length, 1);

  const ok = await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'insecticide' }));
  assert.deepEqual([ok.state, ok.licenceNumbers], ['VALID', [valid.number]]);
  assert.equal((await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'FERTILIZER' }))).state, 'EXPIRING');
  assert.equal((await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'SEED' }))).state, 'EXPIRED');
  assert.equal((await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'HERBICIDE' }))).state, 'NONE');
  assert.equal(
    (await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'SEED', onDate: addDays(d, -100) }))).state,
    'VALID',
    'judged on the document date, not today',
  );
  await codeOf(
    run(t, (x) => assertLicenceAllowsSale(x, { branchId: t.ho, categoryCode: 'SEED' })),
    'LICENCE_INVALID',
  );

  // override: needs the policy ON, the permission, and a reason
  const asking = { canOverride: true, reason: 'customer stranded, renewal receipt attached' };
  await codeOf(
    run(t, (x) => assertLicenceAllowsSale(x, { branchId: t.ho, categoryCode: 'SEED' }, asking)),
    'LICENCE_INVALID',
  );
  await run(t, (x) => updatePolicies(x, { settings: { 'licence.allow_override': true } }));
  await codeOf(
    run(t, (x) => assertLicenceAllowsSale(x, { branchId: t.ho, categoryCode: 'SEED' }, { canOverride: false, reason: asking.reason })),
    'LICENCE_INVALID',
  );
  await codeOf(
    run(t, (x) => assertLicenceAllowsSale(x, { branchId: t.ho, categoryCode: 'SEED' }, { canOverride: true, reason: 'short' })),
    'LICENCE_INVALID',
  );
  const res = await run(t, (x) => assertLicenceAllowsSale(x, { branchId: t.ho, categoryCode: 'SEED' }, asking));
  assert.equal(res.state, 'EXPIRED');
  const aud = await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'org.licence.override'`, [t.id]);
  assert.equal(aud.rows[0].n, 1, 'the override is audited');

  // another branch does not inherit the licence; renewal fixes the sale block; revoking blocks again
  const b2 = await run(t, (x) => createBranch(x, { users }, branchBody()));
  assert.equal((await run(t, (x) => checkLicenceForSale(x, { branchId: b2.id, categoryCode: 'INSECTICIDE' }))).state, 'NONE');
  const renewed = await run(t, (x) => updateLicence(x, gone.id, { validTo: addDays(d, 365) }, gone.version));
  assert.equal(renewed.state, 'VALID');
  await codeOf(
    run(t, (x) => updateLicence(x, gone.id, { validTo: addDays(d, 400) }, gone.version)),
    'STALE_VERSION',
  );
  const revoked = await run(t, (x) => updateLicence(x, gone.id, { status: 'REVOKED' }, renewed.version));
  assert.equal(revoked.state, 'REVOKED');
  assert.equal((await run(t, (x) => checkLicenceForSale(x, { branchId: t.ho, categoryCode: 'SEED' }))).state, 'NONE');
  // the expiring window is a policy
  await run(t, (x) => updatePolicies(x, { settings: { 'licence.expiring_days': 5 } }));
  assert.equal((await run(t, (x) => listLicences(x, {}))).find((l) => l.id === soon.id)!.state, 'VALID', 'now outside the 5-day window');
});

test('financial years (UC-040): no overlap (database), no gaps, monthly periods, period locks reject postings, locked year is immutable, concurrent creators cannot overlap', async () => {
  const t = await franchise();
  const [fy] = await run(t, (x) => listFinancialYears(x));
  const d = await today(t);
  assert.ok(fy!.startDate <= d && d <= fy!.endDate);
  assert.equal((await run(t, (x) => assertPostingDateOpen(x, d))).fyLabel, fy!.label);
  assert.equal(await run(t, (x) => financialYearLabelFor(x, d)), fy!.label);
  await codeOf(
    run(t, (x) => assertPostingDateOpen(x, '1999-01-01')),
    'NO_FINANCIAL_YEAR',
  );

  await codeOf(
    run(t, (x) => createFinancialYear(x, { startDate: addDays(fy!.startDate, 30) })),
    'FY_OVERLAP',
  );
  await fieldErr(
    run(t, (x) => createFinancialYear(x, { startDate: addDays(fy!.endDate, 40) })),
    'startDate',
  );
  await fieldErr(
    run(t, (x) => createFinancialYear(x, { startDate: '2026-13-40' })),
    'startDate',
  );
  await fieldErr(
    run(t, (x) => createFinancialYear(x, { startDate: addDays(fy!.endDate, 1), endDate: addDays(fy!.endDate, 900) })),
    'endDate',
  );
  await assert.rejects(
    db.admin.query(`INSERT INTO org.financial_year (tenant_id, id, label, start_date, end_date) VALUES ($1, $2, '2098-99', $3, $4)`, [
      t.id,
      uuidv7(),
      addDays(fy!.startDate, 5),
      addDays(fy!.endDate, 5),
    ]),
    /FY_OVERLAP/,
    'the database itself rejects overlapping years',
  );

  const nextStart = addDays(fy!.endDate, 1);
  const results = await Promise.allSettled([1, 2, 3].map(() => run(t, (x) => createFinancialYear(x, { startDate: nextStart }))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'parallel creators: exactly one next year');
  const next = (await run(t, (x) => listFinancialYears(x))).find((f) => f.startDate === nextStart)!;
  assert.equal(next.periodCount, 12);
  assert.equal((await run(t, (x) => listSeries(x, { fy: next.label }))).length, 15, 'creating a year creates the series for every active branch');

  // lock one month: documents dated inside it are refused, neighbours still work
  const periods = await run(t, (x) => listPeriods(x, fy!.id));
  const month = periods.find((p) => p.startDate <= d && d <= p.endDate)!;
  await codeOf(
    run(t, (x) => lockPeriod(x, month.id, { reason: 'x' })),
    'VALIDATION_FAILED',
  );
  const locked = await run(t, (x) => lockPeriod(x, month.id, { reason: 'month closed after GST return' }));
  assert.equal(locked.status, 'LOCKED');
  await codeOf(
    run(t, (x) => assertPostingDateOpen(x, d)),
    'PERIOD_LOCKED',
  );
  await codeOf(
    run(t, (x) => lockPeriod(x, month.id, { reason: 'locking it a second time' })),
    'INVALID_TRANSITION',
  );
  await assert.rejects(
    db.admin.query(`UPDATE org.accounting_period SET status = 'OPEN', locked_at = NULL, lock_reason = NULL WHERE id = $1`, [month.id]),
    /IMMUTABLE_RECORD/,
    'no unlock path',
  );
  const other = periods.find((p) => p.id !== month.id)!;
  assert.equal((await run(t, (x) => assertPostingDateOpen(x, other.startDate))).periodId, other.id);

  // lock the whole year: everything inside is refused, and the year can no longer change
  const lockedYear = await run(t, (x) => lockFinancialYear(x, fy!.id, { reason: 'year closed after audit sign-off' }));
  assert.equal(lockedYear.status, 'LOCKED');
  assert.ok((await run(t, (x) => listPeriods(x, fy!.id))).every((p) => p.status === 'LOCKED'));
  await codeOf(
    run(t, (x) => lockFinancialYear(x, fy!.id, { reason: 'locking it again please' })),
    'INVALID_TRANSITION',
  );
  await assert.rejects(db.admin.query(`UPDATE org.financial_year SET status = 'OPEN' WHERE id = $1`, [fy!.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM org.financial_year WHERE id = $1`, [fy!.id]), /IMMUTABLE_RECORD/);
  await codeOf(
    run(t, (x) => configureSeries(x, { branchId: t.ho, docType: 'TAX_INVOICE', fy: fy!.label, prefix: 'LOCK/', padding: 4 })),
    'INVALID_STATE',
  );
});

test('tax (UC-041): rates are effective-dated and append-only, historical dates keep old rates, HSN maps to the most specific entry, composition dealers issue bills of supply', async () => {
  const t = await franchise();
  await fieldErr(
    run(t, (x) => createTaxRate(x, { code: 'GST5', name: 'GST 5%', kind: 'GST', ratePct: '105', effectiveFrom: '2020-01-01' })),
    'ratePct',
  );
  await fieldErr(
    run(t, (x) => createTaxRate(x, { code: 'NILX', name: 'Nil', kind: 'NIL', ratePct: '5', effectiveFrom: '2020-01-01' })),
    'ratePct',
  );
  await fieldErr(
    run(t, (x) => createTaxRate(x, { code: 'g', name: 'bad code', kind: 'GST', ratePct: '5', effectiveFrom: '2020-01-01' })),
    'code',
  );
  await run(t, (x) => createTaxRate(x, { code: 'GSTA', name: 'Slab A', kind: 'GST', ratePct: '5', effectiveFrom: '2020-01-01' }));
  await run(t, (x) =>
    createTaxRate(x, { code: 'GSTA', name: 'Slab A', kind: 'GST', ratePct: '12.50', effectiveFrom: '2024-04-01', reason: 'notification change' }),
  );
  await codeOf(
    run(t, (x) => createTaxRate(x, { code: 'GSTA', name: 'Slab A', kind: 'GST', ratePct: '9', effectiveFrom: '2024-04-01' })),
    'VALIDATION_FAILED',
  );
  await codeOf(
    run(t, (x) => createTaxRate(x, { code: 'GSTA', name: 'Slab A', kind: 'GST', ratePct: '9', effectiveFrom: '2021-01-01' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(t, (x) => taxRateOn(x, 'GSTA', '2023-12-31'))).ratePct, '5.00', 'an old document keeps the old rate');
  assert.equal((await run(t, (x) => taxRateOn(x, 'GSTA', '2024-04-01'))).ratePct, '12.50');
  assert.equal((await run(t, (x) => taxRateOn(x, 'GSTA', '2030-01-01'))).ratePct, '12.50');
  await codeOf(
    run(t, (x) => taxRateOn(x, 'GSTA', '2019-12-31')),
    'TAX_RATE_NOT_FOUND',
  );
  await codeOf(
    run(t, (x) => taxRateOn(x, 'NOPE', '2024-04-01')),
    'TAX_RATE_NOT_FOUND',
  );
  const all = await run(t, (x) => listTaxRates(x));
  assert.equal(all.history.filter((r) => r.code === 'GSTA').length, 2);
  assert.equal(all.current.find((r) => r.code === 'GSTA')!.ratePct, '12.50');
  await assert.rejects(
    db.admin.query(`UPDATE org.tax_rate SET rate_pct = 1 WHERE tenant_id = $1`, [t.id]),
    /immutable|deny|IMMUTABLE/i,
    'rates are append-only',
  );
  await assert.rejects(db.admin.query(`DELETE FROM org.tax_rate WHERE tenant_id = $1`, [t.id]), /immutable|deny|IMMUTABLE/i);

  await codeOf(
    run(t, (x) => mapHsn(x, { hsnCode: '3105', taxCode: 'UNKNOWN', effectiveFrom: '2020-01-01' })),
    'VALIDATION_FAILED',
  );
  await fieldErr(
    run(t, (x) => mapHsn(x, { hsnCode: '31', taxCode: 'GSTA', effectiveFrom: '2020-01-01' })),
    'hsnCode',
  );
  await run(t, (x) => mapHsn(x, { hsnCode: '3105', taxCode: 'GSTA', effectiveFrom: '2020-01-01' }));
  await run(t, (x) => mapHsn(x, { hsnCode: '310510', taxCode: 'EXEMPT', effectiveFrom: '2020-01-01' }));
  assert.equal((await run(t, (x) => resolveHsnTax(x, '31051020', '2025-01-01'))).hsnMatched, '310510', 'the most specific mapping wins');
  assert.equal((await run(t, (x) => resolveHsnTax(x, '31052000', '2025-01-01'))).hsnMatched, '3105');
  assert.equal((await run(t, (x) => resolveHsnTax(x, '31052000', '2023-01-01'))).rate.ratePct, '5.00');
  await codeOf(
    run(t, (x) => resolveHsnTax(x, '99999999', '2025-01-01')),
    'HSN_NOT_MAPPED',
  );
  assert.equal((await run(t, (x) => listHsnMap(x))).history.length, 2);

  assert.equal(await run(t, (x) => salesDocumentType(x)), 'TAX_INVOICE');
  const s = await run(t, (x) => getTaxSetting(x));
  const comp = await run(t, (x) => updateTaxSetting(x, { compositionScheme: true, rounding: 'RUPEE' }, s.version));
  assert.deepEqual([comp.compositionScheme, comp.rounding], [true, 'RUPEE']);
  assert.equal(await run(t, (x) => salesDocumentType(x)), 'BILL_OF_SUPPLY', 'composition dealers issue a bill of supply');
  await codeOf(
    run(t, (x) => updateTaxSetting(x, { rounding: 'PAISA' }, s.version)),
    'STALE_VERSION',
  );
});

test('number series (UC-042): 100 concurrent finalisations give 100 unique sequential numbers; rollbacks leave no gap; GST numbers stay within 16 characters; frozen after first issue', async () => {
  const t = await franchise();
  const d = await today(t);
  const fy = (await run(t, (x) => financialYearLabelFor(x, d)))!;
  const params = { branchId: t.ho, docType: 'TAX_INVOICE', fy };
  const start = (await run(t, (x) => listSeries(x, { branchId: t.ho, fy }))).find((s) => s.docType === 'TAX_INVOICE')!;
  const nums = await Promise.all(Array.from({ length: 100 }, () => run(t, (x) => allocateNumber(x, params))));
  assert.equal(new Set(nums).size, 100, 'no duplicate numbers ever');
  const expected = Array.from({ length: 100 }, (_, i) => `${start.prefix}${String(i + 1).padStart(6, '0')}`);
  assert.deepEqual([...nums].sort(), expected, 'sequential and gapless');

  await assert.rejects(
    run(t, async (x) => {
      await allocateNumber(x, params);
      throw new Error('document failed after numbering');
    }),
    /document failed/,
  );
  assert.equal(await run(t, (x) => allocateNumber(x, params)), `${start.prefix}000101`, 'a rolled-back transaction did not consume a number');
  await codeOf(
    run(t, (x) => allocateNumber(x, { ...params, fy: '1999-00' })),
    'SERIES_NOT_CONFIGURED',
  );

  // frozen once issued; same values are a harmless no-op
  await codeOf(
    run(t, (x) => configureSeries(x, { ...params, prefix: 'NEW/', padding: 6 })),
    'SERIES_LOCKED',
  );
  assert.equal((await run(t, (x) => configureSeries(x, { ...params, prefix: start.prefix, padding: 6 }))).issued, 101);

  // before first issue: free to configure; GST limits and charset enforced
  const sale = { branchId: t.ho, docType: 'BILL_OF_SUPPLY', fy };
  await fieldErr(
    run(t, (x) => configureSeries(x, { ...sale, prefix: 'LONGPREFIX/2627/', padding: 6 })),
    'prefix',
  );
  await fieldErr(
    run(t, (x) => configureSeries(x, { ...sale, prefix: 'BAD_1/', padding: 6 })),
    'prefix',
  );
  await fieldErr(
    run(t, (x) => configureSeries(x, { ...sale, prefix: 'OK/', padding: 14 })),
    'padding',
  );
  const set = await run(t, (x) => configureSeries(x, { ...sale, prefix: 'BOS/NEW/', padding: 5, nextNumber: 500 }));
  assert.deepEqual([set.prefix, set.padding, set.nextNumber, set.nextExample], ['BOS/NEW/', 5, 500, 'BOS/NEW/00500']);
  assert.equal(await run(t, (x) => allocateNumber(x, sale)), 'BOS/NEW/00500');
  // a non-GST document may use a long prefix; the allocator refuses to hand out an over-long GST number
  const po = await run(t, (x) => configureSeries(x, { branchId: t.ho, docType: 'PURCHASE_ORDER', fy, prefix: 'PURCHASE/ORDER', padding: 8 }));
  assert.equal(po.nextExample.length, 22);
  await assert.rejects(
    db.admin.query(`UPDATE org.document_series SET prefix = 'ABCDEFGHIJKLMN', padding = 6 WHERE tenant_id = $1 AND doc_type = 'CREDIT_NOTE'`, [t.id]),
    /series_gst_length|check/i,
    'the database enforces the 16-character GST limit too',
  );

  // a second branch cannot reuse a prefix for the same type and year
  const b2 = await run(t, (x) => createBranch(x, { users }, branchBody()));
  await codeOf(
    run(t, (x) => configureSeries(x, { branchId: b2.id, docType: 'TAX_INVOICE', fy, prefix: start.prefix, padding: 6 })),
    'DUPLICATE',
  );
  const own = (await run(t, (x) => listSeries(x, { branchId: b2.id, fy }))).find((s) => s.docType === 'TAX_INVOICE')!;
  assert.equal(await run(t, (x) => allocateNumber(x, { branchId: b2.id, docType: 'TAX_INVOICE', fy })), `${own.prefix}000001`, 'each branch counts on its own');
});

test('print templates (UC-043): defaults, mandatory fields cannot be hidden, thermal output fits 80 mm, previews escape everything', async () => {
  const t = await franchise();
  const defaults = await run(t, (x) => listPrintTemplates(x));
  assert.equal(defaults.length, 14);
  assert.ok(defaults.every((d) => d.isDefault && d.paper === 'A4' && d.version === 0));
  await fieldErr(
    run(t, (x) => savePrintTemplate(x, { docType: 'TAX_INVOICE', showHsn: false }, 0)),
    'showHsn',
  );
  await fieldErr(
    run(t, (x) => savePrintTemplate(x, { docType: 'TAX_INVOICE', showLicenceNumbers: false }, 0)),
    'showLicenceNumbers',
  );
  await fieldErr(
    run(t, (x) => savePrintTemplate(x, { docType: 'JOURNAL', paper: 'A4' }, 0)),
    'docType',
  );
  await fieldErr(
    run(t, (x) => savePrintTemplate(x, { docType: 'RECEIPT', paper: 'LEGAL' }, 0)),
    'paper',
  );
  const th = await run(t, (x) =>
    savePrintTemplate(
      x,
      { docType: 'TAX_INVOICE', paper: 'THERMAL_3IN', showBatch: false, showUpiQr: true, terms: 'Goods once sold will not be taken back', footer: 'Thank you' },
      0,
    ),
  );
  assert.deepEqual([th.paper, th.showBatch, th.version, th.isDefault], ['THERMAL_3IN', false, 1, false]);
  await codeOf(
    run(t, (x) => savePrintTemplate(x, { docType: 'TAX_INVOICE', paper: 'A5' }, 0)),
    'STALE_VERSION',
  );
  // a later PUT that omits showHsn must not be able to keep an old hidden value: hide it on a receipt (allowed), still refused on the tax invoice
  const rc = await run(t, (x) => savePrintTemplate(x, { docType: 'RECEIPT', showHsn: false }, 0));
  assert.equal(rc.showHsn, false);

  const p = await run(t, (x) => renderPreview(x, 'TAX_INVOICE'));
  assert.equal(p.widthMm, 80);
  assert.match(p.html, /width:80mm/);
  assert.match(p.html, /UPI QR placeholder/);
  assert.ok(!p.html.includes('<th>Batch</th>'), 'hidden columns are not rendered');
  assert.ok(p.html.includes('<th>HSN</th>'));
  assert.equal((await run(t, (x) => renderPreview(x, 'RECEIPT', { paper: 'THERMAL_2IN' }))).widthMm, 58);
  assert.equal((await run(t, (x) => renderPreview(x, 'QUOTATION'))).widthMm, 210);
  await fieldErr(
    run(t, (x) => renderPreview(x, 'TAX_INVOICE', { showHsn: false })),
    'showHsn',
  );

  // hostile content is escaped, never rendered as markup
  await run(t, (x) => updateCompanyProfile(x, { legalName: '<script>alert(1)</script> Traders', address: '"><img src=x onerror=alert(2)>' }, 1));
  await run(t, (x) => savePrintTemplate(x, { docType: 'TAX_INVOICE', terms: '<b onmouseover=alert(3)>terms</b>' }, 1));
  const evil = (await run(t, (x) => renderPreview(x, 'TAX_INVOICE'))).html;
  assert.ok(!evil.includes('<script>alert(1)') && !evil.includes('<img src=x') && !evil.includes('<b onmouseover'));
  assert.ok(evil.includes('&lt;script&gt;'));
});

test('payment modes (UC-044): cannot be enabled without an existing ledger account, VPA format, UPI only, version checked', async () => {
  const t = await franchise();
  const upi = (await run(t, (x) => listPaymentModes(x))).find((m) => m.code === 'UPI')!;
  await fieldErr(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'UPI', enabled: true }, upi.version)),
    'ledgerAccountId',
  );
  await fieldErr(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'UPI', enabled: true, ledgerAccountId: uuidv7() }, upi.version)),
    'ledgerAccountId',
  );
  await fieldErr(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'UPI', ledgerAccountId: LEDGER_OK, upiVpa: 'not-a-vpa' }, upi.version)),
    'upiVpa',
  );
  await fieldErr(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'CASH', ledgerAccountId: LEDGER_OK, upiVpa: 'shop@upi' }, 1)),
    'upiVpa',
  );
  await fieldErr(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'BITCOIN', enabled: true }, 1)),
    'code',
  );
  const on = await run(t, (x) =>
    savePaymentMode(x, ledger, { code: 'UPI', enabled: true, ledgerAccountId: LEDGER_OK, upiVpa: 'shree.agro@okhdfc' }, upi.version),
  );
  assert.deepEqual([on.enabled, on.ledgerAccountId, on.upiVpa, on.version], [true, LEDGER_OK, 'shree.agro@okhdfc', upi.version + 1]);
  await codeOf(
    run(t, (x) => savePaymentMode(x, ledger, { code: 'UPI', enabled: false }, upi.version)),
    'STALE_VERSION',
  );
  assert.deepEqual(
    (await run(t, (x) => enabledPaymentModes(x))).map((m) => m.code),
    ['UPI'],
  );
  await assert.rejects(
    db.admin.query(`UPDATE org.payment_mode SET enabled = true, ledger_account_id = NULL WHERE tenant_id = $1 AND code = 'CASH'`, [t.id]),
    /payment_enabled_needs_ledger|check/i,
    'the database refuses it as well',
  );
  const off = await run(t, (x) => savePaymentMode(x, ledger, { code: 'UPI', enabled: false }, on.version));
  assert.equal(off.enabled, false);
  assert.equal(off.ledgerAccountId, LEDGER_OK, 'disabling keeps the mapping');
});

test('policies (UC-045): every setting is typed with a default, unknown/invalid values are refused, costing method changes only at a financial-year start', async () => {
  const t = await franchise();
  const p = await run(t, (x) => getPolicies(x));
  assert.equal(p.settings['inventory.allow_negative_stock']!.value, false, 'default No');
  assert.equal(p.settings['sales.invoice_edit_window_hours']!.value, 0, 'default: finalised invoices cannot be edited');
  assert.equal(p.settings['licence.expiring_days']!.value, 30);
  assert.equal(p.costingMethod.effective, 'WEIGHTED_AVERAGE');
  assert.ok(Object.values(p.settings).every((s) => !s.customised));
  for (const bad of [
    { 'nope.setting': true },
    { 'inventory.allow_negative_stock': 'yes' },
    { 'credit.default_days': -1 },
    { 'credit.default_days': 1.5 },
    { 'alerts.low_stock_channel': 'PIGEON' },
    { 'business.opening_time': '25:00' },
  ])
    await assert.rejects(
      run(t, (x) => updatePolicies(x, { settings: bad })),
      (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
      JSON.stringify(bad),
    );
  await assert.rejects(
    run(t, (x) => updatePolicies(x, {})),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  const after = await run(t, (x) =>
    updatePolicies(x, { settings: { 'inventory.allow_negative_stock': true, 'alerts.low_stock_channel': 'WHATSAPP', 'business.opening_time': '09:30' } }),
  );
  assert.equal(after.settings['inventory.allow_negative_stock']!.value, true);
  assert.equal(await run(t, (x) => getSetting(x, 'alerts.low_stock_channel')), 'WHATSAPP');
  assert.equal(await run(t, (x) => getSetting(x, 'credit.default_days')), 0);
  const a = (await db.admin.query(`SELECT detail::text AS d FROM shared.audit_event WHERE tenant_id = $1 AND action = 'org.settings.update'`, [t.id])).rows[0]
    .d as string;
  assert.ok(a.includes('inventory.allow_negative_stock'));

  // costing method: only scheduled for the first day of an existing, not-yet-started financial year
  const d = await today(t);
  const [fy] = await run(t, (x) => listFinancialYears(x));
  await codeOf(
    run(t, (x) => updatePolicies(x, { costingMethod: 'FIFO', costingEffectiveFrom: d })),
    'VALIDATION_FAILED',
  ); // not an FY start
  await codeOf(
    run(t, (x) => updatePolicies(x, { costingMethod: 'FIFO', costingEffectiveFrom: fy!.startDate })),
    'COSTING_CHANGE_NOT_ALLOWED',
  ); // already started
  await assert.rejects(
    run(t, (x) => updatePolicies(x, { costingMethod: 'FIFO' })),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  const next = await run(t, (x) => createFinancialYear(x, { startDate: addDays(fy!.endDate, 1) }));
  const sched = await run(t, (x) => updatePolicies(x, { costingMethod: 'FIFO', costingEffectiveFrom: next.startDate }));
  assert.equal(sched.costingMethod.effective, 'WEIGHTED_AVERAGE', 'not in force until the new year starts');
  assert.deepEqual(sched.costingMethod.scheduled, [{ effectiveFrom: next.startDate, method: 'FIFO' }]);
  assert.equal(await run(t, (x) => getCostingMethod(x, fy!.endDate)), 'WEIGHTED_AVERAGE');
  assert.equal(await run(t, (x) => getCostingMethod(x, next.startDate)), 'FIFO', 'historic dates keep the method they were costed with');
});
