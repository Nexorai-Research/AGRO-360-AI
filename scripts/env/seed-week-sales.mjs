// Dev only: gives the dashboard a believable last 7 days. Creates bills dated 1..6 days ago (a different number and mix each day: cash, UPI, card, credit) through the
// REAL billing API as the demo-a owner. Needs the demo products/customers (seed-bulk.mjs) and a tax mapping that already existed on those days.
// Usage: node scripts/env/seed-week-sales.mjs           (small bills)
//        BIG=1 node scripts/env/seed-week-sales.mjs     (bigger quantities, so the week's bars are the same size as a busy day)
import { api, mustLogin } from '../../e2e/lib.mjs';

const tok = (await mustLogin('a.owner')).access_token;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, path, body) {
  for (let t = 0; t < 8; t++) {
    const r = await api(tok, method, path, body);
    if (r.s !== 429) return r;
    await sleep(1500 * (t + 1));
  }
  return api(tok, method, path, body);
}
const list = async (path) => (await call('GET', path)).j?.items ?? [];
const day = (back) => {
  const d = new Date(Date.now() - back * 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const branch = (await list('/branches')).find((b) => b.code === 'MAIN');
const wh = (await list('/warehouses')).find((w) => w.branchId === branch.id && w.sellable && w.status === 'ACTIVE');
const products = (await list('/products?limit=500')).filter((p) => p.name.startsWith('Demo Product'));
const customers = (await list('/customers?limit=200')).filter((c) => c.name.startsWith('Demo Farmer')).slice(0, 20);

// bills per day, oldest first (yesterday is the busiest, a slow Wednesday-ish dip in the middle)
const PER_DAY = { 6: 7, 5: 10, 4: 6, 3: 12, 2: 9, 1: 15 };
const MIX = ['CASH', 'CASH', 'UPI', 'CARD', 'CREDIT', 'CASH', 'UPI']; // credit needs a customer with a limit (set by seed-bulk-flows / earlier step)
let ok = 0;
let bad = 0;
let lastErr = '';
let n = 0;
for (const back of [6, 5, 4, 3, 2, 1]) {
  for (let i = 0; i < PER_DAY[back]; i++, n++) {
    const prod = products[(n * 3) % products.length];
    const kind = MIX[n % MIX.length];
    const cust = kind === 'CREDIT' || n % 2 === 0 ? customers[n % customers.length] : null;
    const body = {
      branchId: branch.id,
      invoiceDate: day(back),
      ...(cust ? { customerId: cust.id } : {}),
      lines: [{ skuId: prod.id, warehouseId: wh.id, qty: String(process.env.BIG ? 8 + ((n * 7) % 23) : 1 + (n % 5)) }],
    };
    const pv = await call('POST', '/sales/invoices/preview', body);
    if (pv.s !== 200) {
      bad++;
      lastErr = `preview ${pv.s} ${JSON.stringify(pv.j).slice(0, 200)}`;
      continue;
    }
    const total = pv.j.totals.total;
    const tenders =
      kind === 'CREDIT' && cust
        ? []
        : kind === 'CASH' || (kind === 'CREDIT' && !cust)
          ? [{ mode: 'CASH', amount: total }]
          : [{ mode: kind, amount: total, reference: `DEMO${String(n).padStart(4, '0')}` }];
    const r = await call('POST', '/sales/invoices', { ...body, tenders });
    if (r.s === 201 || r.s === 200) ok++;
    else {
      bad++;
      lastErr = `${r.s} ${JSON.stringify(r.j).slice(0, 200)}`;
    }
  }
}
console.log(`bills created: ${ok}, failed: ${bad}${lastErr ? '\nlast error: ' + lastErr : ''}`);
