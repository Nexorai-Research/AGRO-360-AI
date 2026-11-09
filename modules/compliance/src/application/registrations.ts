import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, notFound, staleVersion, today } from './common.ts';
import { getSettings } from './settings.ts';

// UC-316 product registration status. The number is checked for FORMAT only (never legality). Status at a date: SUSPENDED, EXPIRED (past valid_to), EXPIRING (within the longest alert lead time),
// else ACTIVE. A product that has at least one registration record is sellable only while one of them is ACTIVE or EXPIRING; products with no record are not covered by this check.

export type RegStatus = 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'SUSPENDED' | 'NOT_STARTED';
export function regStatus(r: { validFrom: string; validTo: string; suspended: boolean }, onDate: string, leadDays: number): RegStatus {
  if (r.suspended) return 'SUSPENDED';
  if (onDate < r.validFrom) return 'NOT_STARTED';
  if (onDate > r.validTo) return 'EXPIRED';
  const days = Math.round((Date.parse(`${r.validTo}T00:00:00Z`) - Date.parse(`${onDate}T00:00:00Z`)) / 86_400_000);
  return days <= leadDays ? 'EXPIRING' : 'ACTIVE';
}

export interface RegistrationView {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  regNumber: string;
  issuingAuthority: string | null;
  validFrom: string;
  validTo: string;
  documentRef: string | null;
  suspended: boolean;
  suspendedReason: string | null;
  status: RegStatus;
  version: number;
}
const COLS = `r.id::text, r.sku_id::text, s.code, s.name, r.reg_number, r.issuing_authority, to_char(r.valid_from,'YYYY-MM-DD') AS vf, to_char(r.valid_to,'YYYY-MM-DD') AS vt, r.document_ref, r.suspended, r.suspended_reason, r.version`;
const FROM = `FROM compliance.product_registration r JOIN catalogue.sku s ON s.tenant_id = r.tenant_id AND s.id = r.sku_id`;
const view = (x: Record<string, unknown>, onDate: string, lead: number): RegistrationView => ({
  id: x.id as string,
  skuId: x.sku_id as string,
  skuCode: x.code as string,
  skuName: x.name as string,
  regNumber: x.reg_number as string,
  issuingAuthority: (x.issuing_authority as string | null) ?? null,
  validFrom: x.vf as string,
  validTo: x.vt as string,
  documentRef: (x.document_ref as string | null) ?? null,
  suspended: x.suspended as boolean,
  suspendedReason: (x.suspended_reason as string | null) ?? null,
  status: regStatus({ validFrom: x.vf as string, validTo: x.vt as string, suspended: x.suspended as boolean }, onDate, lead),
  version: x.version as number,
});
const lead = async (tx: Tx): Promise<number> => Math.max(...(await getSettings(tx)).docAlertDays, 0);

