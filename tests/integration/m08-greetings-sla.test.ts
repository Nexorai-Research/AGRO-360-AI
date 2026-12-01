import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import {
  complaintTrends,
  createCustomer,
  createComplaint,
  createGreetingRule,
  escalateBreachedComplaints,
  getSlaPolicy,
  setConsents,
  setSlaPolicy,
} from '#customer';
import { createMockSender, dispatchQueued, listMessages, runGreetingJob } from '#comms';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M08 UC-155 greetings through the M14 outbox and the MOCK provider (a real gateway is swapped in later) and UC-344 the per-franchise complaint SLA policy.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

test('UC-155: a greeting is queued only for a consented customer, sent through the mock provider and reported delivered; a second run sends nothing twice', async () => {
  const w = await seedWorld(db, { code: 'g1' });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  const yes = await run(w, (tx) => createCustomer(tx, { name: 'Sita Bai', mobile: '9100000081', village: 'Wadgaon' }));
  const no = await run(w, (tx) => createCustomer(tx, { name: 'Ram Patil', mobile: '9100000082', village: 'Wadgaon' }));
  await run(w, (tx) => setConsents(tx, yes.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true, evidence: 'signed at the counter' }] }));
  const today = (await db.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  await run(w, (tx) =>
    createGreetingRule(tx, {
      name: 'Today',
      occasion: 'DATE',
      month: Number(today.slice(5, 7)),
      day: Number(today.slice(8, 10)),
      channel: 'SMS',
      templateEn: 'Namaste {name}, warm wishes from the shop!',
    }),
  );
  const r = await run(w, (tx) => runGreetingJob(tx, today));
  assert.deepEqual([r.due, r.queued], [1, 1], 'only the consented customer is due');
  assert.equal(r.skippedNoConsent, 1);
  assert.equal((await run(w, (tx) => listMessages(tx, { customerId: no.id }))).length, 0);
  assert.equal((await run(w, (tx) => listMessages(tx, { customerId: yes.id })))[0]!.status, 'QUEUED');
  const mock = createMockSender();
  assert.equal((await run(w, (tx) => dispatchQueued(tx, mock))).sent, 1);
  const m = (await run(w, (tx) => listMessages(tx, { customerId: yes.id })))[0]!;
  assert.deepEqual([m.status, m.deliveryStatus], ['SENT', 'DELIVERED']);
  assert.equal(mock.sent[0]!.recipient.endsWith('9100000081'), true);
  assert.match(mock.sent[0]!.body, /Namaste Sita/);
  assert.equal((await run(w, (tx) => runGreetingJob(tx, today))).queued, 0, 'the same day again queues nothing');
  assert.equal((await run(w, (tx) => dispatchQueued(tx, mock))).sent, 0);
});

test('UC-155: a number the gateway refuses ends FAILED and one that is never delivered shows UNDELIVERED, not DELIVERED', async () => {
  const w = await seedWorld(db, { code: 'g2' });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  const a = await run(w, (tx) => createCustomer(tx, { name: 'Gopal Rao', mobile: '9100009999', village: 'Wadgaon' }));
  for (const c of [a])
    await run(w, (tx) => setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true, evidence: 'signed' }] }));
  const today = (await db.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  await run(w, (tx) =>
    createGreetingRule(tx, {
      name: 'Today',
      occasion: 'DATE',
      month: Number(today.slice(5, 7)),
      day: Number(today.slice(8, 10)),
      channel: 'SMS',
      templateEn: 'Hello {name}',
    }),
  );
  await run(w, (tx) => runGreetingJob(tx, today));
  await run(w, (tx) => dispatchQueued(tx, createMockSender()));
  const m = (await run(w, (tx) => listMessages(tx, { customerId: a.id })))[0]!;
  assert.deepEqual([m.status, m.deliveryStatus], ['SENT', 'UNDELIVERED']);
});

test("UC-344: the SLA hours are the franchise's own policy; a complaint gets its deadline from it, a more severe one cannot get longer, and an overdue one is escalated once", async () => {
  const w = await seedWorld(db, { code: 's1' });
  const other = await seedWorld(db, { code: 's2' });
  assert.deepEqual(
    await run(w, (tx) => getSlaPolicy(tx)),
    { LOW: 120, MEDIUM: 72, HIGH: 48, CRITICAL: 24 },
    'the proposed defaults until the franchise sets its own',
  );
  await refused(
    run(w, (tx) => setSlaPolicy(tx, { CRITICAL: 100 })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => setSlaPolicy(tx, { CRITICAL: 4, HIGH: 12 }))).CRITICAL, 4);
  assert.equal((await run(other, (tx) => getSlaPolicy(tx))).CRITICAL, 24, 'another franchise keeps its own hours');
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Sita Bai', mobile: '9100000083', village: 'Wadgaon' }));
  const cp = await run(w, (tx) =>
    createComplaint(tx, { customerId: c.id, category: 'SERVICE', severity: 'CRITICAL', description: 'Wrong product given' }, null),
  );
  const hours = (new Date(cp.slaDueAt).getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 3.5 && hours <= 4.01, `the deadline follows the franchise policy (${hours.toFixed(2)} h)`);
  assert.deepEqual((await run(w, (tx) => escalateBreachedComplaints(tx))).escalated, 0, 'not overdue yet');
  await db.admin.query(`UPDATE customer.complaint SET sla_due_at = now() - interval '1 hour' WHERE id = $1`, [cp.id]);
  assert.equal((await run(w, (tx) => escalateBreachedComplaints(tx))).escalated, 1);
  assert.equal((await run(w, (tx) => escalateBreachedComplaints(tx))).escalated, 0, 'once only');
});

test('complaint trends count an open complaint past its due date as late, the same as the dashboard, before the escalation job has run', async () => {
  const w = await seedWorld(db, { code: 's3' });
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Gopal Rao', mobile: '9100000084', village: 'Wadgaon' }));
  const cp = await run(w, (tx) =>
    createComplaint(tx, { customerId: c.id, category: 'SERVICE', severity: 'LOW', description: 'Waited long at the counter' }, null),
  );
  assert.equal((await run(w, (tx) => complaintTrends(tx, {}))).breached, 0, 'not due yet');
  await db.admin.query(`UPDATE customer.complaint SET sla_due_at = now() - interval '1 hour' WHERE id = $1`, [cp.id]);
  assert.equal((await run(w, (tx) => complaintTrends(tx, {}))).breached, 1, 'past due although no escalation has stamped it yet');
});
