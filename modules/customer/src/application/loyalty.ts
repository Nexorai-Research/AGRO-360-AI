import { DomainError, cmp, daysBetween, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parsePointsAdjustment, parseTier } from '../domain/privacy.ts';
import { assertId, audit, emit, fieldError, nameKeyOf, notFound, staleVersion, today } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-345 loyalty tier management: tiers by spend and number of invoices over the last 12 months, assigned automatically, a downgrade grace period, an append-only points ledger and a
// tier-migration report. A customer can always see WHY they are in a tier. The tier's discount is information for the counter (the POS promotion rules that would apply it are M07's, not
// built yet); points carry no money value, so there is no loyalty liability to account for (UC-345-OD-01 stays with Finance).

export interface TierView {
  id: string;
  name: string;
  rank: number;
  minSpend: string;
  minInvoices: number;
  discountPct: string;
  benefits: string | null;
  graceDays: number;
  status: string;
  version: number;
}
const TCOLS = `id, name, tier_rank, min_spend, min_invoices, discount_pct, benefits, grace_days, status, version`;
const tview = (r: Record<string, unknown>): TierView => ({
  id: r.id as string,
  name: r.name as string,
  rank: r.tier_rank as number,
  minSpend: String(r.min_spend),
  minInvoices: r.min_invoices as number,
  discountPct: String(r.discount_pct),
  benefits: r.benefits as string | null,
  graceDays: r.grace_days as number,
  status: r.status as string,
  version: r.version as number,
});
export async function listTiers(tx: Tx): Promise<TierView[]> {
  return (await tx.query(`SELECT ${TCOLS} FROM customer.loyalty_tier ORDER BY tier_rank`)).rows.map(tview);
}
export async function createTier(tx: Tx, body: unknown): Promise<TierView> {
  const i = parseTier(body, 'create');
  if ((await tx.query(`SELECT 1 FROM customer.loyalty_tier WHERE name_key = $1`, [nameKeyOf(i.name!)])).rowCount)
    throw fieldError('name', 'a tier with this name exists', 'DUPLICATE');
  if ((await tx.query(`SELECT 1 FROM customer.loyalty_tier WHERE tier_rank = $1`, [i.rank])).rowCount)
    throw fieldError('rank', 'another tier already has this rank', 'DUPLICATE');
  await assertThresholdsRise(tx, i.rank!, i.minSpend ?? '0', i.minInvoices ?? 0);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.loyalty_tier (tenant_id, id, name, name_key, tier_rank, min_spend, min_invoices, discount_pct, benefits, grace_days) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, i.name, nameKeyOf(i.name!), i.rank, i.minSpend ?? '0', i.minInvoices ?? 0, i.discountPct ?? '0', i.benefits ?? null, i.graceDays ?? 30],
  );
  await audit(tx, 'customer.loyalty_tier.create', 'customer.loyalty_tier', id, { name: i.name });
  return tview((await tx.query(`SELECT ${TCOLS} FROM customer.loyalty_tier WHERE id = $1`, [id])).rows[0]!);
}
/** A higher tier must ask for at least as much as the tier below it, or the ladder makes no sense (and a customer could skip a tier). */
async function assertThresholdsRise(tx: Tx, rank: number, spend: string, invoices: number, exceptId?: string): Promise<void> {
  const others = (
    await tx.query(`SELECT tier_rank, min_spend, min_invoices FROM customer.loyalty_tier WHERE status = 'ACTIVE' AND ($1::uuid IS NULL OR id <> $1)`, [
      exceptId ?? null,
    ])
  ).rows;
  for (const o of others) {
    const higher = (o.tier_rank as number) > rank;
    if (higher && (cmp(dec(String(o.min_spend)), dec(spend)) < 0 || (o.min_invoices as number) < invoices))
      throw fieldError('minSpend', 'a higher tier cannot ask for less than a lower tier');
    if (!higher && (o.tier_rank as number) < rank && (cmp(dec(spend), dec(String(o.min_spend))) < 0 || invoices < (o.min_invoices as number)))
      throw fieldError('minSpend', 'a higher tier cannot ask for less than a lower tier');
  }
}
export async function updateTier(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<TierView> {
  assertId(id, 'tier');
  const i = parseTier(body, 'update');
  const cur = (await tx.query(`SELECT ${TCOLS} FROM customer.loyalty_tier WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('tier');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (i.name && (await tx.query(`SELECT 1 FROM customer.loyalty_tier WHERE name_key = $1 AND id <> $2`, [nameKeyOf(i.name), id])).rowCount)
    throw fieldError('name', 'a tier with this name exists', 'DUPLICATE');
  if (i.rank !== undefined && (await tx.query(`SELECT 1 FROM customer.loyalty_tier WHERE tier_rank = $1 AND id <> $2`, [i.rank, id])).rowCount)
    throw fieldError('rank', 'another tier already has this rank', 'DUPLICATE');
  const m = { rank: i.rank ?? cur.tier_rank, spend: i.minSpend ?? String(cur.min_spend), invoices: i.minInvoices ?? cur.min_invoices };
  await assertThresholdsRise(tx, m.rank, m.spend, m.invoices, id);
  await tx.query(
    `UPDATE customer.loyalty_tier SET name = $2, name_key = $3, tier_rank = $4, min_spend = $5, min_invoices = $6, discount_pct = $7, benefits = $8, grace_days = $9, status = $10, version = version + 1 WHERE id = $1`,
    [
      id,
      i.name ?? cur.name,
      nameKeyOf(i.name ?? cur.name),
      m.rank,
      m.spend,
      m.invoices,
      i.discountPct ?? cur.discount_pct,
      i.benefits !== undefined ? i.benefits : cur.benefits,
      i.graceDays ?? cur.grace_days,
      i.status ?? cur.status,
    ],
  );
  await audit(tx, 'customer.loyalty_tier.update', 'customer.loyalty_tier', id, { fields: Object.keys(i) });
  return tview((await tx.query(`SELECT ${TCOLS} FROM customer.loyalty_tier WHERE id = $1`, [id])).rows[0]!);
}

export interface LoyaltyStats {
  /** what the customer bought in the last 12 months (net of returns), as a decimal string, and the number of invoices */
  spend: string;
  invoices: number;
}
/** The highest active tier whose spend AND invoice thresholds are both met. */
export function eligibleTier(tiers: readonly TierView[], s: LoyaltyStats): TierView | null {
  let best: TierView | null = null;
  for (const t of tiers)
    if (t.status === 'ACTIVE' && cmp(dec(s.spend), dec(t.minSpend)) >= 0 && s.invoices >= t.minInvoices && (!best || t.rank > best.rank)) best = t;
  return best;
}
async function history(tx: Tx, customerId: string, from: string | null, to: string | null, reason: string, s: LoyaltyStats): Promise<void> {
  await tx.query(
    `INSERT INTO customer.loyalty_tier_history (tenant_id, id, customer_id, from_tier_id, to_tier_id, reason, spend, invoices) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7)`,
    [uuidv7(), customerId, from, to, reason.slice(0, 300), s.spend, s.invoices],
  );
  await emit(tx, 'Customer', customerId, 'LoyaltyTierChanged', { customerId, fromTierId: from, toTierId: to });
}
/**
 * Moves a customer to the tier their last 12 months earn. Up is immediate; down waits for the tier's grace period (the customer has to stay below for `graceDays` days).
 * Customers of a category that is not loyalty-eligible (UC-144) are skipped.
 */
export async function applyTier(tx: Tx, customerId: string, stats: LoyaltyStats): Promise<{ changed: boolean; tier: TierView | null }> {
  const c = (
    await tx.query(
      `SELECT k.loyalty_eligible FROM customer.customer c LEFT JOIN customer.category k ON k.tenant_id = c.tenant_id AND k.id = c.category_id WHERE c.id = $1 AND c.status = 'ACTIVE'`,
      [customerId],
    )
  ).rows[0];
  if (!c || c.loyalty_eligible === false) return { changed: false, tier: null };
  const tiers = await listTiers(tx);
  const target = eligibleTier(tiers, stats);
  const acc = (
    await tx.query(`SELECT tier_id, to_char(below_since,'YYYY-MM-DD') AS below_since FROM customer.loyalty_account WHERE customer_id = $1 FOR UPDATE`, [
      customerId,
    ])
  ).rows[0];
  const now = await today(tx);
  const curTier = acc?.tier_id ? (tiers.find((t) => t.id === acc.tier_id) ?? null) : null;
  const reason = target
    ? `${toFixed(dec(stats.spend), 2)} spent over ${stats.invoices} invoice(s) in the last 12 months reaches ${target.name}`
    : 'below the first tier';
  if (!acc) {
    await tx.query(
      `INSERT INTO customer.loyalty_account (tenant_id, customer_id, tier_id, last_spend, last_invoices) VALUES (shared.current_tenant(), $1,$2,$3,$4)`,
      [customerId, target?.id ?? null, stats.spend, stats.invoices],
    );
    if (target) await history(tx, customerId, null, target.id, reason, stats);
    return { changed: !!target, tier: target };
  }
  let next = curTier;
  let belowSince: string | null = acc.below_since;
  if (target && (!curTier || target.rank > curTier.rank)) {
    next = target;
    belowSince = null;
  } else if (curTier && (!target || target.rank < curTier.rank)) {
    belowSince = belowSince ?? now;
    if (daysBetween(belowSince, now) >= curTier.graceDays) {
      next = target;
      belowSince = null;
    }
  } else belowSince = null;
  const changed = (next?.id ?? null) !== (curTier?.id ?? null);
  await tx.query(
    `UPDATE customer.loyalty_account SET tier_id = $2, below_since = $3::date, last_spend = $4, last_invoices = $5, assigned_at = CASE WHEN $6 THEN now() ELSE assigned_at END WHERE customer_id = $1`,
    [customerId, next?.id ?? null, belowSince, stats.spend, stats.invoices, changed],
  );
  if (changed)
    await history(
      tx,
      customerId,
      curTier?.id ?? null,
      next?.id ?? null,
      next && curTier && next.rank < curTier.rank ? `downgraded after the ${curTier.graceDays} day grace period: ${reason}` : reason,
      stats,
    );
  return { changed, tier: next };
}

export interface LoyaltyView {
  customerId: string;
  tier: TierView | null;
  nextTier: TierView | null;
  points: number;
  spend: string;
  invoices: number;
  belowSince: string | null;
  /** why the customer is in this tier, in words (UC-345 acceptance) */
  why: string;
  eligible: boolean;
}
export async function getLoyalty(tx: Tx, customerId: string): Promise<LoyaltyView> {
  const c = await getCustomer(tx, customerId);
  const k = (await tx.query(`SELECT loyalty_eligible FROM customer.category WHERE id = $1`, [c.categoryId])).rows[0];
  const eligible = k ? k.loyalty_eligible === true : true;
  const tiers = (await listTiers(tx)).filter((t) => t.status === 'ACTIVE');
  const acc = (
    await tx.query(
      `SELECT tier_id, points, last_spend, last_invoices, to_char(below_since,'YYYY-MM-DD') AS below_since FROM customer.loyalty_account WHERE customer_id = $1`,
      [customerId],
    )
  ).rows[0];
  const tier = acc?.tier_id ? (tiers.find((t) => t.id === acc.tier_id) ?? null) : null;
  const next = tiers.filter((t) => !tier || t.rank > tier.rank).sort((a, b) => a.rank - b.rank)[0] ?? null;
  const spend = acc ? String(acc.last_spend) : '0';
  const invoices = acc ? (acc.last_invoices as number) : 0;
  let why: string;
  if (!eligible) why = `${c.categoryName ?? 'This category'} does not take part in the loyalty programme`;
  else if (tier)
    why = `${tier.name}: ${toFixed(dec(spend), 2)} spent over ${invoices} invoice(s) in the last 12 months (needs ${toFixed(dec(tier.minSpend), 2)} and ${tier.minInvoices} invoice(s))`;
  else why = `Not in a tier yet: ${toFixed(dec(spend), 2)} spent over ${invoices} invoice(s) in the last 12 months`;
  if (acc?.below_since && tier) why += `; below this tier since ${acc.below_since}, the ${tier.graceDays} day grace period is running`;
  return { customerId, tier, nextTier: next, points: acc ? Number(acc.points) : 0, spend, invoices, belowSince: acc?.below_since ?? null, why, eligible };
}

/** Points ledger (append-only). A correction is a new row with the opposite sign. */
export async function adjustPoints(tx: Tx, customerId: string, body: unknown): Promise<LoyaltyView> {
  const i = parsePointsAdjustment(body);
  await getCustomer(tx, customerId);
  const bal = Number(
    (await tx.query<{ p: string | null }>(`SELECT points::text AS p FROM customer.loyalty_account WHERE customer_id = $1 FOR UPDATE`, [customerId])).rows[0]
      ?.p ?? 0,
  );
  if (bal + i.points < 0) throw new DomainError('INSUFFICIENT_POINTS', `the customer has ${bal} points; that would make the balance negative`);
  await creditPoints(tx, customerId, i.points, i.reason, null);
  return getLoyalty(tx, customerId);
}
export async function creditPoints(tx: Tx, customerId: string, points: number, reason: string, ref: string | null): Promise<void> {
  await tx.query(
    `INSERT INTO customer.loyalty_ledger (tenant_id, id, customer_id, points, reason, ref, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
    [uuidv7(), customerId, points, reason, ref, tx.ctx.actorId],
  );
  await tx.query(
    `INSERT INTO customer.loyalty_account (tenant_id, customer_id, points) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT (tenant_id, customer_id) DO UPDATE SET points = customer.loyalty_account.points + $2`,
    [customerId, points],
  );
}
/** UC-345 assumption (owner to confirm): one point per 100 rupees of invoiced spend, gross of returns. */
export const SPEND_PER_POINT = 100n;
/**
 * Brings the purchase points of a customer up to date: points = floor(lifetime spend / 100); what was already credited is remembered in accrued_points, so running it again adds nothing.
 * Never takes points away (a return does not claw back; use an adjustment).
 */
export async function accruePurchasePoints(tx: Tx, customerId: string, lifetimeSpend: string): Promise<number> {
  const earned = Number(dec(lifetimeSpend) / (SPEND_PER_POINT * 1_000_000_000n)); // dec() is scaled by 1e9
  const cur = (await tx.query(`SELECT accrued_points FROM customer.loyalty_account WHERE customer_id = $1`, [customerId])).rows[0];
  const done = cur ? Number(cur.accrued_points) : 0;
  const add = earned - done;
  if (add <= 0) return 0;
  await creditPoints(tx, customerId, add, 'Points for purchases (automatic)', 'ACCRUAL');
  await tx.query(`UPDATE customer.loyalty_account SET accrued_points = accrued_points + $2 WHERE customer_id = $1`, [customerId, add]);
  return add;
}
export async function pointsLedger(
  tx: Tx,
  customerId: string,
  limit = 100,
): Promise<{ id: string; points: number; reason: string; ref: string | null; at: string }[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(
    `SELECT id, points, reason, ref, created_at FROM customer.loyalty_ledger WHERE customer_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [customerId, Math.min(Math.max(limit, 1), 500)],
  );
  return r.rows.map((x) => ({ id: x.id, points: x.points, reason: x.reason, ref: x.ref, at: new Date(x.created_at).toISOString() }));
}
/** UC-345 tier migration report: how many customers moved from which tier to which, in [from, to]. */
export async function tierMigration(tx: Tx, f: { from?: string; to?: string }): Promise<{ from: string | null; to: string | null; customers: number }[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.from) {
    p.push(f.from);
    w.push(`h.at >= $${p.length}::date`);
  }
  if (f.to) {
    p.push(f.to);
    w.push(`h.at < ($${p.length}::date + 1)`);
  }
  const r = await tx.query(
    `SELECT a.name AS from_name, b.name AS to_name, count(DISTINCT h.customer_id)::int AS n FROM customer.loyalty_tier_history h
       LEFT JOIN customer.loyalty_tier a ON a.tenant_id = h.tenant_id AND a.id = h.from_tier_id LEFT JOIN customer.loyalty_tier b ON b.tenant_id = h.tenant_id AND b.id = h.to_tier_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} GROUP BY a.name, b.name ORDER BY n DESC`,
    p,
  );
  return r.rows.map((x) => ({ from: x.from_name, to: x.to_name, customers: x.n }));
}

/**
 * UC-135: spends `points` of a customer (append-only negative ledger row). The account row is locked first, so two parallel redemptions cannot both spend the same points.
 * `ref` ties the spend to the document (the invoice id). The caller owns the transaction: a failure later in the sale rolls the spend back with it.
 */
export async function redeemPoints(tx: Tx, customerId: string, points: number, ref: string): Promise<void> {
  if (!Number.isInteger(points) || points <= 0) throw new DomainError('VALIDATION_FAILED', 'points: must be a positive whole number');
  await getCustomer(tx, customerId);
  const bal = Number(
    (await tx.query<{ p: string | null }>(`SELECT points::text AS p FROM customer.loyalty_account WHERE customer_id = $1 FOR UPDATE`, [customerId])).rows[0]
      ?.p ?? 0,
  );
  if (bal < points)
    throw new DomainError('INSUFFICIENT_POINTS', `the customer has ${bal} points; ${points} cannot be redeemed`, { balance: bal, requested: points });
  await creditPoints(tx, customerId, -points, 'Redeemed at the counter', `REDEEM:${ref}`);
}
/** UC-135: gives points back when a redemption is undone (cancelled invoice, returned goods): a new positive row, the spend row stays. */
export async function restorePoints(tx: Tx, customerId: string, points: number, reason: string, ref: string): Promise<void> {
  if (!Number.isInteger(points) || points <= 0) return;
  await creditPoints(tx, customerId, points, reason, ref);
}
