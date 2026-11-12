// UC-264 smart multilingual product search: the aliases (the seeded defaults and the franchise's own) and the ranking over the product list the API layer passes in. Persists in schema `ai`
// only. M15 imports no other module: the products come from a read-only port (the catalogue) called in the API layer, already limited to what the person may see.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { buildAliasIndex, checkAlias, searchProducts } from '../domain/search.ts';
import type { AliasPair, SearchDoc, SearchHit } from '../domain/search.ts';

const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

export interface AliasView {
  id: string | null;
  term: string;
  canonical: string;
  kind: string;
  /** DEFAULT = seeded for everyone, read-only; FRANCHISE = added by this franchise. */
  source: 'DEFAULT' | 'FRANCHISE';
  active: boolean;
  version: number | null;
}

export async function listAliases(tx: Tx, includeDefaults = true): Promise<AliasView[]> {
  const own = await tx.query<{ id: string; term: string; canonical: string; kind: string; active: boolean; version: number }>(
    `SELECT id, term, canonical, kind, active, version FROM ai.search_alias ORDER BY lower(canonical), lower(term)`,
  );
  const out: AliasView[] = own.rows.map((r) => ({ ...r, source: 'FRANCHISE' as const }));
  if (includeDefaults) {
    const d = await tx.query<{ term: string; canonical: string; kind: string }>(
      `SELECT term, canonical, kind FROM ai.search_alias_default ORDER BY canonical, term`,
    );
    for (const r of d.rows) out.push({ id: null, term: r.term, canonical: r.canonical, kind: r.kind, source: 'DEFAULT', active: true, version: null });
  }
  return out;
}

/** The franchise adds an alias ("term" means "canonical"). The same pair twice is refused (409). */
export async function addAlias(tx: Tx, body: Record<string, unknown>): Promise<AliasView> {
  for (const k of Object.keys(body)) if (!['term', 'canonical', 'kind'].includes(k)) throw fail(k, 'is not a known field');
  const c = checkAlias(body);
  if (c.errors.length) throw new DomainError('VALIDATION_FAILED', c.errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors: c.errors });
  const id = uuidv7();
  const dup = await tx.query(`SELECT 1 FROM ai.search_alias WHERE lower(btrim(term)) = lower($1) AND lower(btrim(canonical)) = lower($2)`, [
    c.term,
    c.canonical,
  ]);
  if (dup.rows.length) throw new DomainError('DUPLICATE', 'this alias already exists');
  await tx.query(`INSERT INTO ai.search_alias (tenant_id, id, kind, term, canonical, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    c.kind,
    c.term,
    c.canonical,
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, {
    action: 'ai.search_alias.add',
    targetType: 'ai.search_alias',
    targetId: id,
    detail: { term: c.term, canonical: c.canonical, kind: c.kind },
  });
  return { id, term: c.term, canonical: c.canonical, kind: c.kind, source: 'FRANCHISE', active: true, version: 1 };
}

/** Switches an own alias off or on (the default ones cannot be changed). Needs the version you saw. */
export async function setAliasActive(tx: Tx, id: string, active: boolean, expectedVersion: number): Promise<AliasView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'alias not found');
  const r = await tx.query<{ term: string; canonical: string; kind: string; version: number }>(
    `SELECT term, canonical, kind, version FROM ai.search_alias WHERE id = $1`,
    [id],
  );
  const cur = r.rows[0];
  if (!cur) throw new DomainError('NOT_FOUND', 'alias not found');
  if (cur.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the alias was changed by someone else; reload and try again');
  await tx.query(`UPDATE ai.search_alias SET active = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, active]);
  await writeAudit(tx, {
    action: 'ai.search_alias.set_active',
    targetType: 'ai.search_alias',
    targetId: id,
    detail: { term: cur.term, canonical: cur.canonical, active },
  });
  return { id, term: cur.term, canonical: cur.canonical, kind: cur.kind, source: 'FRANCHISE', active, version: cur.version + 1 };
}

async function activePairs(tx: Tx): Promise<AliasPair[]> {
  return (await listAliases(tx, true)).filter((a) => a.active).map((a) => ({ term: a.term, canonical: a.canonical, kind: a.kind }));
}

export interface ProductSearchResult {
  query: string;
  items: (SearchHit & { productId: string })[];
  /** How the ranking was made, for the screen. */
  method: string;
}
export const SEARCH_METHOD = 'sound-key + aliases + typo tolerance (search-1)';

/** Ranks the given products for what was typed. Pure over the products; reads only the aliases. */
export async function rankProducts(tx: Tx, query: string, docs: readonly SearchDoc[], limit = 20): Promise<ProductSearchResult> {
  const q = query.trim();
  if (q.length < 1 || q.length > 80) throw fail('q', '1 to 80 characters');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw fail('limit', '1 to 50');
  const idx = buildAliasIndex(await activePairs(tx));
  const hits = searchProducts(q, docs, idx, limit);
  return { query: q, items: hits.map((h) => ({ ...h, productId: h.id })), method: SEARCH_METHOD };
}
