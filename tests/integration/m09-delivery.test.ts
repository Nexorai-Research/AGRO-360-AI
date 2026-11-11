import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { createCustomer } from '#customer';
import { createMockSender, dispatchQueued, enqueueMessage, listMessages } from '#comms';
import { createStatementLink, createTerm, getCreditAccount, renderStatementPdf, runReminders, saveReminderRules, setCreditLimit } from '#credit';
import type { ReminderEnqueue } from '#credit';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M09 UC-168 reminders and UC-166 statement delivery through the M14 outbox and the MOCK provider (a real gateway is swapped in later): QUEUED -> SENT -> DELIVERED, plus the statement PDF.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);

async function debtor(code: string, mobile: string, name = 'Sita Bai') {
  const w = await seedWorld(db, { code, stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  const c = await run(w, (tx) => createCustomer(tx, { name, mobile, village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '50000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  const inv = (
    await finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `k-${code}`,
        branchId: w.branchId,
        invoiceDate: '2026-06-15',
        tenders: [],
        customerId: c.id,
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
      },
      FULL_SALES_ACCESS,
    )
  ).result;
  return { w, c, inv };
}

test('UC-168: a reminder is queued by the job, sent by the dispatcher through the mock provider and reported as delivered; the log keeps the message', async () => {
  const { w, c } = await debtor('dl1', '9100000071');
  await run(w, (tx) =>
    saveReminderRules(tx, {
      rules: [{ name: '3 days before', offsetDays: -3, channel: 'SMS', bodyEn: 'Dear {name}, {amount} for {invoice} falls due on {due_date}.' }],
    }),
  );
  const enqueue: ReminderEnqueue = (m) => run(w, (tx) => enqueueMessage(tx, { ...m, purpose: 'TRANSACTIONAL', sourceType: 'credit.receivable' }));
  const day = new Date('2026-07-12T06:00:00Z'); // 11:30 IST, three days before the due date
  assert.deepEqual(await run(w, (tx) => runReminders(tx, enqueue, day)), { queued: 1, suppressed: 0 });
  assert.equal((await run(w, (tx) => listMessages(tx, { customerId: c.id })))[0]!.status, 'QUEUED');
  const mock = createMockSender();
  assert.equal((await run(w, (tx) => dispatchQueued(tx, mock))).sent, 1);
  const m = (await run(w, (tx) => listMessages(tx, { customerId: c.id })))[0]!;
  assert.deepEqual([m.status, m.deliveryStatus], ['SENT', 'DELIVERED']);
  assert.equal(mock.sent[0]!.recipient.endsWith('9100000071'), true);
  assert.match(mock.sent[0]!.body, /Dear Sita Bai, Rs\. 2360\.00 for .* falls due on 15-07-2026/);
  assert.deepEqual(await run(w, (tx) => runReminders(tx, enqueue, day)), { queued: 0, suppressed: 0 }, 'a second run queues nothing, so nothing is sent twice');
  assert.equal((await run(w, (tx) => dispatchQueued(tx, mock))).sent, 0);
});

test('UC-166: the statement link goes to the customer on WhatsApp through the mock (queued, sent, delivered)', async () => {
  const { w, c } = await debtor('dl2', '9100000072');
  const link = await run(w, (tx) => createStatementLink(tx, c.id, { ttlDays: 7 }));
  const url = `https://shop.example/api/v1/public/statements/${link.token}`;
  await run(w, (tx) =>
    enqueueMessage(tx, {
      customerId: c.id,
      purpose: 'TRANSACTIONAL',
      channel: 'WHATSAPP',
      templateKey: 'credit.statement',
      bodies: { en: `Your account statement is ready: ${url}` },
      sourceType: 'credit.statement',
      sourceId: c.id,
    }),
  );
  const mock = createMockSender();
  await run(w, (tx) => dispatchQueued(tx, mock));
  const m = (await run(w, (tx) => listMessages(tx, { customerId: c.id })))[0]!;
  assert.deepEqual([m.channel, m.status, m.deliveryStatus], ['WHATSAPP', 'SENT', 'DELIVERED']);
  assert.ok(mock.sent[0]!.body.includes(link.token));
});

test('UC-166: the statement PDF is a valid PDF carrying the customer, the invoice number and the closing balance from the books; another franchise cannot read it', async () => {
  const { w, c, inv } = await debtor('dl3', '9100000073');
  const other = await debtor('dl4', '9100000074', 'Other Farmer');
  const pdf = await run(w, (tx) => renderStatementPdf(tx, c.id, {}));
  const text = pdf.toString('latin1');
  assert.equal(text.slice(0, 8), '%PDF-1.4');
  assert.match(text, /%%EOF\n$/);
  assert.match(text, /\/Type \/Catalog/);
  assert.ok(text.includes('Sita Bai'));
  assert.ok(text.includes('Statement of account'));
  assert.ok(text.includes(inv.number), 'the invoice number is on the statement');
  assert.ok(text.includes('Closing balance: 2360.00'));
  // the cross-reference table points at real objects
  const xref = Number(/startxref\n(\d+)\n/.exec(text)![1]);
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const first = /0000000000 65535 f \n(\d{10}) 00000 n/.exec(text)![1]!;
  assert.equal(text.slice(Number(first), Number(first) + 7), '1 0 obj');
  await assert.rejects(
    run(w, (tx) => renderStatementPdf(tx, other.c.id, {})),
    /not found/i,
  );
});

test('UC-166: a long statement runs onto more pages, each with its own heading row and a page footer', async () => {
  const { w, c } = await debtor('dl5', '9100000075');
  for (let i = 0; i < 50; i++)
    await finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `long-${i}`,
        branchId: w.branchId,
        invoiceDate: '2026-06-16',
        tenders: [],
        customerId: c.id,
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '100' }],
      },
      FULL_SALES_ACCESS,
    );
  const pdf = await run(w, (tx) => renderStatementPdf(tx, c.id, {}));
  const text = pdf.toString('latin1');
  const pages = Number(/\/Count (\d+)/.exec(text)![1]);
  assert.ok(pages >= 2, 'more than one page');
  assert.match(text, new RegExp(`page 2 of ${pages}`));
  assert.equal(text.split('Particulars').length - 1, pages, 'every page has the heading row');
});
