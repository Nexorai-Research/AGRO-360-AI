// DEMO data for the local dev stack: loads demo-a (and a little of demo-b) with a realistic shop so every screen has something to show, M15 included.
// It talks to the REAL API as the Keycloak dev users (so permissions, maker-checker and the books behave exactly as in use) and uses a stable Idempotency-Key per operation,
// so running it again replays what exists instead of duplicating it. Needs: `npm run env:up && npm run env:keycloak && npm run env:seed`, the API on :4000 (started with
// AI_APPROVAL_SECRET set, 32+ characters) and the dev database. It refuses to run against anything but the dev database "agro360". DEV ONLY.
import { createHash } from 'node:crypto';
import { Pool, assertDeveloperDatabase } from '#db';
import { KEYCLOAK, PG, TENANT_A, TENANT_B } from './dev-constants.ts';

const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
const PASSWORD = 'Agro360#dev';
const DAY = 86_400_000;
const IST = 5.5 * 3_600_000;
const iso = (offsetDays: number): string => new Date(Date.now() + IST + offsetDays * DAY).toISOString().slice(0, 10);

// ---- plumbing ---------------------------------------------------------------------------------------------------------------------------------------------------
type User = 'a.owner' | 'a.manager' | 'a.cashier' | 'a.keeper' | 'a.accountant' | 'b.owner' | 'b.cashier';
const tokens = new Map<string, { token: string; until: number }>();
async function token(user: User): Promise<string> {
  const t = tokens.get(user);
  if (t && t.until > Date.now() + 20_000) return t.token;
  const r = await fetch(`${KEYCLOAK.baseUrl}/realms/${KEYCLOAK.realm}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: KEYCLOAK.webClient, username: user, password: PASSWORD, scope: 'openid' }),
  });
  if (!r.ok) throw new Error(`cannot sign in as ${user}: ${r.status} (is Keycloak up and bootstrapped? npm run env:keycloak)`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  tokens.set(user, { token: j.access_token, until: Date.now() + j.expires_in * 1000 });
  return j.access_token;
}
interface Resp<T = any> {
  status: number;
  body: T;
}
async function call<T = any>(user: User, method: string, path: string, body?: unknown, extra: Record<string, string> = {}, key?: string): Promise<Resp<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${await token(user)}`, ...extra };
  if (method !== 'GET')
    headers['Idempotency-Key'] = `demo-${createHash('sha256')
      .update(key ?? `${method} ${path} ${JSON.stringify(body ?? {})} ${JSON.stringify(extra)}`)
      .digest('hex')
      .slice(0, 40)}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${API}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  const parse = (): unknown => {
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return text;
    }
  };
  return { status: r.status, body: parse() as T };
}
/** A call that must succeed (2xx); anything else stops the seed with the server's own words. */
async function ok<T = any>(user: User, method: string, path: string, body?: unknown, extra: Record<string, string> = {}, key?: string): Promise<T> {
  const r = await call<T>(user, method, path, body, extra, key);
  if (r.status >= 300) throw new Error(`${method} ${path} as ${user} -> ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  return r.body;
}
const log = (m: string): void => console.log(`[seed-demo] ${m}`);

