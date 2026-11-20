import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { taxRateOn } from '#org';
import { MAX_CATEGORY_LEVEL, parseCategory } from '../domain/catalogue.ts';
import type { CategoryInput } from '../domain/catalogue.ts';
import { audit, businessToday, emit, fieldError, lockCatalogue, notFound, staleVersion } from './common.ts';

// UC-046 Product category hierarchy: up to 4 levels, names unique among siblings, defaults that products inherit (HSN, tax category, batch, expiry, regulated type).
// A category that holds products is never deleted - it is MERGED into another (products and sub-categories move, the source stays as a MERGED record).

export interface CategoryView {
  id: string;
  parentId: string | null;
  name: string;
  level: number;
  sortOrder: number;
  defaultHsn: string | null;
  defaultTaxCode: string | null;
  batchRequired: boolean;
  expiryRequired: boolean;
  regulatedType: string;
  status: 'ACTIVE' | 'MERGED';
  mergedIntoId: string | null;
  version: number;
  productCount: number;
  childCount: number;
}
const COLS = `c.id, c.parent_id, c.name, c.level, c.sort_order, c.default_hsn, c.default_tax_code, c.batch_required, c.expiry_required, c.regulated_type, c.status, c.merged_into_id, c.version,
  (SELECT count(*) FROM catalogue.sku s WHERE s.tenant_id = c.tenant_id AND s.category_id = c.id)::int AS product_count,
  (SELECT count(*) FROM catalogue.category k WHERE k.tenant_id = c.tenant_id AND k.parent_id = c.id AND k.status = 'ACTIVE')::int AS child_count`;
const view = (r: Record<string, unknown>): CategoryView => ({
  id: r.id as string,
  parentId: r.parent_id as string | null,
  name: r.name as string,
  level: r.level as number,
  sortOrder: r.sort_order as number,
  defaultHsn: r.default_hsn as string | null,
  defaultTaxCode: r.default_tax_code as string | null,
  batchRequired: r.batch_required as boolean,
  expiryRequired: r.expiry_required as boolean,
  regulatedType: r.regulated_type as string,
  status: r.status as 'ACTIVE' | 'MERGED',
  mergedIntoId: r.merged_into_id as string | null,
  version: r.version as number,
  productCount: r.product_count as number,
  childCount: r.child_count as number,
});

/** Flat list in tree order (parents before children, siblings newest first, categories created together by sort order, then name); the screen folds it into a tree. */
export async function listCategories(tx: Tx, o: { includeMerged?: boolean } = {}): Promise<CategoryView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM catalogue.category c ${o.includeMerged ? '' : `WHERE c.status = 'ACTIVE'`} ORDER BY c.level, c.created_at DESC, c.sort_order, lower(c.name)`,
  );
  const rows = r.rows.map(view);
  const byParent = new Map<string | null, CategoryView[]>();
  for (const c of rows) byParent.set(c.parentId, [...(byParent.get(c.parentId) ?? []), c]);
  const out: CategoryView[] = [];
  const walk = (parent: string | null): void => {
    for (const c of byParent.get(parent) ?? []) {
      out.push(c);
      walk(c.id);
    }
  };
  walk(null);
  // merged categories whose parent is not listed still show (flat) when asked for
  for (const c of rows) if (!out.includes(c)) out.push(c);
  return out;
}
export async function getCategory(tx: Tx, id: string): Promise<CategoryView> {
  const r = await tx.query(`SELECT ${COLS} FROM catalogue.category c WHERE c.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('category');
  return view(r.rows[0]);
}