export async function listRegistrations(tx: Tx, f: { status?: string; skuId?: string; onDate?: string } = {}): Promise<RegistrationView[]> {
  const d = f.onDate ?? (await today(tx));
  const l = await lead(tx);
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE ($1::uuid IS NULL OR r.sku_id = $1) ORDER BY s.code, r.valid_to DESC`, [f.skuId ?? null]);
  const all = r.rows.map((x) => view(x, d, l));
  return f.status ? all.filter((x) => x.status === f.status!.toUpperCase()) : all;
}

export async function createRegistration(tx: Tx, body: unknown, userId?: string): Promise<RegistrationView> {
  const r = new Reader(body, ['skuId', 'regNumber', 'issuingAuthority', 'validFrom', 'validTo', 'documentRef']);
  const skuId = r.uuid('skuId', { required: true });
  const regNumber = r.str('regNumber', { min: 3, max: 60, required: true, pattern: /^[A-Za-z0-9 ./()_-]+$/, msg: 'letters, digits and . / ( ) _ - only' });
  const auth = r.str('issuingAuthority', { max: 200, nullable: true });
  const vf = r.date('validFrom', { required: true });
  const vt = r.date('validTo', { required: true });
  const doc = r.str('documentRef', { max: 200, nullable: true });
  if (vf && vt && vt < vf) r.fail('validTo', 'cannot be before the start date');
  r.done();
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId])).rows[0]) throw fieldError('skuId', 'product not found');
  const id = uuidv7();
  try {
    await tx.query(
      `INSERT INTO compliance.product_registration (tenant_id, id, sku_id, reg_number, issuing_authority, valid_from, valid_to, document_ref, created_by)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6::date, $7, $8)`,
      [id, skuId, regNumber, auth ?? null, vf, vt, doc ?? null, userId ?? null],
    );
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', `registration ${regNumber} already exists for this product`);
    throw e;
  }
  await audit(tx, 'compliance.registration.create', 'compliance.product_registration', id, { skuId, regNumber });
  return (await listRegistrations(tx)).find((x) => x.id === id)!;
}

async function change(
  tx: Tx,
  id: string,
  version: number,
  sql: string,
  params: unknown[],
  action: string,
  detail: Record<string, unknown>,
): Promise<RegistrationView> {
  assertId(id, 'registration');
  const u = await tx.query(
    `UPDATE compliance.product_registration SET ${sql}, version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING id`,
    [id, version, ...params],
  );
  if (!u.rows[0]) {
    const cur = await tx.query<{ version: number }>(`SELECT version FROM compliance.product_registration WHERE id = $1`, [id]);
    if (!cur.rows[0]) throw notFound('registration');
    throw staleVersion(cur.rows[0].version);
  }
  await audit(tx, action, 'compliance.product_registration', id, detail);
  await emit(tx, 'compliance.product_registration', id, 'RegistrationStatusChanged', { id, action });
  return (await listRegistrations(tx)).find((x) => x.id === id)!;
}

export async function renewRegistration(tx: Tx, id: string, body: unknown, version: number): Promise<RegistrationView> {
  const r = new Reader(body, ['validTo', 'documentRef']);
  const vt = r.date('validTo', { required: true });
  const doc = r.str('documentRef', { max: 200, nullable: true });
  r.done();
  return change(tx, id, version, `valid_to = $3::date, document_ref = coalesce($4, document_ref)`, [vt, doc ?? null], 'compliance.registration.renew', {
    validTo: vt,
  });
}
export async function suspendRegistration(tx: Tx, id: string, body: unknown, version: number): Promise<RegistrationView> {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  return change(tx, id, version, `suspended = true, suspended_reason = $3`, [reason], 'compliance.registration.suspend', { reason });
}
export async function restoreRegistration(tx: Tx, id: string, version: number): Promise<RegistrationView> {
  return change(tx, id, version, `suspended = false, suspended_reason = NULL`, [], 'compliance.registration.restore', {});
}

/** Blocks the sale of a product whose registrations have all lapsed or are suspended. Products with no registration record are outside this check. */
export async function assertRegistrationsValid(tx: Tx, skuIds: readonly string[], onDate: string): Promise<void> {
  if (!skuIds.length) return;
  const l = await lead(tx);
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE r.sku_id = ANY($1::uuid[])`, [[...new Set(skuIds)]]);
  const by = new Map<string, RegistrationView[]>();
  for (const x of r.rows) {
    const v = view(x, onDate, l);
    by.set(v.skuId, [...(by.get(v.skuId) ?? []), v]);
  }
  const bad: { skuCode: string; status: string }[] = [];
  for (const regs of by.values())
    if (!regs.some((g) => g.status === 'ACTIVE' || g.status === 'EXPIRING'))
      bad.push({ skuCode: regs[0]!.skuCode, status: regs.map((g) => g.status).join('/') });
  if (bad.length)
    throw new DomainError('REGISTRATION_LAPSED', `registration lapsed for: ${bad.map((b) => `${b.skuCode} (${b.status.toLowerCase()})`).join(', ')}`, {
      products: bad,
    });
}