/** A small deterministic random source: the same demo every time. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = rng(20261112);
const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)]!;
const between = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));

// ---- the guard --------------------------------------------------------------------------------------------------------------------------------------------------
const guard = new Pool({ connectionString: PG.adminUrl, max: 2 });
const db = (await guard.query<{ current_database: string }>('select current_database()')).rows[0]!.current_database;
if (db !== 'agro360') throw new Error(`refusing to seed demo data: connected to "${db}", not the dev database "agro360"`);
await assertDeveloperDatabase(guard, process.env.AGRO_DEV_DB_TOKEN); // only YOUR marked developer database
const health = await fetch(`${API}/health/ready`).catch(() => null);
if (!health || !health.ok) throw new Error(`the API is not answering at ${API}; start it with: AI_APPROVAL_SECRET=<32+ chars> npm run api:dev`);

// ---- 1. taxes, branches, products ------------------------------------------------------------------------------------------------------------------------------
/** The seeded dev tenants have a minimal chart; the accounts the purchase, sales, credit and tax postings use are added the way the migrations add them for a franchise that already has a chart. */
async function ensureAccounts(): Promise<void> {
  const rows: [string, string, string, boolean][] = [
    ['1100', 'Accounts receivable (control)', 'ASSET', true],
    ['1300', 'Input tax receivable', 'ASSET', false],
    ['2010', 'Accounts payable (control)', 'LIABILITY', true],
    ['2100', 'GRNI accrual', 'LIABILITY', false],
    ['2200', 'Output tax payable', 'LIABILITY', false],
    ['2300', 'Customer advances', 'LIABILITY', false],
    ['4020', 'Sales returns (contra)', 'INCOME', false],
    ['4030', 'Discounts allowed (contra)', 'INCOME', false],
    ['4040', 'Settlement discount allowed (contra)', 'INCOME', false],
    ['4900', 'Other income', 'INCOME', false],
    ['4910', 'Interest on overdue dues', 'INCOME', false],
    ['4920', 'Bad debts recovered', 'INCOME', false],
    ['5040', 'Purchase price variance', 'EXPENSE', false],
    ['5050', 'Bad debts written off', 'EXPENSE', false],
    ['6900', 'Rounding', 'EXPENSE', false],
  ];
  for (const t of [TENANT_A, TENANT_B])
    for (const [code, name, type, ctl] of rows)
      await guard.query(
        `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control) VALUES ($1, gen_random_uuid(), $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [t.tenant, code, name, type, ctl],
      );
}

/**
 * A product made today has its price and tax from today, but the history starts months ago. Those rows are insert-only by design (and the API refuses a start date in the past), so for
 * this dev-only seed they are moved back to the start of the financial year with triggers off on one connection.
 */
async function backdate(tenant: string, skuIds: string[]): Promise<void> {
  const conn = await guard.connect();
  try {
    await conn.query('SET session_replication_role = replica');
    for (const t of ['sku_price', 'sku_tax'])
      await conn.query(
        `UPDATE catalogue.${t} SET effective_from = '2026-04-01' WHERE tenant_id = $1 AND effective_from > '2026-04-01' AND sku_id = ANY($2::uuid[])`,
        [tenant, skuIds],
      );
  } finally {
    await conn.query('SET session_replication_role = DEFAULT');
    conn.release();
  }
}

async function setup(): Promise<{
  branches: { main: string; satara: string };
  wh: { main: string; satara: string };
  products: Product[];
}> {
  const rates = await ok<{ current: { code: string }[] }>('a.owner', 'GET', '/settings/tax-rates');
  for (const [code, pct] of [
    ['GST5', '5'],
    ['GST12', '12'],
    ['GST18', '18'],
  ] as const)
    if (!rates.current.some((r) => r.code === code))
      await ok('a.owner', 'POST', '/settings/tax-rates', {
        code,
        name: `GST ${pct}%`,
        kind: 'GST',
        ratePct: pct,
        effectiveFrom: '2017-07-01',
        reason: 'demo data',
      });

  const branches = (await ok<{ items: { id: string; code: string; version: number; stateCode: string | null }[] }>('a.owner', 'GET', '/branches')).items;
  const main = branches.find((b) => b.code === 'MAIN')!;
  if (main.stateCode !== '27')
    await ok('a.owner', 'PATCH', `/branches/${main.id}`, { stateCode: '27', address: 'Station Road, Satara', expectedVersion: main.version });
  const satara: { id: string } =
    branches.find((b) => b.code === 'SATARA') ??
    (await ok('a.owner', 'POST', '/branches', { code: 'SATARA', name: 'Satara branch', stateCode: '27', address: 'Market Yard, Karad' }));
  const whs = (await ok<{ items: { id: string; code: string; branchId: string }[] }>('a.owner', 'GET', '/warehouses')).items;
  const whMain = whs.find((w) => w.branchId === main.id)!;
  const whSat: { id: string } =
    whs.find((w) => w.branchId === satara.id) ?? (await ok('a.owner', 'POST', '/warehouses', { branchId: satara.id, code: 'SAT-WH', name: 'Satara godown' }));

  const cats = (await ok<{ items: { id: string; name: string }[] }>('a.owner', 'GET', '/product-categories')).items;
  const uoms = (await ok<{ items: { id: string; code: string }[] }>('a.owner', 'GET', '/uoms')).items;
  const cat = (n: string): string => cats.find((c) => c.name === n)!.id;
  const uom = (c: string): string => uoms.find((u) => u.code === c)!.id;
  const have = new Map((await ok<{ items: { id: string; code: string }[] }>('a.owner', 'GET', '/products?limit=500')).items.map((p) => [p.code, p.id]));
  const products: Product[] = [];
  for (const d of PRODUCTS) {
    let id = have.get(d.code);
    if (!id) {
      const created = await ok('a.owner', 'POST', '/products', {
        code: d.code,
        name: d.name,
        categoryId: cat(d.category),
        baseUomId: uom(d.uom),
        mrp: String(d.mrp),
        sellingPrice: String(d.price),
        purchasePrice: String(d.cost),
        hsnCode: d.hsn,
        taxCode: d.tax,
        hsnConfirmed: true,
        batchTracked: true,
        expiryTracked: true,
      });
      id = created.id as string;
    }
    products.push({ ...d, id });
  }
  // Selling fertilizer, pesticide or seed needs a valid licence of that type at the branch (M12): one of each per branch, valid over the whole history.
  const lic = (await ok<{ items: { branchId: string; licenceType: string }[] }>('a.owner', 'GET', '/licences')).items;
  for (const [bn, bid] of [
    ['M', main.id],
    ['S', satara.id],
  ] as const)
    for (const type of ['FERTILIZER', 'PESTICIDE', 'SEED'])
      if (!lic.some((l) => l.branchId === bid && l.licenceType === type))
        await ok('a.owner', 'POST', '/licences', {
          branchId: bid,
          licenceType: type,
          number: `${type.slice(0, 3)}-${bn}-2026-${bn === 'M' ? '0417' : '0952'}`,
          issuingAuthority: 'District Agriculture Officer, Satara',
          validFrom: '2026-01-01',
          validTo: '2027-12-31',
          categories: [type],
        });
  await backdate(
    TENANT_A.tenant,
    products.map((x) => x.id),
  );
  return { branches: { main: main.id, satara: satara.id }, wh: { main: whMain.id, satara: whSat.id }, products };
}

interface ProductDef {
  code: string;
  name: string;
  category: string;
  uom: string;
  mrp: number;
  price: number;
  cost: number;
  hsn: string;
  tax: 'GST5' | 'GST12' | 'GST18';
  /** units sold a day across the shop at the start of the window, and how that changes towards today (1 = flat) */
  perDay: number;
  trend: number;
}
type Product = ProductDef & { id: string };
const PRODUCTS: ProductDef[] = [
  {
    code: 'DEMO-UREA',
    name: 'Urea 46% 50kg',
    category: 'Straight',
    uom: 'BAG',
    mrp: 300,
    price: 270,
    cost: 235,
    hsn: '31021000',
    tax: 'GST5',
    perDay: 9,
    trend: 1.2,
  },
  {
    code: 'DEMO-DAP',
    name: 'DAP 18-46-0 50kg',
    category: 'Complex',
    uom: 'BAG',
    mrp: 1450,
    price: 1350,
    cost: 1230,
    hsn: '31053000',
    tax: 'GST5',
    perDay: 5,
    trend: 1.5,
  },
  {
    code: 'DEMO-NPK',
    name: 'NPK 12-32-16 Complex 50kg',
    category: 'Complex',
    uom: 'BAG',
    mrp: 1400,
    price: 1300,
    cost: 1150,
    hsn: '31052000',
    tax: 'GST5',
    perDay: 4,
    trend: 0.8,
  },
  {
    code: 'DEMO-MOP',
    name: 'Potash MOP 50kg',
    category: 'Straight',
    uom: 'BAG',
    mrp: 900,
    price: 850,
    cost: 760,
    hsn: '31042000',
    tax: 'GST5',
    perDay: 3,
    trend: 1,
  },
  {
    code: 'DEMO-ZINC',
    name: 'Zinc Sulphate 5kg',
    category: 'Micronutrients',
    uom: 'PKT',
    mrp: 450,
    price: 400,
    cost: 310,
    hsn: '28332990',
    tax: 'GST12',
    perDay: 3,
    trend: 1.1,
  },
  {
    code: 'DEMO-VERM',
    name: 'Vermicompost 25kg',
    category: 'Organic and Bio',
    uom: 'BAG',
    mrp: 350,
    price: 300,
    cost: 205,
    hsn: '31010099',
    tax: 'GST5',
    perDay: 4,
    trend: 1.3,
  },
  {
    code: 'DEMO-SOYA',
    name: 'Soybean Seed JS-335 30kg',
    category: 'Seeds',
    uom: 'BAG',
    mrp: 3200,
    price: 3000,
    cost: 2650,
    hsn: '12019000',
    tax: 'GST5',
    perDay: 2,
    trend: 0.5,
  },
  {
    code: 'DEMO-MAIZE',
    name: 'Hybrid Maize Seed 4kg',
    category: 'Seeds',
    uom: 'PKT',
    mrp: 1100,
    price: 1000,
    cost: 840,
    hsn: '10051000',
    tax: 'GST5',
    perDay: 3,
    trend: 0.7,
  },
  {
    code: 'DEMO-WHEAT',
    name: 'Wheat Seed Lok-1 40kg',
    category: 'Seeds',
    uom: 'BAG',
    mrp: 2200,
    price: 2050,
    cost: 1790,
    hsn: '10011990',
    tax: 'GST5',
    perDay: 1,
    trend: 2.5,
  },
  {
    code: 'DEMO-IMIDA',
    name: 'Imidacloprid 17.8% SL 250ml',
    category: 'Insecticides',
    uom: 'PC',
    mrp: 520,
    price: 470,
    cost: 365,
    hsn: '38089199',
    tax: 'GST18',
    perDay: 3,
    trend: 1,
  },
  {
    code: 'DEMO-MANCO',
    name: 'Mancozeb 75% WP 500g',
    category: 'Fungicides',
    uom: 'PKT',
    mrp: 420,
    price: 380,
    cost: 290,
    hsn: '38082100',
    tax: 'GST18',
    perDay: 3,
    trend: 1.1,
  },
  {
    code: 'DEMO-GLYPH',
    name: 'Glyphosate 41% SL 1L',
    category: 'Herbicides',
    uom: 'PC',
    mrp: 640,
    price: 590,
    cost: 460,
    hsn: '38089340',
    tax: 'GST18',
    perDay: 2,
    trend: 0.9,
  },
  {
    code: 'DEMO-SPRAY',
    name: 'Knapsack Sprayer 16L',
    category: 'Farm Implements and Tools',
    uom: 'PC',
    mrp: 2600,
    price: 2400,
    cost: 1900,
    hsn: '84241000',
    tax: 'GST18',
    perDay: 0.4,
    trend: 1,
  },
  {
    code: 'DEMO-DRIP',
    name: 'Drip Lateral Pipe 16mm 100m',
    category: 'Irrigation',
    uom: 'PC',
    mrp: 1800,
    price: 1650,
    cost: 1320,
    hsn: '39172390',
    tax: 'GST18',
    perDay: 0.6,
    trend: 1.2,
  },
  {
    code: 'DEMO-GROWTH',
    name: 'Humic Acid Growth Booster 1L',
    category: 'Plant Growth Regulators',
    uom: 'PC',
    mrp: 480,
    price: 430,
    cost: 320,
    hsn: '31010099',
    tax: 'GST5',
    perDay: 1.5,
    trend: 1,
  },
];

// ---- 2. suppliers and purchases ---------------------------------------------------------------------------------------------------------------------------------
interface Ctx {
  branches: { main: string; satara: string };
  wh: { main: string; satara: string };
  products: Product[];
}
/** A GSTIN with its check character (the same mod-36 rule the API checks), from the first 14 characters. */
function gstin(first14: string): string {
  const set = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = set.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return first14 + set[(36 - (sum % 36)) % 36]!;
}
const SUPPLIERS = [
  { name: 'Kisan Fertilizers Pvt Ltd', gstin: gstin('27AABCK1234F1Z'), categories: ['Straight', 'Complex', 'Micronutrients'] },
  { name: 'Mahalaxmi Seeds and Organics', gstin: gstin('27AABCM5678G1Z'), categories: ['Seeds', 'Organic and Bio', 'Plant Growth Regulators'] },
  {
    name: 'GreenShield Crop Care',
    gstin: gstin('27AABCG9012H1Z'),
    categories: ['Insecticides', 'Fungicides', 'Herbicides', 'Farm Implements and Tools', 'Irrigation'],
  },
];
interface Lot {
  product: Product;
  branch: 'main' | 'satara';
  qty: number;
  /** days from today the batch expires */
  expiresIn: number;
  batchNo: string;
}
/** What one purchase order / receipt / bill brings in: one supplier, one branch, one date. */
async function purchase(c: Ctx, supplierId: string, branch: 'main' | 'satara', lots: Lot[], receivedDaysAgo: number, invoiceNo: string): Promise<string> {
  const branchId = c.branches[branch];
  const warehouseId = c.wh[branch];
  const po = await ok('a.owner', 'POST', '/procurement/purchase-orders', {
    branchId,
    supplierId,
    warehouseId,
    orderDate: iso(-receivedDaysAgo - 2),
    lines: lots.map((l) => ({ skuId: l.product.id, qty: String(l.qty), rate: String(l.product.cost) })),
  });
  await ok('a.owner', 'POST', `/procurement/purchase-orders/${po.id}/submit`, {});
  const approved = await ok('a.manager', 'POST', `/procurement/purchase-orders/${po.id}/approve`, {});
  const grn = await ok('a.keeper', 'POST', '/procurement/goods-receipts', {
    poId: approved.id,
    receiptDate: iso(-receivedDaysAgo),
    lines: lots.map((l, i) => ({
      poLineId: approved.lines[i].id,
      receivedQty: String(l.qty),
      batchNo: l.batchNo,
      mfgDate: iso(-receivedDaysAgo - 30),
      expiryDate: iso(l.expiresIn),
    })),
  });
  const received = await ok('a.keeper', 'POST', `/procurement/goods-receipts/${grn.id}/receive`, {});
  const bill = await ok('a.accountant', 'POST', '/procurement/purchase-bills', {
    supplierId,
    branchId,
    supplierInvoiceNo: invoiceNo,
    invoiceDate: iso(-receivedDaysAgo),
    lines: lots.map((l, i) => ({ grnLineId: received.lines[i].id, qty: String(l.qty), rate: String(l.product.cost) })),
  });
  const posted = await ok('a.accountant', 'POST', `/procurement/purchase-bills/${bill.id}/post`, {});
  return posted.id as string;
}
async function purchases(c: Ctx): Promise<Map<string, string>> {
  const have = (await ok<{ items: { id: string; name: string }[] }>('a.owner', 'GET', '/procurement/suppliers?limit=200')).items;
  const ids = new Map<string, string>();
  for (const sp of SUPPLIERS) {
    let id = have.find((x) => x.name === sp.name)?.id;
    if (!id) id = (await ok('a.owner', 'POST', '/procurement/suppliers', { name: sp.name, gstin: sp.gstin, stateCode: '27', creditDays: 30 })).id as string;
    ids.set(sp.name, id);
  }
  const billNos = new Set(
    (await ok<{ items: { supplierInvoiceNo: string }[] }>('a.owner', 'GET', '/procurement/purchase-bills?limit=200')).items.map((x) => x.supplierInvoiceNo),
  );
  // the shop's regular stock: bought 100 days ago for the history window, long dated (2027-28), enough to cover the sales that follow. MAIN buys on bills (order -> receipt -> bill, approved by
  // the manager, who sees only MAIN); SATARA, which only the owner can see in full, starts from an opening balance of its own (no bill, so nothing there to return to a supplier).
  let n = 0;
  for (const sp of SUPPLIERS) {
    const lots = (branch: 'main' | 'satara'): Lot[] =>
      c.products
        .filter((p) => sp.categories.includes(p.category))
        .map((p) => {
          const share = branch === 'main' ? 0.65 : 0.35;
          const need = p.perDay * Math.max(1, p.trend) * 105 * share;
          return {
            product: p,
            branch,
            qty: Math.max(6, Math.ceil(need * 1.25)),
            expiresIn: 420 + between(0, 300),
            batchNo: `${branch === 'main' ? 'M' : 'S'}${p.code.slice(5, 9)}-${between(100, 999)}`,
          };
        });
    const invoiceNo = `KP/M/${++n}/26`;
    if (!billNos.has(invoiceNo)) await purchase(c, ids.get(sp.name)!, 'main', lots('main'), 100, invoiceNo);
  }
  const open = await guard.query(`SELECT 1 FROM inventory.stock_movement WHERE tenant_id = $1 AND warehouse_id = $2 AND source_type <> 'seed' LIMIT 1`, [
    TENANT_A.tenant,
    c.wh.satara,
  ]);
  if (open.rows.length === 0) {
    const lines = SUPPLIERS.flatMap((sp) =>
      c.products
        .filter((p) => sp.categories.includes(p.category))
        .map((p) => ({
          skuId: p.id,
          batchNo: `S${p.code.slice(5, 9)}-${between(100, 999)}`,
          expiryDate: iso(420 + between(0, 300)),
          qty: String(Math.max(6, Math.ceil(p.perDay * Math.max(1, p.trend) * 105 * 0.35 * 1.25))),
          unitCost: String(p.cost),
        })),
    );
    await ok('a.owner', 'POST', '/inventory/opening', { warehouseId: c.wh.satara, asOnDate: iso(-100), lines });
  }
  log('3 suppliers; MAIN stock bought on 3 posted bills (100 days ago), SATARA stock opened (100 days ago)');
  return ids;
}

// ---- 3. customers -----------------------------------------------------------------------------------------------------------------------------------------------
interface Cust {
  id: string;
  name: string;
  village: string;
  credit: boolean;
  /** stops buying this many days before today (churn), or null */
  lapsedFor: number | null;
}
const VILLAGES = ['Wadgaon', 'Koregaon', 'Rahimatpur', 'Umbraj', 'Malkapur', 'Targaon', 'Kusur', 'Masur'];
const FIRST = [
  'Ramesh',
  'Suresh',
  'Ganesh',
  'Dnyaneshwar',
  'Balasaheb',
  'Sanjay',
  'Vilas',
  'Prakash',
  'Anil',
  'Sunil',
  'Mahesh',
  'Dattatray',
  'Shivaji',
  'Baban',
  'Nitin',
  'Rajendra',
  'Santosh',
  'Vitthal',
  'Pandurang',
  'Bhaskar',
  'Ashok',
  'Tukaram',
  'Madhukar',
  'Yuvraj',
  'Sachin',
  'Kailas',
  'Mohan',
  'Haribhau',
  'Raghunath',
  'Uttam',
];
const LAST = ['Patil', 'Jadhav', 'Pawar', 'More', 'Shinde', 'Kale', 'Deshmukh', 'Bhosale', 'Gaikwad', 'Chavan'];
async function customers(): Promise<Cust[]> {
  for (const t of [TENANT_A, TENANT_B])
    for (const [code, name, svc] of [
      ['TRANSACTIONAL', 'Service messages', true],
      ['PROMOTIONAL', 'Promotional messages', false],
    ] as const)
      await guard.query(`INSERT INTO customer.consent_purpose (tenant_id, code, name, required_for_service) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [
        t.tenant,
        code,
        name,
        svc,
      ]);
  const have = new Map(
    (await ok<{ items: { id: string; name: string; mobile: string }[] }>('a.owner', 'GET', '/customers?limit=500')).items.map((x) => [x.name, x.id]),
  );
  const list: Cust[] = [];
  for (let i = 0; i < 30; i++) {
    const name = `${FIRST[i]} ${LAST[i % LAST.length]}`;
    const village = VILLAGES[i % VILLAGES.length]!;
    let id = have.get(name);
    if (!id)
      id = (
        await ok('a.owner', 'POST', '/customers', {
          name,
          mobile: `98${String(76540000 + i * 137).padStart(8, '0')}`,
          village,
          district: 'Satara',
          stateCode: '27',
          language: i % 3 === 0 ? 'mr' : 'hi',
          consents: [
            { purpose: 'TRANSACTIONAL', channel: 'SMS', granted: true },
            ...(i % 10 < 7 ? [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] : []),
          ],
        })
      ).id as string;
    list.push({ id, name, village, credit: i < 10, lapsedFor: i >= 10 && i < 16 ? 50 + i * 3 : null });
  }
  // credit customers: a limit and Net 30 terms
  const terms = (await ok<{ items: { id: string; name: string }[] }>('a.owner', 'GET', '/credit/terms')).items;
  const net30 = terms.find((t) => t.name === 'Net 30')?.id ?? (await ok('a.owner', 'POST', '/credit/terms', { name: 'Net 30', kind: 'NET_DAYS', days: 30 })).id;
  for (const c of list.filter((x) => x.credit)) {
    const cur = await ok<{ account: { creditLimit: string | null; version: number } }>('a.owner', 'GET', `/customers/${c.id}/credit`);
    if (!cur.account.creditLimit || Number(cur.account.creditLimit) === 0) {
      const cust = await ok<{ version: number }>('a.owner', 'GET', `/customers/${c.id}`);
      await ok(
        'a.owner',
        'PUT',
        `/customers/${c.id}/credit-limit`,
        { creditLimit: String(between(5, 15) * 10000), termId: net30 },
        { 'If-Match': `"${cust.version}"` },
      );
    }
  }
  log(
    `${list.length} customers (${list.filter((x) => x.credit).length} on credit, ${list.filter((x) => x.lapsedFor !== null).length} who stopped buying) in ${VILLAGES.length} villages`,
  );
  return list;
}