async function siblingTaken(tx: Tx, parentId: string | null, name: string, exceptId?: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM catalogue.category WHERE status = 'ACTIVE' AND parent_id IS NOT DISTINCT FROM $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`,
    [parentId, name, exceptId ?? null],
  );
  return (r.rowCount ?? 0) > 0;
}
async function activeParent(tx: Tx, parentId: string): Promise<CategoryView> {
  const p = await tx.query(`SELECT ${COLS} FROM catalogue.category c WHERE c.id = $1`, [parentId]);
  if (!p.rows[0]) throw fieldError('parentId', 'parent category not found');
  const v = view(p.rows[0]);
  if (v.status !== 'ACTIVE') throw fieldError('parentId', 'a merged category cannot have children');
  return v;
}
function checkFlags(batch: boolean, expiry: boolean): void {
  if (expiry && !batch) throw fieldError('expiryRequired', 'an expiring product must also be batch tracked (expiry dates live on batches)');
}

/** A default tax category must be one the franchise has configured (Settings > Tax); otherwise every product made from it would fail later. */
async function assertTaxCode(tx: Tx, code: string | null | undefined): Promise<void> {
  if (!code) return;
  try {
    await taxRateOn(tx, code, await businessToday(tx));
  } catch (e) {
    if (e instanceof DomainError && e.code === 'TAX_RATE_NOT_FOUND')
      throw fieldError('defaultTaxCode', `${code} is not a configured tax category (Settings > Tax)`);
    throw e;
  }
}

export async function createCategory(tx: Tx, body: unknown): Promise<CategoryView> {
  const input = parseCategory(body, 'create');
  await lockCatalogue(tx, 'category');
  const parent = input.parentId ? await activeParent(tx, input.parentId) : null;
  await assertTaxCode(tx, input.defaultTaxCode);
  const level = (parent?.level ?? 0) + 1;
  if (level > MAX_CATEGORY_LEVEL) throw fieldError('parentId', `categories can be nested up to ${MAX_CATEGORY_LEVEL} levels`);
  if (await siblingTaken(tx, parent?.id ?? null, input.name!)) throw fieldError('name', 'another category with this name exists at this level', 'DUPLICATE');
  // PROPOSED (M04-OD-02): a new sub-category starts with its parent's defaults unless the caller states its own.
  const batch = input.batchRequired ?? parent?.batchRequired ?? false;
  const expiry = input.expiryRequired ?? parent?.expiryRequired ?? false;
  checkFlags(batch, expiry);
  const sort =
    input.sortOrder ??
    (
      await tx.query<{ n: number }>(`SELECT coalesce(max(sort_order), 0) + 10 AS n FROM catalogue.category WHERE parent_id IS NOT DISTINCT FROM $1`, [
        parent?.id ?? null,
      ])
    ).rows[0]!.n;
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.category (tenant_id, id, parent_id, name, level, sort_order, default_hsn, default_tax_code, batch_required, expiry_required, regulated_type)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      parent?.id ?? null,
      input.name,
      level,
      sort,
      input.defaultHsn ?? parent?.defaultHsn ?? null,
      input.defaultTaxCode ?? parent?.defaultTaxCode ?? null,
      batch,
      expiry,
      input.regulatedType ?? parent?.regulatedType ?? 'NONE',
    ],
  );
  await audit(tx, 'catalogue.category.create', 'catalogue.category', id, { name: input.name, level });
  await emit(tx, 'catalogue.category', id, 'CategoryChanged', { categoryId: id, change: 'created' });
  return getCategory(tx, id);
}

/** Height of the subtree below `id` (0 = no children) - decides whether a move would push a descendant below level 4. */
async function subtreeHeight(tx: Tx, id: string): Promise<number> {
  const r = await tx.query<{ h: number }>(
    `WITH RECURSIVE t(id, depth) AS (SELECT id, 0 FROM catalogue.category WHERE id = $1 UNION ALL SELECT c.id, t.depth + 1 FROM catalogue.category c JOIN t ON c.parent_id = t.id WHERE c.status = 'ACTIVE')
     SELECT max(depth)::int AS h FROM t`,
    [id],
  );
  return r.rows[0]?.h ?? 0;
}
async function isDescendant(tx: Tx, ancestorId: string, maybeChildId: string): Promise<boolean> {
  const r = await tx.query(
    `WITH RECURSIVE t(id) AS (SELECT id FROM catalogue.category WHERE id = $1 UNION ALL SELECT c.id FROM catalogue.category c JOIN t ON c.parent_id = t.id) SELECT 1 FROM t WHERE id = $2`,
    [ancestorId, maybeChildId],
  );
  return (r.rowCount ?? 0) > 0;
}
/** Re-levels a subtree after its root moved. Levels follow parent+1; the deferred database check proves the result at commit. */
async function relevel(tx: Tx, rootId: string): Promise<void> {
  await tx.query(
    `WITH RECURSIVE t(id, lvl) AS (
       SELECT id, level::int FROM catalogue.category WHERE id = $1
       UNION ALL SELECT c.id, t.lvl + 1 FROM catalogue.category c JOIN t ON c.parent_id = t.id)
     UPDATE catalogue.category c SET level = t.lvl, updated_at = now() FROM t WHERE c.id = t.id AND c.id <> $1`,
    [rootId],
  );
}

export async function updateCategory(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<CategoryView> {
  const patch = parseCategory(body, 'patch');
  await lockCatalogue(tx, 'category');
  const cur = (await tx.query(`SELECT ${COLS} FROM catalogue.category c WHERE c.id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('category');
  const c = view(cur);
  if (c.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'a merged category cannot be edited');
  if (c.version !== expectedVersion) throw staleVersion(c.version);

  const next: CategoryInput = { ...patch };
  let parentId = c.parentId;
  let level = c.level;
  if (patch.parentId !== undefined && patch.parentId !== c.parentId) {
    parentId = patch.parentId;
    if (parentId) {
      if (parentId === id || (await isDescendant(tx, id, parentId)))
        throw fieldError('parentId', 'a category cannot be moved under itself or one of its own sub-categories');
      const p = await activeParent(tx, parentId);
      level = p.level + 1;
    } else level = 1;
    if (level + (await subtreeHeight(tx, id)) > MAX_CATEGORY_LEVEL) throw fieldError('parentId', `moving here would exceed ${MAX_CATEGORY_LEVEL} levels`);
  }
  const name = patch.name ?? c.name;
  if ((patch.name !== undefined || parentId !== c.parentId) && (await siblingTaken(tx, parentId, name, id)))
    throw fieldError('name', 'another category with this name exists at this level', 'DUPLICATE');
  const batch = patch.batchRequired ?? c.batchRequired;
  const expiry = patch.expiryRequired ?? c.expiryRequired;
  checkFlags(batch, expiry);
  if (next.defaultTaxCode !== undefined && next.defaultTaxCode !== c.defaultTaxCode) await assertTaxCode(tx, next.defaultTaxCode);
  await tx.query(
    `UPDATE catalogue.category SET parent_id = $2, name = $3, level = $4, sort_order = $5, default_hsn = $6, default_tax_code = $7, batch_required = $8, expiry_required = $9,
            regulated_type = $10, version = version + 1, updated_at = now() WHERE id = $1`,
    [
      id,
      parentId,
      name,
      level,
      next.sortOrder ?? c.sortOrder,
      next.defaultHsn !== undefined ? next.defaultHsn : c.defaultHsn,
      next.defaultTaxCode !== undefined ? next.defaultTaxCode : c.defaultTaxCode,
      batch,
      expiry,
      next.regulatedType ?? c.regulatedType,
    ],
  );
  if (level !== c.level) await relevel(tx, id);
  await audit(tx, 'catalogue.category.update', 'catalogue.category', id, { fields: Object.keys(patch) });
  await emit(tx, 'catalogue.category', id, 'CategoryChanged', { categoryId: id, change: 'updated', fields: Object.keys(patch) });
  return getCategory(tx, id);
}

