// Dev only: second part of the demo-data seed. Creates N (default 50) of each business document through the REAL API as the demo-a owner, in dependency order:
// branches, warehouses, users, then purchase order -> submit -> approve -> goods receipt -> receive (this creates stock) -> purchase bill, then sales invoices
// (paid in cash) and complaints. Run scripts/env/seed-bulk.mjs first (it creates the suppliers, products and customers used here).
// Usage: node scripts/env/seed-bulk-flows.mjs [count]
import { api, mustLogin } from '../../e2e/lib.mjs';

const N = Number(process.argv[2] ?? 50);
const tok = (await mustLogin('a.owner')).access_token;
const pad = (i) => String(i).padStart(3, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];

async function call(method, path, body, extra, token = tok) {
  for (let t = 0; t < 8; t++) {
    const r = await api(token, method, path, body, extra);
    if (r.s !== 429) return r;
    await sleep(1500 * (t + 1));
  }
  return api(token, method, path, body, extra);
}
const fail = (r) => `${r.s} ${JSON.stringify(r.j)}`.slice(0, 240);
const list = async (path) => (await call('GET', path)).j?.items ?? [];

/** Runs `step(i)` N times; a step returns true on success or an error string. */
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

const branches = await list('/branches');
const branch = branches.find((b) => b.status === 'ACTIVE') ?? branches[0];
let warehouses = await list('/warehouses');
const warehouse = warehouses.find((w) => w.status === 'ACTIVE' && w.branchId === branch.id) ?? warehouses[0];
const suppliers = (await list('/procurement/suppliers?limit=200')).filter((s) => s.name.startsWith('Demo Supplier'));
const products = (await list('/products?limit=500')).filter((p) => p.name.startsWith('Demo Product'));
const customers = (await list('/customers?limit=200')).filter((c) => c.name.startsWith('Demo Farmer'));
const d0 = new Date();
const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`; // the server's calendar day (local), not UTC
const plusYears = (y) => `${Number(today.slice(0, 4)) + y}${today.slice(4)}`;

const BASE = process.env.SKIP_BASE !== '1';
if (BASE)
  await run('branches', async (i) => {
    const r = await call('POST', '/branches', { code: `DB${pad(i)}`, name: `Demo Branch ${pad(i)}`, stateCode: '27' });
    return r.s === 201 || r.s === 200 ? true : fail(r);
  });
if (BASE)
  await run('warehouses', async (i) => {
    const r = await call('POST', '/warehouses', { branchId: branch.id, code: `DW${pad(i)}`, name: `Demo Warehouse ${pad(i)}` });
    return r.s === 201 || r.s === 200 ? true : fail(r);
  });

const roles = BASE ? await list('/roles') : [];
const role = roles.find((r) => r.systemKey === 'cashier') ?? roles[0];
if (BASE)
  await run('users', async (i) => {
    const r = await call('POST', '/users', {
      username: `demo.user${pad(i)}`,
      fullName: `Demo User ${pad(i)}`,
      mobile: String(9100000000 + i),
      email: `demo.user${pad(i)}@example.test`,
      roleIds: [role.id],
      branchIds: [branch.id],
    });
    return r.s === 201 || r.s === 200 ? true : fail(r);
  });

// Buying and selling need: a GST state on the branch, and a licence for the regulated product categories. Set both on the main branch
// (the manager approves orders there, because nobody may approve their own order).
const gstBranch = branch;
const gstWh = warehouse;
if (!branch.stateCode) {
  const r = await call('PATCH', `/branches/${branch.id}`, { stateCode: '27' }, { 'If-Match': `"${branch.version}"` });
  report.push(`main branch GST state: ${r.s < 300 ? 'set to 27' : fail(r)}`);
}
if (!process.env.SKIP_LICENCE) {
  const y = Number(today.slice(0, 4));
  for (const licenceType of ['FERTILIZER', 'PESTICIDE', 'SEED']) {
    const r = await call('POST', '/licences', {
      branchId: branch.id,
      licenceType,
      number: `DEMO-${licenceType}-${Date.now() % 100000}`,
      issuingAuthority: 'Demo Agriculture Office',
      validFrom: `${y - 1}-01-01`,
      validTo: `${y + 2}-12-31`,
      categories: [licenceType],
    });
    report.push(`licence ${licenceType}: ${r.s < 300 ? 'added' : fail(r)}`);
  }
}
const managerTok = (await mustLogin('a.manager')).access_token;
let taxOk = 0;
for (const p of products)
  taxOk += (await call('POST', `/products/${p.id}/tax`, { effectiveFrom: today, hsnCode: '3105', taxCode: 'EXEMPT', hsnConfirmed: true })).s < 300 ? 1 : 0;
report.push(`tax mapped on ${taxOk}/${products.length} products`);

if (suppliers.length && products.length) {
  const bills = [];
  const open = [];
  for (const po of await list('/procurement/purchase-orders?status=APPROVED&limit=200')) {
    const full = (await call('GET', `/procurement/purchase-orders/${po.id}`)).j;
    if (full?.lines?.[0]) open.push({ po: po.id, lineId: full.lines[0].id, sup: full.supplierId, i: open.length + 1 });
  }
  bills.push(...open.slice(0, N));
  await run('purchase orders (submitted, approved)', async (i) => {
    if (bills.length >= i) return true; // an approved, not yet received order already exists
    i = bills.length + 1;
    const sup = suppliers[(i - 1) % suppliers.length];
    const prod = products[(i - 1) % products.length];
    const po = await call('POST', '/procurement/purchase-orders', {
      branchId: gstBranch.id,
      supplierId: sup.id,
      warehouseId: gstWh.id,
      orderDate: today,
      lines: [{ skuId: prod.id, qty: '100', rate: '80' }],
    });
    if (po.s !== 201) return fail(po);
    const sub = await call('POST', `/procurement/purchase-orders/${po.j.id}/submit`, {});
    if (sub.s >= 300) return fail(sub);
    const ap = await call('POST', `/procurement/purchase-orders/${po.j.id}/approve`, {}, undefined, managerTok);
    if (ap.s >= 300) return fail(ap);
    bills.push({ po: po.j.id, lineId: ap.j.lines[0].id, sup: sup.id, i });
    return true;
  });
  const received = [];
  await run('goods receipts (stock received)', async (i) => {
    const b = bills[i - 1];
    if (!b) return 'no approved order to receive';
    const g = await call('POST', '/procurement/goods-receipts', {
      poId: b.po,
      receiptDate: today,
      lines: [{ poLineId: b.lineId, receivedQty: '100', batchNo: `DB-${pad(i)}`, mfgDate: today, expiryDate: plusYears(2) }],
    });
    if (g.s !== 201) return fail(g);
    const rc = await call('POST', `/procurement/goods-receipts/${g.j.id}/receive`, undefined);
    if (rc.s >= 300) return fail(rc);
    received.push({ ...b, grnLine: rc.j.lines[0].id });
    return true;
  });
  await run('purchase bills', async (i) => {
    const b = received[i - 1];
    if (!b) return 'no receipt to bill';
    const r = await call('POST', '/procurement/purchase-bills', {
      supplierId: b.sup,
      branchId: gstBranch.id,
      supplierInvoiceNo: `DEMO/${pad(i)}`,
      invoiceDate: today,
      lines: [{ grnLineId: b.grnLine, qty: '100', rate: '80' }],
    });
    return r.s === 201 ? true : fail(r);
  });
}

if (products.length) {
  await run('sales invoices (cash)', async (i) => {
    const prod = products[(i - 1) % products.length];
    const cust = customers[(i - 1) % Math.max(customers.length, 1)];
    const body = {
      branchId: gstBranch.id,
      invoiceDate: today,
      ...(cust ? { customerId: cust.id } : {}),
      lines: [{ skuId: prod.id, warehouseId: gstWh.id, qty: '1' }],
    };
    const pv = await call('POST', '/sales/invoices/preview', body);
    if (pv.s !== 200) return fail(pv);
    const r = await call('POST', '/sales/invoices', { ...body, tenders: [{ mode: 'CASH', amount: pv.j.totals.total }] });
    return r.s === 201 ? true : fail(r);
  });
}

if (BASE && customers.length) {
  await run('complaints', async (i) => {
    const r = await call('POST', '/complaints', {
      customerId: customers[(i - 1) % customers.length].id,
      category: 'SERVICE',
      severity: 'LOW',
      description: `Demo complaint ${pad(i)}: waited long at the counter`,
    });
    return r.s === 201 ? true : fail(r);
  });
}

console.log(report.join('\n'));
