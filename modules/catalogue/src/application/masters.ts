import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseBrand, parseIngredient, parseManufacturer, parseUom } from '../domain/catalogue.ts';
import type { ManufacturerInput } from '../domain/catalogue.ts';
import { audit, emit, fieldError, ilike, notFound, staleVersion } from './common.ts';

// Master data used by products: manufacturers and brands (UC-050), units of measure (UC-051) and the active-ingredient master (UC-054).

// ---- manufacturers -----------------------------------------------------------------------------------------------------------------------
export interface ManufacturerView {
  id: string;
  name: string;
  registrationNo: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  status: string;
  version: number;
}
const MCOLS = `id, name, registration_no, contact_name, phone, email, address, status, version`;
const mview = (r: Record<string, unknown>): ManufacturerView => ({
  id: r.id as string,
  name: r.name as string,
  registrationNo: r.registration_no as string | null,
  contactName: r.contact_name as string | null,
  phone: r.phone as string | null,
  email: r.email as string | null,
  address: r.address as string | null,
  status: r.status as string,
  version: r.version as number,
});
export async function listManufacturers(tx: Tx, o: { q?: string } = {}): Promise<ManufacturerView[]> {
  const r = await tx.query(`SELECT ${MCOLS} FROM catalogue.manufacturer WHERE ($1::text IS NULL OR name ILIKE $1) ORDER BY lower(name) LIMIT 1000`, [
    o.q ? ilike(o.q) : null,
  ]);
  return r.rows.map(mview);
}
export async function getManufacturer(tx: Tx, id: string): Promise<ManufacturerView> {
  const r = await tx.query(`SELECT ${MCOLS} FROM catalogue.manufacturer WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('manufacturer');
  return mview(r.rows[0]);
}
async function duplicateNames(tx: Tx, table: 'manufacturer' | 'brand', name: string, exceptId?: string): Promise<{ id: string; name: string }[]> {
  const r = await tx.query<{ id: string; name: string }>(
    `SELECT id, name FROM catalogue.${table} WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2) LIMIT 5`,
    [name, exceptId ?? null],
  );
  return r.rows;
}
/** UC-050 "duplicate name warning": the first attempt answers 409 DUPLICATE_WARNING with the matches; the caller repeats with confirmDuplicate to go ahead. */
function warnDuplicate(matches: { id: string; name: string }[], confirmed: boolean | undefined, what: string): void {
  if (matches.length > 0 && !confirmed)
    throw new DomainError('DUPLICATE_WARNING', `a ${what} with this name already exists; repeat with confirmDuplicate to create another`, { matches });
}
async function insertManufacturer(tx: Tx, input: ManufacturerInput): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.manufacturer (tenant_id, id, name, registration_no, contact_name, phone, email, address) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, input.name, input.registrationNo ?? null, input.contactName ?? null, input.phone ?? null, input.email ?? null, input.address ?? null],
  );
  return id;
}
export async function createManufacturer(tx: Tx, body: unknown): Promise<ManufacturerView> {
  const input = parseManufacturer(body, 'create');
  warnDuplicate(await duplicateNames(tx, 'manufacturer', input.name!), input.confirmDuplicate, 'manufacturer');
  const id = await insertManufacturer(tx, input);
  await audit(tx, 'catalogue.manufacturer.create', 'catalogue.manufacturer', id, { name: input.name });
  await emit(tx, 'catalogue.manufacturer', id, 'BrandChanged', { manufacturerId: id, change: 'created' });
  return getManufacturer(tx, id);
}
export async function updateManufacturer(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<ManufacturerView> {
  const p = parseManufacturer(body, 'patch');
  const cur = await getManufacturer(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (p.name !== undefined && p.name.toLowerCase() !== cur.name.toLowerCase())
    warnDuplicate(await duplicateNames(tx, 'manufacturer', p.name, id), p.confirmDuplicate, 'manufacturer');
  const n = { ...cur, ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'confirmDuplicate')) } as ManufacturerView;
  await tx.query(
    `UPDATE catalogue.manufacturer SET name = $2, registration_no = $3, contact_name = $4, phone = $5, email = $6, address = $7, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, n.name, n.registrationNo, n.contactName, n.phone, n.email, n.address],
  );
  await audit(tx, 'catalogue.manufacturer.update', 'catalogue.manufacturer', id, { fields: Object.keys(p).filter((k) => k !== 'confirmDuplicate') });
  await emit(tx, 'catalogue.manufacturer', id, 'BrandChanged', { manufacturerId: id, change: 'updated' });
  return getManufacturer(tx, id);
}