// ---- 4. sales history -------------------------------------------------------------------------------------------------------------------------------------------
async function salesHistory(c: Ctx, custs: Cust[], days: number): Promise<void> {
  const old = await ok<{ items: unknown[] }>('a.owner', 'GET', `/sales/invoices?limit=1&to=${iso(-30)}`);
  if (old.items.length > 0) {
    log('older sales invoices already exist: history skipped');
    return;
  }
  let made = 0;
  let skipped = 0;
  let credit = 0;
  for (let ago = days; ago >= 0; ago--) {
    const date = iso(-ago);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday: the shop is quieter, market day (Thursday) is busier
    const busy = dow === 4 ? 1.7 : dow === 0 ? 0.5 : 1;
    for (const branch of ['main', 'satara'] as const) {
      rand = rng(Number(date.replaceAll('-', '')) * 2 + (branch === 'main' ? 0 : 1)); // each day and branch is its own sequence, so a day looks the same however far back the run starts
      const n = Math.round((branch === 'main' ? 4.5 : 3) * busy + rand() * 2);
      for (let k = 0; k < n; k++) {
        // products weighted by their daily demand, which drifts from the start of the window towards today (seasonality)
        const weights = c.products.map((p) => p.perDay * (1 + (p.trend - 1) * ((days - ago) / days)));
        const total = weights.reduce((x, y) => x + y, 0);
        const lines: { skuId: string; warehouseId: string; qty: string }[] = [];
        for (let l = 0, count = between(1, 3); l < count; l++) {
          let r = rand() * total;
          let i = 0;
          while (i < weights.length - 1 && r > weights[i]!) r -= weights[i++]!;
          const p = c.products[i]!;
          if (lines.some((x) => x.skuId === p.id)) continue;
          const bulky = p.uom === 'BAG' || p.uom === 'PKT';
          lines.push({ skuId: p.id, warehouseId: c.wh[branch], qty: String(p.price > 1500 ? between(1, 2) : bulky ? between(1, 6) : between(1, 3)) });
        }
        const active = custs.filter((x) => x.lapsedFor === null || ago > x.lapsedFor);
        const registered = rand() < 0.6;
        const cust = registered ? pick(active) : null;
        const onCredit = cust?.credit === true && rand() < 0.45;
        const base = { branchId: c.branches[branch], invoiceDate: date, ...(cust ? { customerId: cust.id } : {}), lines };
        const user: User = onCredit || branch === 'satara' ? 'a.owner' : 'a.cashier';
        let tenders: { mode: string; amount: string; reference?: string }[];
        if (onCredit) {
          tenders = rand() < 0.5 ? [] : [{ mode: 'CASH', amount: String(between(5, 30) * 100) }];
        } else if (rand() < 0.2) {
          const pv = await call<{ total?: string; summary?: { total: string } }>(user, 'POST', '/sales/invoices/preview', base);
          const t = pv.body?.total ?? pv.body?.summary?.total;
          tenders = t ? [{ mode: 'UPI', amount: t, reference: `UPI${made}${ago}${k}` }] : [{ mode: 'CASH', amount: '1000000' }];
        } else tenders = [{ mode: 'CASH', amount: '1000000' }];
        const r = await call(user, 'POST', '/sales/invoices', { ...base, tenders }, {}, `demo-sale-${date}-${branch}-${k}`);
        if (r.status < 300) {
          made++;
          if (onCredit) credit++;
        } else {
          skipped++;
          if (skipped <= 3) log(`a sale was refused (${r.status}): ${JSON.stringify(r.body).slice(0, 260)}`);
        }
      }
    }
    if (ago % 15 === 0) log(`  sales to ${date}: ${made} invoices so far`);
  }
  log(`${made} sales invoices over ${days} days (${credit} on credit), ${skipped} refused (out of stock or a rule)`);
}

