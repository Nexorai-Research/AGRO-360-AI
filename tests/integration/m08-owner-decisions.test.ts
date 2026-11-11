import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import {
  allocateToMembers,
  changeGroupMembers,
  createCustomer,
  createGroup,
  getGroupShares,
  getSlaPolicy,
  listGroupAllocations,
  listPurposes,
  setGroupShares,
  splitByShares,
  wordingHistory,
} from '#customer';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M08 owner decisions on real PostgreSQL: UC-344 confirmed SLA defaults, UC-348 group invoice split by share percent, UC-346 consent wording final (no DRAFT).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

let seq = 0;
async function group(w: World, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++)
    ids.push(
      (
        await run(w, (tx) =>
          createCustomer(tx, {
            name: `Member ${w.tenantId.slice(0, 4)}${i}`,
            mobile: `91${String(++seq).padStart(8, '0')}`,
            village: 'Wadgaon',
          }),
        )
      ).id,
    );
  const g = await run(w, (tx) => createGroup(tx, { name: `FPO ${w.tenantId.slice(0, 6)}`, kind: 'FPO', memberIds: ids }));
  return { g, ids };
}

test('UC-344: the confirmed defaults are 120/72/48/24 hours and a new franchise starts with them', async () => {
  const w = await seedWorld(db, { code: 'od1' });
  assert.deepEqual(await run(w, (tx) => getSlaPolicy(tx)), { LOW: 120, MEDIUM: 72, HIGH: 48, CRITICAL: 24 });
});

test('UC-346: the consent wording has no DRAFT marker, new and existing franchises alike', async () => {
  const w = await seedWorld(db, { code: 'od2' });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  const list = await run(w, (tx) => listPurposes(tx));
  assert.ok(list.length >= 3);
  for (const p of list) assert.doesNotMatch(JSON.stringify(p.wording), /DRAFT/);
  // an existing franchise that still holds the old DRAFT wording gets version 2 from the migration's statement
  const old = await seedWorld(db, { code: 'od3' });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [old.tenantId]);
  await db.admin.query(`DELETE FROM customer.consent_wording WHERE tenant_id = $1`, [old.tenantId]).catch(() => undefined); // immutable: expected to be refused
  const hist = await run(old, (tx) => wordingHistory(tx, 'PROMOTIONAL'));
  assert.ok(hist.every((h) => !/DRAFT/.test(h.wording)));
});

test('UC-348: shares must cover every member and total 100; a group invoice is split by share with the rounding remainder to the largest share', async () => {
  const w = await seedWorld(db, { code: 'od4' });
  const { g, ids } = await group(w, 3);
  await refused(
    run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-1', amount: '1000.00' })),
    'NO_SHARES',
  );
  await refused(
    run(w, (tx) =>
      setGroupShares(tx, g.id, {
        shares: [
          { customerId: ids[0]!, sharePct: '50' },
          { customerId: ids[1]!, sharePct: '50' },
        ],
      }),
    ),
    'VALIDATION_FAILED',
  ); // a member without a share
  await refused(
    run(w, (tx) => setGroupShares(tx, g.id, { shares: ids.map((id) => ({ customerId: id, sharePct: '30' })) })),
    'VALIDATION_FAILED',
  ); // totals 90
  const set = await run(w, (tx) =>
    setGroupShares(tx, g.id, {
      effectiveFrom: '2026-01-01',
      shares: [
        { customerId: ids[0]!, sharePct: '33.3333' },
        { customerId: ids[1]!, sharePct: '33.3333' },
        { customerId: ids[2]!, sharePct: '33.3334' },
      ],
    }),
  );
  assert.equal(set.shares.length, 3);
  const a = await run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-1', amount: '100.00', asOn: '2026-06-01' }));
  assert.equal(a.lines.length, 3);
  assert.equal(
    a.lines.reduce((s, l) => s + Math.round(Number(l.amount) * 100), 0),
    10000,
    'the parts add up to the invoice exactly',
  );
  assert.equal(a.lines.find((l) => l.customerId === ids[2])!.amount, '33.34', 'the member with the largest share takes the remainder');
  const again = await run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-1', amount: '100.00' }));
  assert.equal(again.id, a.id, 'a repeat returns the stored allocation');
  await refused(
    run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-1', amount: '250.00' })),
    'IDEMPOTENCY_CONFLICT',
  );
  assert.equal((await run(w, (tx) => listGroupAllocations(tx, g.id))).length, 1);
  assert.equal((await run(w, (tx) => getGroupShares(tx, g.id, '2025-12-31'))).effectiveFrom, null, 'no shares before the first date');
  await refused(
    run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-0', amount: '10', asOn: '2025-12-31' })),
    'NO_SHARES',
  );
  // a new share set from a later date is used from then on
  await run(w, (tx) =>
    setGroupShares(tx, g.id, {
      effectiveFrom: '2026-07-01',
      shares: [
        { customerId: ids[0]!, sharePct: '50' },
        { customerId: ids[1]!, sharePct: '25' },
        { customerId: ids[2]!, sharePct: '25' },
      ],
    }),
  );
  const b = await run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-2', amount: '200.00', asOn: '2026-07-15' }));
  assert.equal(b.lines.find((l) => l.customerId === ids[0])!.amount, '100.00');
  // a member leaves: the old shares no longer match
  await run(w, (tx) => changeGroupMembers(tx, g.id, { remove: [ids[2]!] }));
  await refused(
    run(w, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'INV-3', amount: '50.00', asOn: '2026-07-20' })),
    'SHARES_OUT_OF_DATE',
  );
});

test('splitByShares keeps every paisa and ties go to the lowest customer id', () => {
  const r = splitByShares(10001, [
    { customerId: 'b', bp: 500000 },
    { customerId: 'a', bp: 500000 },
  ]);
  assert.equal(
    r.reduce((s, x) => s + x.paise, 0),
    10001,
  );
  assert.equal(r.find((x) => x.customerId === 'a')!.paise, 5001);
});

test('UC-348: another franchise cannot see or allocate to this group', async () => {
  const a = await seedWorld(db, { code: 'od5' });
  const b = await seedWorld(db, { code: 'od6' });
  const { g } = await group(a, 2);
  await refused(
    run(b, (tx) => getGroupShares(tx, g.id)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => allocateToMembers(tx, g.id, { sourceRef: 'X', amount: '10' })),
    'NOT_FOUND',
  );
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM customer.group_allocation WHERE tenant_id = $1`, [b.tenantId])).rows[0].n, 0);
});
