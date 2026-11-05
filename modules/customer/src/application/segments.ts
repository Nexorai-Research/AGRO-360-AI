import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { MIN_COHORT, SEGMENT_FIELDS, parseSegment } from '../domain/privacy.ts';
import type { SegmentRule } from '../domain/privacy.ts';
import { assertId, audit, fieldError, nameKeyOf, notFound, staleVersion } from './common.ts';
import { consentState } from './customers.ts';

// UC-156 rule-based segmentation and UC-350 retention cohorts. A segment is a DEFINITION: membership is always computed from the rules, never stored, so a cohort can be reproduced from
// its rules at any time. Rules over M08's own data (crops, land, village, territory, category, language) compile to parameterised SQL; rules over purchases and dues are answered by the
// owning modules (`SegmentFacts`, supplied by the API) as sets of customer ids and intersected here. No rule can look at a sensitive attribute: the field list is closed.

export interface SegmentFacts {
  /** customers who bought a product of a category / a product within the last `days` days */
  purchased(tx: Tx, p: { categoryId?: string; skuId?: string; days: number }): Promise<Set<string>>;
  /** customers whose last purchase was more than `days` days ago (customers with no purchase at all are not included) */
  lastPurchaseOlderThan(tx: Tx, days: number): Promise<Set<string>>;
  /** customers whose purchases in the last 12 months add up to more than `amount` */
  purchaseValueGt(tx: Tx, amount: number): Promise<Set<string>>;
  /** customers whose open dues exceed `amount` */
  outstandingGt(tx: Tx, amount: number): Promise<Set<string>>;
  /** customers whose credit is on hold (true) or not (false) */
  creditHold(tx: Tx, hold: boolean): Promise<Set<string>>;
}

