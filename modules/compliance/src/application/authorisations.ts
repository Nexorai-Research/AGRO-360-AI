import { Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, fieldError, notFound } from './common.ts';

// UC-317 manufacturer and dealer authorisation evidence. A letter covers a manufacturer and/or a brand (with a scope note and territory) for a validity period. A purchase of a product with no
// current authorisation gets a WARNING (UC-317-OD-01 is open: warn or block), never a silent pass.

export interface AuthorisationView {
  id: string;
  manufacturerId: string | null;
  manufacturerName: string | null;
  brandId: string | null;
  brandName: string | null;
  scopeNote: string | null;
  territory: string | null;
  validFrom: string;
  validTo: string;
  documentRef: string;
  status: 'ACTIVE' | 'REVOKED';
  current: boolean;
  version: number;
}
const SELECT = `SELECT a.id::text, a.manufacturer_id::text, m.name AS mname, a.brand_id::text, b.name AS bname, a.scope_note, a.territory, to_char(a.valid_from,'YYYY-MM-DD') AS vf,
       to_char(a.valid_to,'YYYY-MM-DD') AS vt, a.document_ref, a.status, a.version,
       (a.status = 'ACTIVE' AND a.valid_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date AND a.valid_to >= (now() AT TIME ZONE 'Asia/Kolkata')::date) AS cur
  FROM compliance.dealer_authorisation a LEFT JOIN catalogue.manufacturer m ON m.tenant_id = a.tenant_id AND m.id = a.manufacturer_id LEFT JOIN catalogue.brand b ON b.tenant_id = a.tenant_id AND b.id = a.brand_id`;
const view = (x: Record<string, unknown>): AuthorisationView => ({
  id: x.id as string,
  manufacturerId: (x.manufacturer_id as string | null) ?? null,
  manufacturerName: (x.mname as string | null) ?? null,
  brandId: (x.brand_id as string | null) ?? null,
  brandName: (x.bname as string | null) ?? null,
  scopeNote: (x.scope_note as string | null) ?? null,
  territory: (x.territory as string | null) ?? null,
  validFrom: x.vf as string,
  validTo: x.vt as string,
  documentRef: x.document_ref as string,
  status: x.status as 'ACTIVE' | 'REVOKED',
  current: x.cur as boolean,
  version: x.version as number,
});

export async function listAuthorisations(tx: Tx): Promise<AuthorisationView[]> {
  return (await tx.query(`${SELECT} ORDER BY coalesce(m.name, b.name), a.valid_to DESC`)).rows.map(view);
}

export async function createAuthorisation(tx: Tx, body: unknown, userId?: string): Promise<AuthorisationView> {
  const r = new Reader(body, ['manufacturerId', 'brandId', 'scopeNote', 'territory', 'validFrom', 'validTo', 'documentRef']);
  const mid = r.uuid('manufacturerId', { nullable: true });
  const bid = r.uuid('brandId', { nullable: true });
  const scope = r.str('scopeNote', { max: 300, nullable: true });
  const terr = r.str('territory', { max: 120, nullable: true });
  const vf = r.date('validFrom', { required: true });
  const vt = r.date('validTo', { required: true });
  const doc = r.str('documentRef', { max: 200, required: true });
  if (!mid && !bid) r.fail('manufacturerId', 'name a manufacturer or a brand');
  if (vf && vt && vt < vf) r.fail('validTo', 'cannot be before the start date');
  r.done();
  if (mid && !(await tx.query(`SELECT 1 FROM catalogue.manufacturer WHERE id = $1`, [mid])).rows[0])
    throw fieldError('manufacturerId', 'manufacturer not found');
  if (bid && !(await tx.query(`SELECT 1 FROM catalogue.brand WHERE id = $1`, [bid])).rows[0]) throw fieldError('brandId', 'brand not found');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.dealer_authorisation (tenant_id, id, manufacturer_id, brand_id, scope_note, territory, valid_from, valid_to, document_ref, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7::date, $8, $9)`,
    [id, mid ?? null, bid ?? null, scope ?? null, terr ?? null, vf, vt, doc, userId ?? null],
  );
  await audit(tx, 'compliance.authorisation.create', 'compliance.dealer_authorisation', id, { manufacturerId: mid, brandId: bid });
  return (await listAuthorisations(tx)).find((x) => x.id === id)!;
}

export async function revokeAuthorisation(tx: Tx, id: string): Promise<AuthorisationView> {
  assertId(id, 'authorisation');
  const u = await tx.query(
    `UPDATE compliance.dealer_authorisation SET status = 'REVOKED', version = version + 1 WHERE id = $1 AND status = 'ACTIVE' RETURNING id`,
    [id],
  );
  if (!u.rows[0]) throw notFound('active authorisation');
  await audit(tx, 'compliance.authorisation.revoke', 'compliance.dealer_authorisation', id);
  return (await listAuthorisations(tx)).find((x) => x.id === id)!;
}

export interface AuthWarning {
  skuId: string;
  skuCode: string;
  message: string;
}
/** Warnings for a purchase order: products of a manufacturer or brand that has no valid authorisation letter on the date. Products with no manufacturer or brand are skipped. */
export async function authorisationWarnings(tx: Tx, skuIds: readonly string[], onDate: string): Promise<AuthWarning[]> {
  if (!skuIds.length) return [];
  const r = await tx.query(
    `SELECT s.id::text AS sku_id, s.code, coalesce(b.name, m.name) AS who,
            EXISTS (SELECT 1 FROM compliance.dealer_authorisation a WHERE a.tenant_id = s.tenant_id AND a.status = 'ACTIVE' AND a.valid_from <= $2::date AND a.valid_to >= $2::date
                      AND ((a.brand_id IS NOT NULL AND a.brand_id = s.brand_id) OR (a.brand_id IS NULL AND a.manufacturer_id IS NOT NULL AND a.manufacturer_id = coalesce(s.manufacturer_id, b.manufacturer_id)))) AS ok
       FROM catalogue.sku s LEFT JOIN catalogue.brand b ON b.tenant_id = s.tenant_id AND b.id = s.brand_id LEFT JOIN catalogue.manufacturer m ON m.tenant_id = s.tenant_id AND m.id = coalesce(s.manufacturer_id, b.manufacturer_id)
      WHERE s.id = ANY($1::uuid[]) AND (s.brand_id IS NOT NULL OR s.manufacturer_id IS NOT NULL)`,
    [[...new Set(skuIds)], onDate],
  );
  return r.rows.filter((x) => !x.ok).map((x) => ({ skuId: x.sku_id, skuCode: x.code, message: `no valid dealer authorisation for ${x.who} on ${onDate}` }));
}