/** "Category with products cannot be deleted, only merged": an empty leaf may be removed; anything else must be merged. */
export async function deleteCategory(tx: Tx, id: string): Promise<void> {
  await lockCatalogue(tx, 'category');
  const c = await getCategory(tx, id);
  if (c.productCount > 0 || c.childCount > 0)
    throw new DomainError('CATEGORY_IN_USE', 'this category holds products or sub-categories; merge it into another category instead');
  const refs = await tx.query(
    `SELECT 1 FROM catalogue.category WHERE merged_into_id = $1 UNION ALL SELECT 1 FROM catalogue.product_group WHERE category_id = $1`,
    [id],
  );
  if (refs.rowCount) throw new DomainError('CATEGORY_IN_USE', 'this category is referenced by earlier merges or product groups; merge it instead');
  await tx.query(`DELETE FROM catalogue.category WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.category.delete', 'catalogue.category', id, { name: c.name });
  await emit(tx, 'catalogue.category', id, 'CategoryChanged', { categoryId: id, change: 'deleted' });
}

/** Merge `id` into `targetId`: products and sub-categories move to the target, the source becomes a MERGED record. */
export async function mergeCategory(tx: Tx, id: string, targetId: string): Promise<CategoryView> {
  if (id === targetId) throw fieldError('targetId', 'choose a different category to merge into');
  await lockCatalogue(tx, 'category');
  const src = await getCategory(tx, id);
  const dst = await getCategory(tx, targetId).catch(() => {
    throw fieldError('targetId', 'target category not found');
  });
  if (src.status !== 'ACTIVE' || dst.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'both categories must be active');
  if (await isDescendant(tx, id, targetId)) throw fieldError('targetId', 'cannot merge a category into one of its own sub-categories');
  const kids = await tx.query<{ id: string; name: string }>(`SELECT id, name FROM catalogue.category WHERE parent_id = $1 AND status = 'ACTIVE'`, [id]);
  for (const k of kids.rows)
    if (await siblingTaken(tx, targetId, k.name))
      throw new DomainError('DUPLICATE', `sub-category "${k.name}" already exists under the target; rename or merge it first`, {
        errors: [{ field: 'targetId', message: `"${k.name}" exists under the target` }],
      });
  for (const k of kids.rows)
    if (dst.level + 1 + (await subtreeHeight(tx, k.id)) > MAX_CATEGORY_LEVEL) throw fieldError('targetId', `merging would exceed ${MAX_CATEGORY_LEVEL} levels`);
  await tx.query(
    `UPDATE catalogue.category SET parent_id = $2, level = $3, version = version + 1, updated_at = now() WHERE parent_id = $1 AND status = 'ACTIVE'`,
    [id, targetId, dst.level + 1],
  );
  for (const k of kids.rows) await relevel(tx, k.id);
  const moved = await tx.query(`UPDATE catalogue.sku SET category_id = $2, version = version + 1, updated_at = now() WHERE category_id = $1`, [id, targetId]);
  await tx.query(`UPDATE catalogue.product_group SET category_id = $2, updated_at = now() WHERE category_id = $1`, [id, targetId]);
  await tx.query(`UPDATE catalogue.category SET status = 'MERGED', merged_into_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    targetId,
  ]);
  await audit(tx, 'catalogue.category.merge', 'catalogue.category', id, {
    into: targetId,
    productsMoved: moved.rowCount ?? 0,
    subCategoriesMoved: kids.rowCount ?? 0,
  });
  await emit(tx, 'catalogue.category', id, 'CategoryChanged', { categoryId: id, change: 'merged', into: targetId });
  return getCategory(tx, id);
}

/** Category defaults a new product inherits (UC-046 test "Product inherits category defaults on create"). */
export async function categoryDefaults(tx: Tx, id: string): Promise<CategoryView> {
  const c = await getCategory(tx, id).catch(() => {
    throw fieldError('categoryId', 'category not found');
  });
  if (c.status !== 'ACTIVE') throw fieldError('categoryId', 'category was merged; use the category it was merged into');
  return c;
}