// ---- 5. money in and out, and stock that will expire -----------------------------------------------------------------------------------------------------------
async function receipts(c: Ctx, custs: Cust[]): Promise<void> {
  const have = await ok<{ items: unknown[] }>('a.owner', 'GET', '/receipts?limit=1');
  if (have.items.length === 0) {
    let n = 0;
    for (const [i, cu] of custs.filter((x) => x.credit).entries()) {
      const credit = await ok<{ account: { outstanding: string } }>('a.owner', 'GET', `/customers/${cu.id}/credit`);
      const owed = Number(credit.account.outstanding);
      const share = i % 3 === 0 ? 0.6 : i % 3 === 1 ? 0.2 : 0; // a third pay most, a third a little, a third nothing: the overdue list and the collection plan have people on them
      if (share === 0 || owed < 500) continue;
      await ok('a.accountant', 'POST', '/receipts', {
        customerId: cu.id,
        branchId: c.branches.main,
        receiptDate: iso(-between(3, 20)),
        modeCode: i % 2 === 0 ? 'CASH' : 'UPI',
        amount: String(Math.floor((owed * share) / 100) * 100),
      });
      n++;
    }
    log(`${n} customer receipts against their dues`);
  }
  const paid = await ok<{ items: unknown[] }>('a.owner', 'GET', '/procurement/supplier-payments?limit=1');
  if (paid.items.length === 0) {
    const bills = (
      await ok<{ items: { id: string; supplierId: string; branchId: string; outstanding: string }[] }>('a.owner', 'GET', '/procurement/purchase-bills?limit=50')
    ).items;
    const b = bills[0];
    if (b) {
      await ok('a.accountant', 'POST', '/procurement/supplier-payments', {
        supplierId: b.supplierId,
        branchId: b.branchId,
        paymentDate: iso(-60),
        modeCode: 'CASH',
        amount: '400000',
        allocations: [{ billId: b.id, amount: '400000' }],
      });
      log('1 supplier payment (the rest of the bills stay payable)');
    }
  }
}
/** Stock received two days ago that will not sell in time: 20, 45 and 90 days left, and one lot that has already expired. Bought on bills (MAIN) so a return to the supplier can be drafted. */
async function expiringLots(c: Ctx, ids: Map<string, string>): Promise<void> {
  const billNos = new Set(
    (await ok<{ items: { supplierInvoiceNo: string }[] }>('a.owner', 'GET', '/procurement/purchase-bills?limit=200')).items.map((x) => x.supplierInvoiceNo),
  );
  const prod = (code: string): Product => c.products.find((p) => p.code === code)!;
  const plan: [string, string, Lot[]][] = [
    ['KP/M/R1/26', SUPPLIERS[0]!.name, [{ product: prod('DEMO-ZINC'), branch: 'main', qty: 300, expiresIn: 90, batchNo: 'XZN-90D' }]],
    [
      'KP/M/R2/26',
      SUPPLIERS[1]!.name,
      [
        { product: prod('DEMO-GROWTH'), branch: 'main', qty: 45, expiresIn: 10, batchNo: 'XGR-EXP' },
        { product: prod('DEMO-VERM'), branch: 'main', qty: 500, expiresIn: 700, batchNo: 'XVE-SURPLUS' },
      ],
    ],
    [
      'KP/M/R3/26',
      SUPPLIERS[2]!.name,
      [
        { product: prod('DEMO-IMIDA'), branch: 'main', qty: 90, expiresIn: 20, batchNo: 'XIM-20D' },
        { product: prod('DEMO-MANCO'), branch: 'main', qty: 130, expiresIn: 45, batchNo: 'XMA-45D' },
      ],
    ],
  ];
  for (const [no, supplier, lots] of plan) if (!billNos.has(no)) await purchase(c, ids.get(supplier)!, 'main', lots, 2, no);
  // the growth booster lot was bought with 10 days left; move its date back so it is already expired (batch dates are insert-only, so dev-only, triggers off)
  const conn = await guard.connect();
  try {
    await conn.query('SET session_replication_role = replica');
    await conn.query(`UPDATE inventory.batch SET expiry_date = $2::date WHERE tenant_id = $1 AND batch_no = 'XGR-EXP'`, [TENANT_A.tenant, iso(-8)]);
  } finally {
    await conn.query('SET session_replication_role = DEFAULT');
    conn.release();
  }
  log('recent lots with 20, 45 and 90 days left, one lot already expired, and a surplus of vermicompost at MAIN');
}

