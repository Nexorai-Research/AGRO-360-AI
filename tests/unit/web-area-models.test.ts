import { test } from 'node:test';
import assert from 'node:assert/strict';

// The figures of the Compliance, Complaints, Customers and Products dashboards. Pure; the screens only paint what these say.
// @ts-expect-error plain browser module without types
const m = (await import('../../apps/web/src/area-models.js')) as Record<string, (...a: any[]) => any>;

test('licences: a revoked one is not one to renew; the nearest date comes first', () => {
  const r = m.licenceModel!([
    { state: 'VALID', recordStatus: 'ACTIVE', daysToExpiry: 700 },
    { state: 'REVOKED', recordStatus: 'REVOKED', daysToExpiry: -5 },
    { state: 'EXPIRED', recordStatus: 'ACTIVE', daysToExpiry: -1 },
    { state: 'EXPIRING', recordStatus: 'ACTIVE', daysToExpiry: 20 },
  ]);
  assert.deepEqual([r.total, r.expired, r.expiring], [3, 1, 1]);
  assert.deepEqual(
    r.soonest.map((l: any) => l.daysToExpiry),
    [-1, 20, 700],
  );
});

test('GST: the three tax heads are added exactly', () => {
  const r = m.gstModel!({
    outward: { taxable: '100.00' },
    exempt: { taxable: '5.00' },
    liability: { igst: '0.10', cgst: '0.20', sgst: '0.00' },
    itc: { net: { igst: '0.00', cgst: '0.10', sgst: '0.10' } },
    payable: { total: '0.10' },
  });
  assert.deepEqual(r, { taxable: 100, exempt: 5, liability: 0.3, credit: 0.2, payable: 0.1 });
});

test('complaints: late ones come before older ones that are still in time', () => {
  const r = m.complaintModel!([
    { id: 'old', category: 'SERVICE', severity: 'LOW', status: 'OPEN', overdue: false, createdAt: '2026-01-01' },
    {
      id: 'late',
      category: 'SERVICE',
      severity: 'CRITICAL',
      status: 'ESCALATED_SUPPLIER',
      overdue: true,
      createdAt: '2026-02-01',
      assigneeUserId: 'u',
    },
  ]);
  assert.deepEqual([r.open, r.late, r.serious, r.unassigned, r.withSupplier], [2, 1, 1, 1, 1]);
  assert.deepEqual(
    r.oldest.map((t: any) => t.id),
    ['late', 'old'],
  );
  assert.deepEqual(r.byCategory, [{ name: 'Service', total: 2 }]);
});

test('products: archived are left out; "no price" counts only sellable active products', () => {
  const p = (o: Record<string, unknown>) => ({
    status: 'ACTIVE',
    sellable: true,
    hsnCode: '3102',
    sellingPrice: '10',
    reorderLevel: '1',
    regulatedType: 'NONE',
    ...o,
  });
  const r = m.productModel!([
    p({}),
    p({ hsnCode: null, sellingPrice: null, regulatedType: 'SEED' }),
    p({ sellable: false, sellingPrice: null, reorderLevel: null }),
    p({ status: 'INACTIVE', banned: true, hsnCode: null }),
    p({ status: 'ARCHIVED', banned: true }),
  ]);
  assert.deepEqual([r.active, r.inactive, r.missingHsn, r.noPrice, r.noReorderLevel, r.blocked], [3, 1, 1, 1, 1, 1]);
});

test('customer categories: empty ones are not drawn', () => {
  const r = m.categoryModel!({
    items: [
      { name: 'Farmer', customers: 3, spendLast12Months: '10.00' },
      { name: 'Dealer', customers: 0, spendLast12Months: '0.00' },
    ],
  });
  assert.equal(r.total, 3);
  assert.deepEqual(r.categories, [{ name: 'Farmer', total: 3, spend: 10 }]);
});

test('codes read as words, with the short names people know in capitals', async () => {
  // @ts-expect-error plain browser module without types
  const { words: w } = await import('../../apps/web/src/area-models.js');
  assert.equal(w('BANK_TRANSFER'), 'Bank transfer');
  assert.equal(w('upi'), 'UPI');
  assert.equal(w('grn'), 'GRN');
  assert.equal(w('A4'), 'A4');
  assert.equal(w('BILL_OF_SUPPLY'), 'Bill of supply');
  assert.equal(w('gst'), 'GST');
  assert.equal(w('Gov portal'), 'Gov portal');
});
