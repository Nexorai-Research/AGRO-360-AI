import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DomainError, withTenant } from '#kernel';
import {
  aesGcmCipher,
  correctInteraction,
  createCustomer,
  createInteraction,
  createPurchasePlan,
  deletePurchasePlan,
  listInteractions,
  listKyc,
  searchCustomers,
  setPurchasePlanStatus,
  updateKyc,
  uploadKyc,
  voidInteraction,
} from '#customer';
import { createPromise, listPromises, runPromiseReminders } from '#credit';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// The customers issues list (Owner setup / configuration): behaviour that needed the server to change, on real PostgreSQL.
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
const customer = async (w: World, name: string) =>
  run(w, (tx) => createCustomer(tx, { name, mobile: `93${String(++seq).padStart(8, '0')}`, village: 'Wadgaon' }));

test('task 1: customers in a village that no territory covers can be listed with territoryId=none', async () => {
  const w = await seedWorld(db, { code: 'ci1' });
  const a = await customer(w, 'Unassigned One');
  await customer(w, 'Unassigned Two');
  const none = await run(w, (tx) => searchCustomers(tx, { territoryId: 'none', limit: 50 }));
  assert.ok(none.some((c) => c.id === a.id));
  assert.equal(none.length, 2);
  assert.equal((await run(w, (tx) => searchCustomers(tx, { territoryId: '00000000-0000-7000-8000-000000000000', limit: 50 }))).length, 0);
});