// ---- 6. the AI side: a scan, and proposals that people can read, approve and turn into drafts -----------------------------------------------------------------
/** One step that may legitimately say "nothing to propose" or "already there": it is reported, never fatal. */
async function attempt(label: string, user: User, method: string, path: string, body?: unknown): Promise<any> {
  const r = await call(user, method, path, body);
  log(`  ${label}: ${r.status < 300 ? 'ok' : `${r.status} ${String((r.body as any)?.detail ?? (r.body as any)?.title ?? '').slice(0, 110)}`}`);
  return r.status < 300 ? r.body : null;
}
async function aiShowcase(c: Ctx, custs: Cust[]): Promise<void> {
  log('AI: scheduled scan and proposals');
  const run = await attempt('daily scan, digest, drift, accuracy, credit, price and quality snapshots, weekly insights', 'a.owner', 'POST', '/ai/jobs/run', {});
  void run;
  for (const [name, branchId] of [
    ['MAIN', c.branches.main],
    ['SATARA', c.branches.satara],
  ] as const) {
    await attempt(`${name}: reorder basket proposals`, 'a.owner', 'POST', '/ai/reorder/basket', { branch: branchId });
    const plan = await ok<{ items: { batchId: string; action: string; skuName: string; purchaseReturn: unknown; discountPct: number | null }[] }>(
      'a.owner',
      'GET',
      `/ai/stock/expiry-plan?branch=${branchId}&withinDays=120`,
    );
    log(`  ${name}: expiry plan has ${plan.items.length} batches at risk (${plan.items.map((x) => `${x.skuName.split(' ')[0]}:${x.action}`).join(', ')})`);
    for (const it of plan.items) {
      if (it.action === 'DISCOUNT')
        await attempt(`${name}: expiry discount for ${it.skuName}`, 'a.owner', 'POST', '/ai/recommendations/expiry-discount', {
          batch: it.batchId,
          branch: branchId,
        });
      else if (it.action === 'RETURN_OR_TRANSFER') {
        if (it.purchaseReturn)
          await attempt(`${name}: purchase-return DRAFT proposal for ${it.skuName}`, 'a.owner', 'POST', '/ai/recommendations/expiry-return', {
            batch: it.batchId,
            branch: branchId,
          });
        await attempt(`${name}: expiry transfer for ${it.skuName}`, 'a.owner', 'POST', '/ai/recommendations/expiry-transfer', {
          batch: it.batchId,
          branch: branchId,
        });
      }
    }
  }
  // the franchise wants at least 12 percent margin: products priced under it get a price proposal (UC-262)
  const st = await ok<{ version: number; minMarginPct: number | null }>('a.owner', 'GET', '/ai/settings');
  if (st.minMarginPct === null)
    log(`  minimum margin 12 percent: ${(await call('a.owner', 'PUT', '/ai/settings', { minMarginPct: 12 }, { 'If-Match': String(st.version) })).status}`);
  for (const code of ['DEMO-UREA', 'DEMO-DAP', 'DEMO-ZINC', 'DEMO-VERM'])
    await attempt(`price proposal for ${code}`, 'a.owner', 'POST', '/ai/recommendations/price-revision', {
      product: c.products.find((p) => p.code === code)!.id,
      branch: c.branches.main,
    });
  const verm = c.products.find((p) => p.code === 'DEMO-VERM')!;
  const tp = await ok<{ transfers: { fromBranchId: string; toBranchId: string }[] }>('a.owner', 'GET', `/ai/branches/transfer-plan?product=${verm.id}`);
  if (tp.transfers[0])
    await attempt('branch transfer proposal for vermicompost', 'a.owner', 'POST', '/ai/recommendations/transfer', {
      product: verm.id,
      fromBranch: tp.transfers[0].fromBranchId,
      toBranch: tp.transfers[0].toBranchId,
    });
  // a win-back campaign for the customers who stopped buying, approved by a second person, and a message draft made from it by the AI flow (nothing is queued or sent)
  const drafts = await ok<{ items: { name: string }[] }>('a.owner', 'GET', '/ai/campaigns/drafts');
  if (!drafts.items.some((d) => d.name === 'Win back lapsed farmers')) {
    const d = await attempt('campaign draft for lapsed customers', 'a.owner', 'POST', '/ai/campaigns/drafts', {
      name: 'Win back lapsed farmers',
      channel: 'SMS',
      states: ['INACTIVE', 'AT_RISK'],
    });
    if (d) {
      const dec = await attempt('campaign draft approved by the manager', 'a.manager', 'POST', `/ai/campaigns/drafts/${d.id}/decision`, {
        decision: 'APPROVED',
        note: 'consent checked, text is fine',
      });
      if (dec?.approvedIds?.length) {
        const rec = await attempt('message proposal from the approved campaign', 'a.owner', 'POST', '/ai/recommendations/campaign-message', {
          campaignDraft: d.id,
          branch: c.branches.main,
        });
        if (rec) {
          const ap = await attempt('  approved', 'a.owner', 'POST', `/ai/actions/${rec.id}/approve`, { payloadHash: rec.payloadHash });
          if (ap?.token)
            await attempt('  message DRAFT made (not queued, not sent)', 'a.owner', 'POST', `/ai/actions/${rec.id}/execute`, { approvalToken: ap.token });
        }
      }
    }
  }
  // one purchase-return proposal is carried through approval so a purchase-return DRAFT exists in procurement
  const recs = await ok<{ items: { id: string; kind: string; status: string; payloadHash: string }[] }>('a.owner', 'GET', '/ai/recommendations?limit=100');
  const ret = recs.items.find((r) => r.kind === 'procurement.return' && r.status === 'PRESENTED');
  const madeDrafts = await ok<{ items: unknown[] }>('a.owner', 'GET', '/procurement/purchase-return-drafts');
  if (ret && madeDrafts.items.length === 0) {
    const ap = await attempt('purchase-return proposal approved', 'a.owner', 'POST', `/ai/actions/${ret.id}/approve`, { payloadHash: ret.payloadHash });
    if (ap?.token)
      await attempt('  purchase return DRAFT made (nothing moved)', 'a.owner', 'POST', `/ai/actions/${ret.id}/execute`, { approvalToken: ap.token });
  }
  void custs;
}