// ---- brands ------------------------------------------------------------------------------------------------------------------------------
export interface BrandView {
  id: string;
  name: string;
  manufacturerId: string | null;
  manufacturerName: string | null;
  marketingCompany: string | null;
  contactName: string | null;
  phone: string | null;
  registrationNo: string | null;
  status: string;
  version: number;
  productCount: number;
}
const BCOLS = `b.id, b.name, b.manufacturer_id, m.name AS manufacturer_name, b.marketing_company, b.contact_name, b.phone, b.registration_no, b.status, b.version,
  (SELECT count(*) FROM catalogue.sku s WHERE s.tenant_id = b.tenant_id AND s.brand_id = b.id)::int AS product_count`;
const BFROM = `catalogue.brand b LEFT JOIN catalogue.manufacturer m ON m.tenant_id = b.tenant_id AND m.id = b.manufacturer_id`;
const bview = (r: Record<string, unknown>): BrandView => ({
  id: r.id as string,
  name: r.name as string,
  manufacturerId: r.manufacturer_id as string | null,
  manufacturerName: r.manufacturer_name as string | null,
  marketingCompany: r.marketing_company as string | null,
  contactName: r.contact_name as string | null,
  phone: r.phone as string | null,
  registrationNo: r.registration_no as string | null,
  status: r.status as string,
  version: r.version as number,
  productCount: r.product_count as number,
});
export async function listBrands(tx: Tx, o: { q?: string; status?: string } = {}): Promise<BrandView[]> {
  const r = await tx.query(
    `SELECT ${BCOLS} FROM ${BFROM} WHERE ($1::text IS NULL OR b.name ILIKE $1) AND ($2::text IS NULL OR b.status = $2) ORDER BY lower(b.name) LIMIT 1000`,
    [o.q ? ilike(o.q) : null, o.status ?? null],
  );
  return r.rows.map(bview);
}
export async function getBrand(tx: Tx, id: string): Promise<BrandView> {
  const r = await tx.query(`SELECT ${BCOLS} FROM ${BFROM} WHERE b.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('brand');
  return bview(r.rows[0]);
}
async function requireManufacturer(tx: Tx, id: string): Promise<void> {
  const r = await tx.query(`SELECT status FROM catalogue.manufacturer WHERE id = $1`, [id]);
  if (!r.rows[0]) throw fieldError('manufacturerId', 'manufacturer not found');
}
export async function createBrand(tx: Tx, body: unknown): Promise<BrandView> {
  const input = parseBrand(body, 'create');
  warnDuplicate(await duplicateNames(tx, 'brand', input.name!), input.confirmDuplicate, 'brand');
  let manufacturerId = input.manufacturerId ?? null;
  if (manufacturerId) await requireManufacturer(tx, manufacturerId);
  if (input.manufacturer) {
    const dups = await duplicateNames(tx, 'manufacturer', input.manufacturer.name!);
    warnDuplicate(dups, input.manufacturer.confirmDuplicate ?? input.confirmDuplicate, 'manufacturer');
    manufacturerId = await insertManufacturer(tx, input.manufacturer);
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.brand (tenant_id, id, name, manufacturer_id, marketing_company, contact_name, phone, registration_no) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, input.name, manufacturerId, input.marketingCompany ?? null, input.contactName ?? null, input.phone ?? null, input.registrationNo ?? null],
  );
  await audit(tx, 'catalogue.brand.create', 'catalogue.brand', id, { name: input.name });
  await emit(tx, 'catalogue.brand', id, 'BrandChanged', { brandId: id, change: 'created' });
  return getBrand(tx, id);
}
export async function updateBrand(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<BrandView> {
  const p = parseBrand(body, 'patch');
  const cur = await getBrand(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (p.name !== undefined && p.name.toLowerCase() !== cur.name.toLowerCase())
    warnDuplicate(await duplicateNames(tx, 'brand', p.name, id), p.confirmDuplicate, 'brand');
  if (p.manufacturerId) await requireManufacturer(tx, p.manufacturerId);
  const n = {
    name: p.name ?? cur.name,
    manufacturerId: p.manufacturerId !== undefined ? p.manufacturerId : cur.manufacturerId,
    marketingCompany: p.marketingCompany !== undefined ? p.marketingCompany : cur.marketingCompany,
    contactName: p.contactName !== undefined ? p.contactName : cur.contactName,
    phone: p.phone !== undefined ? p.phone : cur.phone,
    registrationNo: p.registrationNo !== undefined ? p.registrationNo : cur.registrationNo,
    status: p.status ?? cur.status,
  };
  await tx.query(
    `UPDATE catalogue.brand SET name = $2, manufacturer_id = $3, marketing_company = $4, contact_name = $5, phone = $6, registration_no = $7, status = $8, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, n.name, n.manufacturerId, n.marketingCompany, n.contactName, n.phone, n.registrationNo, n.status],
  );
  await audit(tx, 'catalogue.brand.update', 'catalogue.brand', id, { fields: Object.keys(p).filter((k) => k !== 'confirmDuplicate') });
  await emit(tx, 'catalogue.brand', id, 'BrandChanged', { brandId: id, change: 'updated' });
  return getBrand(tx, id);
}