test('task 6: only a draft purchase plan can be deleted; a confirmed one is closed instead', async () => {
  const w = await seedWorld(db, { code: 'ci2' });
  const c = await customer(w, 'Plan Holder');
  const mk = () =>
    run(w, (tx) => createPurchasePlan(tx, c.id, { season: 'KHARIF', seasonYear: 2027, lines: [{ description: 'Urea', qty: '10', neededBy: '2027-06-20' }] }));
  const draft = await mk();
  await run(w, (tx) => deletePurchasePlan(tx, c.id, draft.id));
  const kept = await mk();
  await run(w, (tx) => setPurchasePlanStatus(tx, c.id, kept.id, 'CONFIRMED'));
  await refused(
    run(w, (tx) => deletePurchasePlan(tx, c.id, kept.id)),
    'INVALID_TRANSITION',
  );
  const closed = await run(w, (tx) => setPurchasePlanStatus(tx, c.id, kept.id, 'CLOSED'));
  assert.equal(closed.status, 'CLOSED');
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM customer.purchase_plan WHERE customer_id = $1`, [c.id])).rows[0].n, 1);
});

test('task 9: a promise can be a schedule of instalments (one row each), and the reminder goes out once, three days before each date', async () => {
  const w = await seedWorld(db, { code: 'ci3' });
  const c = await customer(w, 'Harvest Payer');
  const first = await run(w, (tx) => createPromise(tx, c.id, { amount: '900', promiseDate: '2027-04-01' }, null, '2027-01-01'));
  const split = await run(w, (tx) =>
    createPromise(
      tx,
      c.id,
      {
        amount: '1000.00',
        promiseDate: '2027-03-01',
        remindDaysBefore: 3,
        installments: [
          { amount: '333.33', promiseDate: '2027-01-15' },
          { amount: '333.33', promiseDate: '2027-02-15' },
          { amount: '333.34', promiseDate: '2027-03-01' },
        ],
      },
      null,
      '2027-01-01',
    ),
  );
  const all = await run(w, (tx) => listPromises(tx, { customerId: c.id }));
  assert.equal(all.find((x) => x.id === first.id)?.status, 'CANCELLED', 'the earlier lump-sum promise is replaced');
  const live = all.filter((x) => x.status === 'PENDING').sort((a, b) => a.promiseDate.localeCompare(b.promiseDate));
  assert.deepEqual(
    live.map((x) => [x.installmentNo, x.installmentOf, x.promisedAmount.slice(0, 6)]),
    [
      [1, 3, '333.33'],
      [2, 3, '333.33'],
      [3, 3, '333.34'],
    ],
  );
  assert.equal(split.installmentNo, 1);
  await refused(
    run(w, (tx) =>
      createPromise(
        tx,
        c.id,
        {
          amount: '100',
          promiseDate: '2027-03-01',
          installments: [
            { amount: '50', promiseDate: '2026-12-01' },
            { amount: '50', promiseDate: '2027-03-01' },
          ],
        },
        null,
        '2027-01-01',
      ),
    ),
    'VALIDATION_FAILED',
  );

  const sent: { sourceId: string; dedupeKey: string }[] = [];
  const enqueue = async (m: { sourceId: string; dedupeKey: string }) => (sent.push(m), { id: 'm', status: 'QUEUED' as const, reason: null });
  // 12 January: the first instalment (15 Jan) is 3 days away, the others are not
  const day1 = await run(w, (tx) => runPromiseReminders(tx, enqueue, new Date('2027-01-12T05:00:00Z')));
  assert.deepEqual(day1, { queued: 1, suppressed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.sourceId, live[0]!.id);
  const again = await run(w, (tx) => runPromiseReminders(tx, enqueue, new Date('2027-01-12T09:00:00Z')));
  assert.deepEqual(again, { queued: 0, suppressed: 0 }, 'a second run sends nothing twice');
});

test('task 11: an interaction is corrected or marked as made in error without the original ever being rewritten', async () => {
  const w = await seedWorld(db, { code: 'ci4' });
  const other = await seedWorld(db, { code: 'ci4b' });
  const c = await customer(w, 'Visited Farmer');
  const who = { userId: null };
  const logged = await run(w, (tx) => createInteraction(tx, c.id, { kind: 'CALL', notes: 'Asked for urea', advice: 'Wait for rain' }, who));
  const fixed = await run(w, (tx) => correctInteraction(tx, c.id, logged.id, { notes: 'Asked for DAP', reason: 'wrong product written' }, who));
  assert.equal(fixed.notes, 'Asked for DAP');
  assert.equal(fixed.corrected, true);
  assert.equal(fixed.correctionReason, 'wrong product written');
  assert.equal(fixed.advice, null, 'the correction restates the entry; an empty field is empty');
  const original = (await db.admin.query(`SELECT notes, advice FROM customer.interaction WHERE id = $1`, [logged.id])).rows[0];
  assert.deepEqual([original.notes, original.advice], ['Asked for urea', 'Wait for rain'], 'the original row is untouched');
  await refused(
    run(w, (tx) => correctInteraction(tx, c.id, logged.id, { notes: 'x' }, who)),
    'VALIDATION_FAILED',
  );
  const voided = await run(w, (tx) => voidInteraction(tx, c.id, logged.id, { reason: 'logged on the wrong customer' }, who));
  assert.equal(voided.voided, true);
  assert.equal((await run(w, (tx) => listInteractions(tx, c.id))).length, 1, 'the voided entry stays on the timeline');
  await refused(
    run(other, (tx) => voidInteraction(tx, c.id, logged.id, { reason: 'not mine to void' }, who)),
    'NOT_FOUND',
  );
});

test('task 12: a document keeps its file while its type, number and expiry change; a far-future expiry is accepted', async () => {
  const w = await seedWorld(db, { code: 'ci5' });
  const c = await customer(w, 'Document Holder');
  const cipher = aesGcmCipher(randomBytes(32).toString('base64'));
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]).toString('base64');
  const doc = await run(w, (tx) => uploadKyc(tx, c.id, { docType: 'OTHER', filename: 'id.png', contentBase64: png }, cipher));
  const changed = await run(w, (tx) => updateKyc(tx, c.id, doc.id, { docType: 'PASSPORT', number: 'Z1234567', expiresOn: '2041-05-30' }));
  assert.equal(changed.docType, 'PASSPORT');
  assert.equal(changed.expiresOn, '2041-05-30');
  assert.equal(changed.expired, false);
  assert.match(changed.numberMasked ?? '', /4567$/);
  assert.equal(changed.filename, 'id.png');
  const cleared = await run(w, (tx) => updateKyc(tx, c.id, doc.id, { expiresOn: null }));
  assert.equal(cleared.expiresOn, null);
  assert.equal((await run(w, (tx) => listKyc(tx, c.id))).length, 1);
  await refused(
    run(w, (tx) => updateKyc(tx, c.id, '00000000-0000-7000-8000-000000000000', { docType: 'PAN' })),
    'NOT_FOUND',
  );
});

test('task 10: a guarantor / KYC document may be up to 10 MB; one byte more is refused with a clear message', async () => {
  const w = await seedWorld(db, { code: 'ci6' });
  const c = await customer(w, 'Big Document Holder');
  const cipher = aesGcmCipher(randomBytes(32).toString('base64'));
  const pdf = (bytes: number) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(bytes - 9, 0x20)]).toString('base64');
  const nine = await run(w, (tx) => uploadKyc(tx, c.id, { docType: 'OTHER', filename: 'agreement-9mb.pdf', contentBase64: pdf(9 * 1024 * 1024) }, cipher));
  assert.equal(nine.sizeBytes, 9 * 1024 * 1024);
  const ten = await run(w, (tx) => uploadKyc(tx, c.id, { docType: 'OTHER', filename: 'agreement-10mb.pdf', contentBase64: pdf(10 * 1024 * 1024) }, cipher));
  assert.equal(ten.sizeBytes, 10 * 1024 * 1024);
  await assert.rejects(
    run(w, (tx) => uploadKyc(tx, c.id, { docType: 'OTHER', filename: 'too-big.pdf', contentBase64: pdf(10 * 1024 * 1024 + 1) }, cipher)),
    (e: unknown) => e instanceof DomainError && /10 MB/.test(e.message),
  );
});