export interface SegmentView {
  id: string;
  name: string;
  rules: SegmentRule[];
  status: string;
  version: number;
  createdAt: string;
}
const COLS = `id, name, rules, status, version, created_at`;
const view = (r: Record<string, unknown>): SegmentView => ({
  id: r.id as string,
  name: r.name as string,
  rules: r.rules as SegmentRule[],
  status: r.status as string,
  version: r.version as number,
  createdAt: new Date(r.created_at as string).toISOString(),
});
export async function listSegments(tx: Tx): Promise<SegmentView[]> {
  return (await tx.query(`SELECT ${COLS} FROM customer.segment ORDER BY lower(name)`)).rows.map(view);
}
export async function getSegment(tx: Tx, id: string): Promise<SegmentView> {
  assertId(id, 'segment');
  const r = (await tx.query(`SELECT ${COLS} FROM customer.segment WHERE id = $1`, [id])).rows[0];
  if (!r) throw notFound('segment');
  return view(r);
}
export async function createSegment(tx: Tx, body: unknown): Promise<SegmentView> {
  const i = parseSegment(body, 'create');
  if ((await tx.query(`SELECT 1 FROM customer.segment WHERE name_key = $1`, [nameKeyOf(i.name!)])).rowCount)
    throw fieldError('name', 'a segment with this name exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(`INSERT INTO customer.segment (tenant_id, id, name, name_key, rules, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::jsonb,$5)`, [
    id,
    i.name,
    nameKeyOf(i.name!),
    JSON.stringify(i.rules),
    tx.ctx.actorId,
  ]);
  await audit(tx, 'customer.segment.create', 'customer.segment', id, { rules: i.rules!.length });
  return getSegment(tx, id);
}
export async function updateSegment(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<SegmentView> {
  assertId(id, 'segment');
  const i = parseSegment(body, 'update');
  const cur = await getSegment(tx, id);
  await tx.query(`SELECT 1 FROM customer.segment WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (i.name && (await tx.query(`SELECT 1 FROM customer.segment WHERE name_key = $1 AND id <> $2`, [nameKeyOf(i.name), id])).rowCount)
    throw fieldError('name', 'a segment with this name exists', 'DUPLICATE');
  await tx.query(`UPDATE customer.segment SET name = $2, name_key = $3, rules = $4::jsonb, status = $5, version = version + 1 WHERE id = $1`, [
    id,
    i.name ?? cur.name,
    nameKeyOf(i.name ?? cur.name),
    JSON.stringify(i.rules ?? cur.rules),
    i.status ?? cur.status,
  ]);
  await audit(tx, 'customer.segment.update', 'customer.segment', id, { fields: Object.keys(i) });
  return getSegment(tx, id);
}

type Compiled = { where: string[]; params: unknown[] };
const LIVE_PLAN = `('PLANNED','SOWN','GROWING')`;
/** Local rules -> SQL conditions with bound parameters. Values never appear in the SQL text. */
function compileLocal(rules: SegmentRule[]): Compiled {
  const c: Compiled = { where: [`c.status = 'ACTIVE'`], params: [] };
  const bind = (v: unknown): string => {
    c.params.push(v);
    return `$${c.params.length}`;
  };
  for (const r of rules) {
    switch (r.field) {
      case 'crop':
        c.where.push(
          `EXISTS (SELECT 1 FROM customer.crop_plan p JOIN customer.crop k ON k.tenant_id = p.tenant_id AND k.id = p.crop_id WHERE p.customer_id = c.id AND p.status IN ${LIVE_PLAN} AND lower(k.name) = ANY(${bind((r.op === 'in' ? (r.value as string[]) : [r.value as string]).map((x) => x.trim().toLowerCase()))}::text[]))`,
        );
        break;
      case 'season':
        c.where.push(`EXISTS (SELECT 1 FROM customer.crop_plan p WHERE p.customer_id = c.id AND p.status IN ${LIVE_PLAN} AND p.season = ${bind(r.value)})`);
        break;
      case 'landAcres': {
        const op = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[r.op]!;
        c.where.push(`(SELECT coalesce(sum(area_acres), 0) FROM customer.plot WHERE customer_id = c.id AND status = 'ACTIVE') ${op} ${bind(r.value)}::numeric`);
        break;
      }
      case 'village':
        c.where.push(
          `lower(c.village) = ANY(${bind((r.op === 'in' ? (r.value as string[]) : [r.value as string]).map((x) => x.trim().toLowerCase()))}::text[])`,
        );
        break;
      case 'territoryId':
        c.where.push(`c.village_id IN (SELECT village_id FROM customer.territory_village WHERE territory_id::text = ${bind(String(r.value).toLowerCase())})`);
        break;
      case 'categoryId':
        c.where.push(`c.category_id::text = ${bind(String(r.value).toLowerCase())}`);
        break;
      case 'language':
        c.where.push(`c.language = ${bind(r.value)}`);
        break;
      default:
        break; // answered by the owning modules
    }
  }
  return c;
}
export interface SegmentMember {
  id: string;
  code: string;
  name: string;
  mobile: string | null;
  village: string | null;
}
/** The customers matching all rules, ordered by name. `facts` answers the purchase and dues rules; a segment with such a rule and no `facts` is refused rather than silently ignoring it. */
export async function evaluateRules(tx: Tx, rules: SegmentRule[], facts: SegmentFacts | null, limit = 5000): Promise<SegmentMember[]> {
  const c = compileLocal(rules);
  const rows = (
    await tx.query<{ id: string; code: string; name: string; mobile: string | null; village: string | null }>(
      `SELECT c.id, c.code, c.name, c.mobile, c.village FROM customer.customer c WHERE ${c.where.join(' AND ')} ORDER BY c.name LIMIT 20000`,
      c.params,
    )
  ).rows;
  let ids = new Set(rows.map((r) => r.id));
  const external = rules.filter((r) =>
    ['purchasedCategoryWithinDays', 'purchasedSkuWithinDays', 'lastPurchaseOlderThanDays', 'purchaseValueGt', 'outstandingGt', 'creditHold'].includes(r.field),
  );
  if (external.length && !facts) throw new DomainError('SEGMENT_NEEDS_FACTS', 'this segment uses purchase or dues rules that cannot be evaluated here');
  for (const r of external) {
    let set: Set<string>;
    if (r.field === 'purchasedCategoryWithinDays')
      set = await facts!.purchased(tx, { categoryId: (r.value as { id: string }).id, days: (r.value as { days: number }).days });
    else if (r.field === 'purchasedSkuWithinDays')
      set = await facts!.purchased(tx, { skuId: (r.value as { id: string }).id, days: (r.value as { days: number }).days });
    else if (r.field === 'lastPurchaseOlderThanDays') set = await facts!.lastPurchaseOlderThan(tx, r.value as number);
    else if (r.field === 'purchaseValueGt') set = await facts!.purchaseValueGt(tx, r.value as number);
    else if (r.field === 'outstandingGt') set = await facts!.outstandingGt(tx, r.value as number);
    else set = await facts!.creditHold(tx, r.value as boolean);
    ids = new Set([...ids].filter((x) => set.has(x)));
  }
  return rows
    .filter((r) => ids.has(r.id))
    .slice(0, limit)
    .map((r) => ({ id: r.id, code: r.code, name: r.name, mobile: r.mobile, village: r.village }));
}
export function validateRules(body: unknown): SegmentRule[] {
  return parseSegment({ name: 'preview', ...(typeof body === 'object' && body !== null ? body : {}) }, 'create').rules!;
}
/** Preview of a segment: how many customers match. `belowMinimumCohort` is true under 5 customers (UC-350: a very small cohort identifies people, so it is not shown as a figure to casual viewers). */
export async function previewSegment(
  tx: Tx,
  rules: SegmentRule[],
  facts: SegmentFacts | null,
): Promise<{ count: number; belowMinimumCohort: boolean; minimumCohort: number }> {
  const n = (await evaluateRules(tx, rules, facts)).length;
  return { count: n, belowMinimumCohort: n > 0 && n < MIN_COHORT, minimumCohort: MIN_COHORT };
}
/** Members, optionally only those who agreed to this purpose on this channel (campaign use needs consent, UC-156 / UC-350). */
export async function segmentMembers(
  tx: Tx,
  id: string,
  facts: SegmentFacts | null,
  f: { consentPurpose?: string; channel?: string } = {},
): Promise<{ members: SegmentMember[]; excludedNoConsent: number }> {
  const seg = await getSegment(tx, id);
  const all = await evaluateRules(tx, seg.rules, facts);
  if (!f.consentPurpose || !f.channel) return { members: all, excludedNoConsent: 0 };
  const members: SegmentMember[] = [];
  let excluded = 0;
  for (const m of all) {
    if ((await consentState(tx, m.id, f.consentPurpose, f.channel)) === 'GRANTED') members.push(m);
    else excluded++;
  }
  return { members, excludedNoConsent: excluded };
}
export { SEGMENT_FIELDS };