/** Deletes a manufacturer nobody refers to. One that brands or products still use is refused (switch it off instead). */
export async function deleteManufacturer(tx: Tx, id: string): Promise<void> {
  const cur = await getManufacturer(tx, id);
  const used = await tx.query(
    `SELECT 1 FROM catalogue.brand WHERE manufacturer_id = $1 UNION ALL SELECT 1 FROM catalogue.sku WHERE manufacturer_id = $1 LIMIT 1`,
    [id],
  );
  if (used.rowCount) throw new DomainError('MANUFACTURER_IN_USE', 'brands or products use this manufacturer; it cannot be deleted');
  await tx.query(`DELETE FROM catalogue.manufacturer WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.manufacturer.delete', 'catalogue.manufacturer', id, { name: cur.name });
}

// ---- units of measure ----------------------------------------------------------------------------------------------------------------------
export interface UomView {
  id: string;
  code: string;
  name: string;
  precision: number;
  active: boolean;
}
const ucols = `id, code, name, "precision", active`;
const uview = (r: Record<string, unknown>): UomView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  precision: r.precision as number,
  active: r.active as boolean,
});
export async function listUoms(tx: Tx): Promise<UomView[]> {
  return (await tx.query(`SELECT ${ucols} FROM catalogue.uom ORDER BY lower(code)`)).rows.map(uview);
}
export async function getUom(tx: Tx, id: string): Promise<UomView> {
  const r = await tx.query(`SELECT ${ucols} FROM catalogue.uom WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('unit');
  return uview(r.rows[0]);
}
export async function createUom(tx: Tx, body: unknown): Promise<UomView> {
  const input = parseUom(body, 'create');
  const exists = await tx.query(`SELECT 1 FROM catalogue.uom WHERE lower(code) = lower($1)`, [input.code]);
  if (exists.rowCount) throw fieldError('code', 'a unit with this code exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name, "precision") VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    id,
    input.code,
    input.name,
    input.precision ?? 3,
  ]);
  await audit(tx, 'catalogue.uom.create', 'catalogue.uom', id, { code: input.code });
  return getUom(tx, id);
}
/** The code is the unit's identity and never changes. A precision may only grow once products use the unit (shrinking would make existing quantities unrepresentable). */
export async function updateUom(tx: Tx, id: string, body: unknown): Promise<UomView> {
  const p = parseUom(body, 'patch');
  const cur = await getUom(tx, id);
  if (p.precision !== undefined && p.precision < cur.precision) {
    const used = await tx.query(
      `SELECT 1 FROM catalogue.sku WHERE base_uom_id = $1 OR pack_uom_id = $1 UNION ALL SELECT 1 FROM catalogue.sku_uom WHERE uom_id = $1 LIMIT 1`,
      [id],
    );
    if (used.rowCount) throw new DomainError('UNIT_LOCKED', 'the precision of a unit in use can only be increased');
  }
  if (p.active === false) {
    const used = await tx.query(`SELECT 1 FROM catalogue.sku WHERE base_uom_id = $1 AND status = 'ACTIVE' LIMIT 1`, [id]);
    if (used.rowCount) throw new DomainError('UNIT_LOCKED', 'active products use this unit as their base unit; it cannot be switched off');
  }
  await tx.query(`UPDATE catalogue.uom SET name = $2, "precision" = $3, active = $4 WHERE id = $1`, [
    id,
    p.name ?? cur.name,
    p.precision ?? cur.precision,
    p.active ?? cur.active,
  ]);
  await audit(tx, 'catalogue.uom.update', 'catalogue.uom', id, { fields: Object.keys(p) });
  return getUom(tx, id);
}