// ---- 7. a dealer price list, and a second franchise (to show that each sees only its own) -----------------------------------------------------------------------------
async function priceList(c: Ctx): Promise<void> {
  const have = (await ok<{ items: { id: string; code: string; status: string }[] }>('a.owner', 'GET', '/price-lists')).items.find((l) => l.code === 'DEALER26');
  if (have && have.status !== 'DRAFT') return;
  const l = have
    ? await ok('a.owner', 'GET', `/price-lists/${have.id}`)
    : await ok('a.owner', 'POST', '/price-lists', { code: 'DEALER26', name: 'Dealer price list 2026', kind: 'DEALER' });
  const items = c.products.filter((p) => p.category !== 'Seeds').map((p) => ({ skuId: p.id, price: String(Math.round(p.price * 0.94)) }));
  const withItems = await ok('a.owner', 'PUT', `/price-lists/${l.id}/items`, { items }, { 'If-Match': `"${l.version}"` });
  await ok('a.owner', 'POST', `/price-lists/${l.id}/publish`, { effectiveFrom: iso(0) }, { 'If-Match': `"${withItems.version}"` });
  log('a published dealer price list (6 percent under retail)');
}
async function demoB(): Promise<void> {
  const old = await ok<{ items: unknown[] }>('b.owner', 'GET', '/sales/invoices?limit=1');
  if (old.items.length > 0) return;
  const cats = (await ok<{ items: { id: string; name: string }[] }>('b.owner', 'GET', '/product-categories')).items;
  const uoms = (await ok<{ items: { id: string; code: string }[] }>('b.owner', 'GET', '/uoms')).items;
  const make = async (code: string, name: string, cat: string, price: number): Promise<string> => {
    const have = (await ok<{ items: { id: string; code: string }[] }>('b.owner', 'GET', '/products?limit=200')).items.find((x) => x.code === code);
    if (have) return have.id;
    return (
      await ok('b.owner', 'POST', '/products', {
        code,
        name,
        categoryId: cats.find((x) => x.name === cat)!.id,
        baseUomId: uoms.find((u) => u.code === 'PC')!.id,
        mrp: String(Math.round(price * 1.1)),
        sellingPrice: String(price),
        taxCode: 'EXEMPT',
        hsnCode: '8424',
        hsnConfirmed: true,
        batchTracked: true,
        expiryTracked: true,
      })
    ).id as string;
  };
  const ids = [
    await make('SHOP-B-SPRAY', 'Hand Sprayer 2L', 'Farm Implements and Tools', 380),
    await make('SHOP-B-DRIP', 'Drip Emitter Pack', 'Irrigation', 220),
    await make('SHOP-B-GLOVE', 'Farm Gloves Pair', 'Others', 90),
  ];
  await backdate(TENANT_B.tenant, ids);
  const wh = TENANT_B.warehouse;
  await ok('b.owner', 'POST', '/inventory/opening', {
    warehouseId: wh,
    asOnDate: iso(-30),
    lines: ids.map((skuId, i) => ({ skuId, batchNo: `B-${i + 1}`, expiryDate: iso(900), qty: '200', unitCost: String([300, 170, 60][i]) })),
  });
  let n = 0;
  for (let ago = 20; ago >= 0; ago--)
    for (let k = 0; k < 2; k++) {
      const r = await call(
        'b.cashier',
        'POST',
        '/sales/invoices',
        {
          branchId: TENANT_B.branch,
          invoiceDate: iso(-ago),
          tenders: [{ mode: 'CASH', amount: '100000' }],
          lines: [{ skuId: ids[(ago + k) % 3]!, warehouseId: wh, qty: String(1 + ((ago + k) % 3)) }],
        },
        {},
        `demo-b-sale-${ago}-${k}`,
      );
      if (r.status < 300) n++;
    }
  log(`demo-b: 3 products, opening stock and ${n} sales (a different franchise: demo-a cannot see any of it)`);
}

await ensureAccounts();
const s = await setup();
const suppliers = await purchases(s);
void suppliers;
const custs = await customers();
await salesHistory(s, custs, Number(process.env.DEMO_DAYS ?? 90));
await receipts(s, custs);
await expiringLots(s, suppliers);
await priceList(s);
await demoB();
await aiShowcase(s, custs);
log(`taxes, branches (MAIN, SATARA), godowns and ${s.products.length} products are in place`);

await guard.end();
log(
  'done: sign in at http://localhost:5173 as a.owner / a.manager / a.cashier / a.keeper / a.accountant (b.owner / b.cashier for the other franchise), password Agro360#dev',
);
