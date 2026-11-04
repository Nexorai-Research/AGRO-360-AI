import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { CONSENT_CHANNELS, CONSENT_PURPOSES, nameKey, normName, parseCategory, parseConsents, parseCustomer } from '../domain/customer.ts';
import type { CustomerInput } from '../domain/customer.ts';
import { assertId, audit, emit, fieldError, ilike, lock, nextCounter, notFound, staleVersion } from './common.ts';

// UC-141 registration, UC-112 search and quick add, UC-144 categories, UC-147 consent, UC-154 duplicate detection (detection only; merge is not built).

export interface CategoryView {
  id: string;
  name: string;
  defaultCreditDays: number | null;
  loyaltyEligible: boolean;
  isWalkIn: boolean;
  status: string;
  version: number;
}
const CCOLS = `id, name, default_credit_days, loyalty_eligible, is_walk_in, status, version`;
const cview = (r: Record<string, unknown>): CategoryView => ({
  id: r.id as string,
  name: r.name as string,
  defaultCreditDays: r.default_credit_days as number | null,
  loyaltyEligible: r.loyalty_eligible as boolean,
  isWalkIn: r.is_walk_in as boolean,
  status: r.status as string,
  version: r.version as number,
});
export async function listCategories(tx: Tx): Promise<CategoryView[]> {
  return (await tx.query(`SELECT ${CCOLS} FROM customer.category ORDER BY name`)).rows.map(cview);
}
export async function createCategory(tx: Tx, body: unknown): Promise<CategoryView> {
  const i = parseCategory(body, 'create');
  const id = uuidv7();
  const dup = await tx.query(`SELECT 1 FROM customer.category WHERE name_key = $1`, [nameKey(i.name)]);
  if (dup.rowCount) throw fieldError('name', 'a category with this name exists', 'DUPLICATE');
  await tx.query(
    `INSERT INTO customer.category (tenant_id, id, name, name_key, default_credit_days, loyalty_eligible) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
    [id, i.name, nameKey(i.name), i.defaultCreditDays ?? null, i.loyaltyEligible ?? true],
  );
  await audit(tx, 'customer.category.create', 'customer.category', id, { name: i.name });
  return cview((await tx.query(`SELECT ${CCOLS} FROM customer.category WHERE id = $1`, [id])).rows[0]!);
}
export async function updateCategory(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<CategoryView> {
  assertId(id, 'category');
  const i = parseCategory(body, 'update');
  const cur = await tx.query(`SELECT ${CCOLS} FROM customer.category WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound('category');
  if (cur.rows[0].version !== expectedVersion) throw staleVersion(cur.rows[0].version);
  const n = {
    name: i.name ?? cur.rows[0].name,
    days: i.defaultCreditDays !== undefined ? i.defaultCreditDays : cur.rows[0].default_credit_days,
    loy: i.loyaltyEligible ?? cur.rows[0].loyalty_eligible,
    st: i.status ?? cur.rows[0].status,
  };
  if (i.name) {
    const dup = await tx.query(`SELECT 1 FROM customer.category WHERE name_key = $1 AND id <> $2`, [nameKey(i.name), id]);
    if (dup.rowCount) throw fieldError('name', 'a category with this name exists', 'DUPLICATE');
  }
  await tx.query(
    `UPDATE customer.category SET name = $2, name_key = $3, default_credit_days = $4, loyalty_eligible = $5, status = $6, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, n.name, nameKey(n.name), n.days, n.loy, n.st],
  );
  await audit(tx, 'customer.category.update', 'customer.category', id, { fields: Object.keys(i) });
  return cview((await tx.query(`SELECT ${CCOLS} FROM customer.category WHERE id = $1`, [id])).rows[0]!);
}

export interface CustomerView {
  id: string;
  code: string;
  name: string;
  mobile: string | null;
  altMobile: string | null;
  sharedMobile: boolean;
  village: string | null;
  taluka: string | null;
  district: string | null;
  stateCode: string | null;
  pin: string | null;
  categoryId: string | null;
  categoryName: string | null;
  language: string;
  gstin: string | null;
  status: string;
  version: number;
}
const COLS = `c.id, c.code, c.name, c.mobile, c.alt_mobile, c.shared_mobile, c.village, c.taluka, c.district, c.state_code, c.pin, c.category_id, k.name AS category_name, c.language, c.gstin, c.status, c.version`;
const FROM = `customer.customer c LEFT JOIN customer.category k ON k.tenant_id = c.tenant_id AND k.id = c.category_id`;
const view = (r: Record<string, unknown>): CustomerView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  mobile: r.mobile as string | null,
  altMobile: r.alt_mobile as string | null,
  sharedMobile: r.shared_mobile as boolean,
  village: r.village as string | null,
  taluka: r.taluka as string | null,
  district: r.district as string | null,
  stateCode: r.state_code as string | null,
  pin: r.pin as string | null,
  categoryId: r.category_id as string | null,
  categoryName: r.category_name as string | null,
  language: r.language as string,
  gstin: r.gstin as string | null,
  status: r.status as string,
  version: r.version as number,
});

export async function getCustomer(tx: Tx, id: string): Promise<CustomerView> {
  assertId(id, 'customer');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE c.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('customer');
  return view(r.rows[0]);
}
/** UC-112: search by mobile, name, village or code. */
export async function searchCustomers(tx: Tx, f: { q?: string; categoryId?: string; status?: string; limit?: number } = {}): Promise<CustomerView[]> {
  const p: unknown[] = [];
  const where: string[] = [];
  if (f.q?.trim()) {
    p.push(ilike(f.q.trim()));
    where.push(`(c.name ILIKE $${p.length} OR c.mobile LIKE $${p.length} OR c.village ILIKE $${p.length} OR c.code ILIKE $${p.length})`);
  }
  if (f.categoryId) {
    p.push(f.categoryId);
    where.push(`c.category_id::text = $${p.length}`);
  }
  if (f.status) {
    p.push(f.status);
    where.push(`c.status = $${p.length}`);
  }
  p.push(Math.min(Math.max(f.limit ?? 50, 1), 500));
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.name LIMIT $${p.length}`, p);
  return r.rows.map(view);
}

async function checkDuplicates(tx: Tx, i: CustomerInput, exceptId?: string): Promise<void> {
  if (i.mobile && !i.sharedMobile) {
    const r = await tx.query(
      `SELECT id, code, name FROM customer.customer WHERE mobile = $1 AND NOT shared_mobile AND ($2::uuid IS NULL OR id <> $2) LIMIT 5`,
      [i.mobile, exceptId ?? null],
    );
    if (r.rows.length)
      throw new DomainError('DUPLICATE_MOBILE', 'a customer with this mobile exists; open it, or send sharedMobile=true for a family phone', {
        matches: r.rows,
      });
  }
  if (!i.confirmDuplicate && i.name && i.village) {
    const r = await tx.query(
      `SELECT id, code, name FROM customer.customer WHERE name_norm = $1 AND lower(village) = lower($2) AND ($3::uuid IS NULL OR id <> $3) LIMIT 5`,
      [normName(i.name), i.village, exceptId ?? null],
    );
    if (r.rows.length)
      throw new DomainError('DUPLICATE_WARNING', 'a customer with the same name in this village exists; send confirmDuplicate=true to create it anyway', {
        matches: r.rows,
      });
  }
}

export async function createCustomer(tx: Tx, body: unknown, mode: 'create' | 'quick' = 'create'): Promise<CustomerView> {
  const i = parseCustomer(body, mode);
  await lock(tx, 'customer');
  await checkDuplicates(tx, i);
  let categoryId = i.categoryId ?? null;
  if (categoryId) {
    const c = await tx.query(`SELECT status FROM customer.category WHERE id = $1`, [categoryId]);
    if (!c.rows[0]) throw fieldError('categoryId', 'is not a category of this franchise');
    if (c.rows[0].status !== 'ACTIVE') throw fieldError('categoryId', 'the category is inactive');
  } else if (mode === 'quick') {
    categoryId = (await tx.query<{ id: string }>(`SELECT id FROM customer.category WHERE name_key = 'small farmer' AND status = 'ACTIVE'`)).rows[0]?.id ?? null;
  }
  const id = uuidv7();
  const code = `CUS-${String(await nextCounter(tx, 'CUSTOMER')).padStart(5, '0')}`;
  const state = i.stateCode ?? (i.gstin ? i.gstin.slice(0, 2) : null);
  await tx.query(
    `INSERT INTO customer.customer (tenant_id, id, code, name, name_norm, mobile, alt_mobile, shared_mobile, village, taluka, district, state_code, pin, category_id, language, gstin, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      id,
      code,
      i.name,
      normName(i.name),
      i.mobile ?? null,
      i.altMobile ?? null,
      i.sharedMobile ?? false,
      i.village ?? null,
      i.taluka ?? null,
      i.district ?? null,
      state,
      i.pin ?? null,
      categoryId,
      i.language ?? 'en',
      i.gstin ?? null,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'customer.create', 'customer.customer', id, { code });
  await emit(tx, 'Customer', id, 'CustomerCreated', { customerId: id, code });
  return getCustomer(tx, id);
}

export async function updateCustomer(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<CustomerView> {
  assertId(id, 'customer');
  const i = parseCustomer(body, 'update');
  await lock(tx, 'customer');
  const cur = await getCustomer(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const m = { ...cur, ...i } as CustomerView & CustomerInput;
  await checkDuplicates(
    tx,
    { name: m.name, mobile: m.mobile, sharedMobile: i.sharedMobile ?? cur.sharedMobile, village: m.village, confirmDuplicate: true },
    id,
  );
  const state = m.stateCode ?? (m.gstin ? m.gstin.slice(0, 2) : null);
  if (m.gstin && state && m.gstin.slice(0, 2) !== state) throw fieldError('gstin', 'the first two digits must match the state code');
  await tx.query(
    `UPDATE customer.customer SET name=$2, name_norm=$3, mobile=$4, alt_mobile=$5, shared_mobile=$6, village=$7, taluka=$8, district=$9, state_code=$10, pin=$11, category_id=$12, language=$13, gstin=$14,
       version = version + 1, updated_at = now() WHERE id = $1`,
    [
      id,
      m.name,
      normName(m.name),
      m.mobile,
      m.altMobile,
      i.sharedMobile ?? cur.sharedMobile,
      m.village,
      m.taluka,
      m.district,
      state,
      m.pin,
      m.categoryId,
      m.language,
      m.gstin,
    ],
  );
  await audit(tx, 'customer.update', 'customer.customer', id, { fields: Object.keys(i) });
  return getCustomer(tx, id);
}

export async function setCustomerStatus(tx: Tx, id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<CustomerView> {
  assertId(id, 'customer');
  const r = await tx.query(`UPDATE customer.customer SET status = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING id`, [id, status]);
  if (!r.rows[0]) throw notFound('customer');
  await audit(tx, 'customer.status', 'customer.customer', id, { status });
  return getCustomer(tx, id);
}

/** A sale needs an existing ACTIVE customer; returns the facts the sale uses. */
export async function requireActiveCustomer(tx: Tx, id: string): Promise<CustomerView> {
  const c = await getCustomer(tx, id);
  if (c.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', 'the customer is inactive');
  return c;
}

/** UC-154 detection: customers sharing a mobile (without the family flag) or the same name in the same village. */
export async function findDuplicates(tx: Tx): Promise<{ reason: string; customers: { id: string; code: string; name: string }[] }[]> {
  const out: { reason: string; customers: { id: string; code: string; name: string }[] }[] = [];
  const a = await tx.query(
    `SELECT mobile AS k, json_agg(json_build_object('id', id, 'code', code, 'name', name)) AS c FROM customer.customer WHERE mobile IS NOT NULL GROUP BY mobile HAVING count(*) > 1`,
  );
  for (const x of a.rows) out.push({ reason: `same mobile ${x.k}`, customers: x.c });
  const b = await tx.query(
    `SELECT name_norm || '/' || lower(village) AS k, json_agg(json_build_object('id', id, 'code', code, 'name', name)) AS c FROM customer.customer WHERE village IS NOT NULL GROUP BY name_norm, lower(village) HAVING count(*) > 1`,
  );
  for (const x of b.rows) out.push({ reason: `same name and village`, customers: x.c });
  return out;
}

// ---- UC-147 consent ---------------------------------------------------------------------------------------------------------------------
export interface ConsentView {
  purpose: string;
  channel: string;
  granted: boolean;
  source: string;
  capturedAt: string;
}
export async function getConsents(tx: Tx, customerId: string): Promise<{ current: ConsentView[]; history: ConsentView[] }> {
  await getCustomer(tx, customerId);
  const h = await tx.query(
    `SELECT purpose, channel, granted, source, captured_at FROM customer.consent WHERE customer_id = $1 ORDER BY captured_at DESC, id DESC`,
    [customerId],
  );
  const history = h.rows.map((x) => ({
    purpose: x.purpose,
    channel: x.channel,
    granted: x.granted,
    source: x.source,
    capturedAt: new Date(x.captured_at).toISOString(),
  }));
  const seen = new Set<string>();
  const current: ConsentView[] = [];
  for (const x of history) {
    const k = `${x.purpose}/${x.channel}`;
    if (!seen.has(k)) {
      seen.add(k);
      current.push(x);
    }
  }
  // no row = no consent (promotional defaults to off)
  for (const p of CONSENT_PURPOSES)
    for (const c of CONSENT_CHANNELS) if (!seen.has(`${p}/${c}`)) current.push({ purpose: p, channel: c, granted: false, source: 'DEFAULT', capturedAt: '' });
  return { current, history };
}
export async function setConsents(tx: Tx, customerId: string, body: unknown): Promise<{ current: ConsentView[]; history: ConsentView[] }> {
  const list = parseConsents(body);
  await getCustomer(tx, customerId);
  for (const c of list)
    await tx.query(
      `INSERT INTO customer.consent (tenant_id, id, customer_id, purpose, channel, granted, source, captured_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7)`,
      [uuidv7(), customerId, c.purpose, c.channel, c.granted, c.source, tx.ctx.actorId],
    );
  await audit(tx, 'customer.consent', 'customer.customer', customerId, { changes: list.length });
  await emit(tx, 'Customer', customerId, 'CustomerConsentChanged', { customerId, changes: list.length });
  return getConsents(tx, customerId);
}

/** Does the customer currently consent to this purpose on this channel? Messaging (M14) must ask this before sending. */
export async function hasConsent(tx: Tx, customerId: string, purpose: string, channel: string): Promise<boolean> {
  const r = await tx.query<{ granted: boolean }>(
    `SELECT granted FROM customer.consent WHERE customer_id = $1 AND purpose = $2 AND channel = $3 ORDER BY captured_at DESC, id DESC LIMIT 1`,
    [customerId, purpose, channel],
  );
  return r.rows[0]?.granted ?? false;
}

/** M08 provisioner (UC-003): the default categories of D-UC-144 for a new franchise. Structural type: M01's registry accepts any object of this shape. */
export const customerProvisioner: { key: string; templateVersion: string; run(tx: Tx): Promise<void> } = {
  key: 'customer.defaults',
  templateVersion: '1',
  async run(tx: Tx) {
    for (const [name, days, loy, walk] of [
      ['Small Farmer', null, true, false],
      ['Large Farmer', null, true, false],
      ['Dealer', null, false, false],
      ['FPO', null, true, false],
      ['Institution', null, false, false],
      ['Walk-in', 0, false, true],
    ] as const)
      await tx.query(
        `INSERT INTO customer.category (tenant_id, id, name, name_key, default_credit_days, loyalty_eligible, is_walk_in) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id, name_key) DO NOTHING`,
        [uuidv7(), name, nameKey(name), days, loy, walk],
      );
  },
};