/** Deletes a unit that no product uses (as base, pack or alternate unit). A unit in use can only be switched off. */
export async function deleteUom(tx: Tx, id: string): Promise<void> {
  const cur = await getUom(tx, id);
  const used = await tx.query(
    `SELECT 1 FROM catalogue.sku WHERE base_uom_id = $1 OR pack_uom_id = $1 UNION ALL SELECT 1 FROM catalogue.sku_uom WHERE uom_id = $1 LIMIT 1`,
    [id],
  );
  if (used.rowCount) throw new DomainError('UNIT_LOCKED', 'products use this unit; it cannot be deleted');
  await tx.query(`DELETE FROM catalogue.uom WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.uom.delete', 'catalogue.uom', id, { code: cur.code });
}

// ---- ingredients (UC-054) -----------------------------------------------------------------------------------------------------------------
export interface IngredientView {
  id: string;
  name: string;
  banned: boolean;
  banReason: string | null;
  version: number;
}
const icols = `id, name, banned, ban_reason, version`;
const iview = (r: Record<string, unknown>): IngredientView => ({
  id: r.id as string,
  name: r.name as string,
  banned: r.banned as boolean,
  banReason: r.ban_reason as string | null,
  version: r.version as number,
});
export async function listIngredients(tx: Tx, o: { q?: string } = {}): Promise<IngredientView[]> {
  return (
    await tx.query(`SELECT ${icols} FROM catalogue.ingredient WHERE ($1::text IS NULL OR name ILIKE $1) ORDER BY lower(name) LIMIT 2000`, [
      o.q ? ilike(o.q) : null,
    ])
  ).rows.map(iview);
}
export async function getIngredient(tx: Tx, id: string): Promise<IngredientView> {
  const r = await tx.query(`SELECT ${icols} FROM catalogue.ingredient WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('ingredient');
  return iview(r.rows[0]);
}
export async function createIngredient(tx: Tx, body: unknown): Promise<IngredientView> {
  const input = parseIngredient(body, 'create');
  const dup = await tx.query(`SELECT 1 FROM catalogue.ingredient WHERE lower(name) = lower($1)`, [input.name]);
  if (dup.rowCount) throw fieldError('name', 'this ingredient already exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(`INSERT INTO catalogue.ingredient (tenant_id, id, name, banned, ban_reason) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    id,
    input.name,
    input.banned ?? false,
    input.banned ? (input.banReason ?? null) : null,
  ]);
  await audit(tx, 'catalogue.ingredient.create', 'catalogue.ingredient', id, { name: input.name, banned: input.banned ?? false });
  return getIngredient(tx, id);
}
/**
 * Banning or un-banning an ingredient. Active products that already contain a newly banned ingredient are NOT silently changed: the answer lists them so a person
 * decides (block sale, deactivate) - a ban must never be an invisible stock write.
 */
export async function updateIngredient(
  tx: Tx,
  id: string,
  body: unknown,
  expectedVersion: number,
): Promise<{ ingredient: IngredientView; affectedActiveProducts: { id: string; code: string; name: string }[] }> {
  const p = parseIngredient(body, 'patch');
  const cur = await getIngredient(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const banned = p.banned ?? cur.banned;
  const reason = banned ? (p.banReason !== undefined ? p.banReason : cur.banReason) : null;
  if (banned && !reason) throw fieldError('banReason', 'a reason is required when an ingredient is banned');
  if (p.name !== undefined && p.name.toLowerCase() !== cur.name.toLowerCase()) {
    const dup = await tx.query(`SELECT 1 FROM catalogue.ingredient WHERE lower(name) = lower($1) AND id <> $2`, [p.name, id]);
    if (dup.rowCount) throw fieldError('name', 'this ingredient already exists', 'DUPLICATE');
  }
  await tx.query(`UPDATE catalogue.ingredient SET name = $2, banned = $3, ban_reason = $4, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    p.name ?? cur.name,
    banned,
    reason,
  ]);
  await audit(tx, 'catalogue.ingredient.update', 'catalogue.ingredient', id, { banned, fields: Object.keys(p) });
  let affected: { id: string; code: string; name: string }[] = [];
  if (banned && !cur.banned) {
    affected = (
      await tx.query<{ id: string; code: string; name: string }>(
        `SELECT s.id, s.code, s.name FROM catalogue.sku s JOIN catalogue.sku_composition c ON c.tenant_id = s.tenant_id AND c.sku_id = s.id
          WHERE c.ingredient_id = $1 AND s.status = 'ACTIVE' ORDER BY s.code LIMIT 200`,
        [id],
      )
    ).rows;
    await emit(tx, 'catalogue.ingredient', id, 'IngredientBanned', { ingredientId: id, affectedProducts: affected.length });
  }
  return { ingredient: await getIngredient(tx, id), affectedActiveProducts: affected };
}
