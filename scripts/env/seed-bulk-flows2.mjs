// Dev only: third part of the demo-data seed. Adds N (default 50) of each remaining document through the REAL API as the demo-a owner:
// customer receipts (collections), supplier payments, purchase returns, stock adjustments (submitted), internal stock transfers, held carts and sales returns.
// Run seed-bulk.mjs and seed-bulk-flows.mjs first (they create the products, stock, bills and invoices used here).
// Usage: node scripts/env/seed-bulk-flows2.mjs [count]
import { api, mustLogin } from '../../e2e/lib.mjs';

const N = Number(process.argv[2] ?? 50);
const tok = (await mustLogin('a.owner')).access_token;
const pad = (i) => String(i).padStart(3, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
const only = process.argv[3]?.split(',');
const want = (k) => !only || only.includes(k);

async function call(method, path, body) {
  for (let t = 0; t < 8; t++) {
    const r = await api(tok, method, path, body);
    if (r.s !== 429) return r;
    await sleep(1500 * (t + 1));
  }
  return api(tok, method, path, body);
}
const fail = (r) => `${r.s} ${JSON.stringify(r.j)}`.slice(0, 240);
const list = async (path) => (await call('GET', path)).j?.items ?? [];
async function run(label, step) {
  let ok = 0;
  let err = '';
  for (let i = 1; i <= N; i++) {
    const r = await step(i);
    if (r === true) ok++;
    else err = r;
  }
  report.push(`${ok === N ? 'OK  ' : 'FAIL'} ${label}: ${ok}/${N}${ok < N ? '  <- ' + err : ''}`);
}
const created = (r) => (r.s === 201 || r.s === 200 ? true : fail(r));

const d0 = new Date();
const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`; // the server's calendar day (local)
const branch = (await list('/branches')).find((b) => b.code === 'MAIN');
const warehouses = await list('/warehouses');
const stockWh = warehouses.find((w) => w.branchId === branch.id && w.sellable && w.status === 'ACTIVE');
const otherWh = warehouses.filter((w) => w.id !== stockWh.id && w.branchId === branch.id && w.status === 'ACTIVE');
const products = (await list('/products?limit=500')).filter((p) => p.name.startsWith('Demo Product'));
const customers = (await list('/customers?limit=200')).filter((c) => c.name.startsWith('Demo Farmer'));
const suppliers = (await list('/procurement/suppliers?limit=200')).filter((s) => s.name.startsWith('Demo Supplier'));

if (want('receipts') && customers.length)
  await run('customer receipts (collections)', async (i) =>
    created(
      await call('POST', '/receipts', {
        customerId: customers[(i - 1) % customers.length].id,
        branchId: branch.id,
        receiptDate: today,
        modeCode: 'CASH',
        amount: String(200 + i),
      }),
    ),
  );

if (want('payments') && suppliers.length)
  await run('supplier payments', async (i) =>
    created(
      await call('POST', '/procurement/supplier-payments', {
        supplierId: suppliers[(i - 1) % suppliers.length].id,
        branchId: branch.id,
        paymentDate: today,
        modeCode: 'CASH',
        amount: '1000',
        reference: `DEMO-PAY-${pad(i)}`,
      }),
    ),
  );

if (want('purchase-returns')) {
  const bills = (await list('/procurement/purchase-bills?limit=200')).slice(0, N);
  let n = 0;
  await run('purchase returns (debit notes)', async () => {
    const b = bills[n++];
    if (!b) return 'no more bills to return against';
    if (b.status !== 'POSTED') await call('POST', `/procurement/purchase-bills/${b.id}/post`, {}); // a return needs a posted bill
    const full = (await call('GET', `/procurement/purchase-bills/${b.id}`)).j;
    const line = full?.lines?.[0];
    if (!line) return 'bill has no lines';
    return created(
      await call('POST', '/procurement/purchase-returns', { billId: b.id, returnDate: today, reason: 'DEFECTIVE', lines: [{ billLineId: line.id, qty: '1' }] }),
    );
  });
}

if (want('adjustments') && products.length) {
  await run('stock adjustments (submitted)', async (i) => {
    const prod = products[(i - 1) % products.length];
    const batches = (await list(`/inventory/batches?product=${prod.id}`)).filter((b) => num(b.onHand ?? b.qty ?? 1) > 0);
    const batch = batches[0];
    if (!batch) return `no batch for ${prod.name}`;
    const a = await call('POST', '/inventory/adjustments', {
      branchId: branch.id,
      reasonCode: 'DAMAGE',
      remarks: `Demo adjustment ${pad(i)}`,
      lines: [{ warehouseId: stockWh.id, skuId: prod.id, batchId: batch.id, qtyDelta: '-1' }],
    });
    if (a.s !== 201) return fail(a);
    const s = await call('POST', `/inventory/adjustments/${a.j.id}/submit`, undefined);
    return s.s < 300 ? true : fail(s);
  });
}
function num(v) {
  return Number(v) || 0;
}

if (want('transfers') && products.length && otherWh.length)
  await run('internal stock transfers', async (i) =>
    created(
      await call('POST', '/inventory/transfers/internal', {
        fromWarehouseId: stockWh.id,
        toWarehouseId: otherWh[(i - 1) % otherWh.length].id,
        lines: [{ skuId: products[(i - 1) % products.length].id, qty: '1' }],
      }),
    ),
  );

if (want('held') && products.length)
  await run('held carts (parked bills)', async (i) =>
    created(
      await call('POST', '/sales/held', {
        branchId: branch.id,
        label: `Demo parked bill ${pad(i)}`,
        cart: { branchId: branch.id, invoiceDate: today, lines: [{ skuId: products[(i - 1) % products.length].id, warehouseId: stockWh.id, qty: '1' }] },
      }),
    ),
  );

if (want('returns')) {
  const invs = (await list('/sales/invoices?limit=100')).filter((x) => x.status === 'FINALIZED');
  let n = 0;
  await run('sales returns', async () => {
    const inv = invs[n++];
    if (!inv) return 'no more invoices to return against';
    const full = (await call('GET', `/sales/invoices/${inv.id}`)).j;
    const line = full?.lines?.[0];
    if (!line) return 'invoice has no lines';
    return created(
      await call('POST', '/sales/returns', {
        invoiceId: inv.id,
        returnDate: today,
        reason: 'Demo return: customer changed mind',
        refundMode: 'CASH',
        lines: [{ invoiceLineId: line.id, qty: '1', toDamaged: false }],
      }),
    );
  });
}

console.log(report.join('\n'));
