import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, fieldError, notFound } from './common.ts';

// UC-348 (pair of UC-152): a group invoice is allocated to the members by each member's SHARE PERCENT (owner decision UC-348-OD-01).
// Shares are effective-dated per group and must total exactly 100 over the group's current members. The amount is split in paise; the rounding remainder goes to the member with the
// largest share (ties: lowest customer id). The invoice itself is M07's: this module takes the invoice reference and amount as input (it never imports M07). One allocation per group and
// source reference, so a repeat returns the stored one.

export interface ShareView {
  customerId: string;
  sharePct: string;
}
export interface AllocationView {
  id: string;
  groupId: string;
  sourceRef: string;
  amount: string;
  asOn: string;
  lines: { customerId: string; sharePct: string; amount: string }[];
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const todayIn = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

async function activeMembers(tx: Tx, groupId: string): Promise<string[]> {
  assertId(groupId, 'group');
  if (!(await tx.query(`SELECT 1 FROM customer.customer_group WHERE id = $1`, [groupId])).rows[0]) throw notFound('group');
  return (await tx.query(`SELECT customer_id FROM customer.customer_group_member WHERE group_id = $1 AND left_on IS NULL`, [groupId])).rows.map(
    (r) => r.customer_id as string,
  );
}
/** Share points are kept as integers of 1/10000 of a percent so the total check is exact. */
const toBp = (s: unknown, field: string): number => {
  if (typeof s !== 'string' || !/^\d{1,3}(\.\d{1,4})?$/.test(s) || Number(s) <= 0 || Number(s) > 100)
    throw fieldError(field, 'must be a percent above 0 and up to 100, up to 4 decimals, as text');
  const [i, f = ''] = s.split('.');
  return Number(i) * 10000 + Number(f.padEnd(4, '0'));
};
const bpText = (bp: number): string => `${Math.floor(bp / 10000)}.${String(bp % 10000).padStart(4, '0')}`;

export async function setGroupShares(tx: Tx, groupId: string, body: unknown): Promise<{ effectiveFrom: string; shares: ShareView[] }> {
  const members = await activeMembers(tx, groupId);
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['effectiveFrom', 'shares'].includes(k)) throw fieldError(k, 'is not a known field');
  const from = b.effectiveFrom == null ? await todayIn(tx) : b.effectiveFrom;
  if (typeof from !== 'string' || !DATE.test(from)) throw fieldError('effectiveFrom', 'must be a date (YYYY-MM-DD)');
  if (!Array.isArray(b.shares) || b.shares.length === 0) throw fieldError('shares', 'give a share for every member');
  const seen = new Set<string>();
  let total = 0;
  const rows = b.shares.map((x, i) => {
    const s = (x ?? {}) as Record<string, unknown>;
    if (typeof s.customerId !== 'string' || !members.includes(s.customerId))
      throw fieldError(`shares[${i}].customerId`, 'is not a current member of this group', 'NOT_FOUND');
    if (seen.has(s.customerId)) throw fieldError(`shares[${i}].customerId`, 'appears twice');
    seen.add(s.customerId);
    const bp = toBp(s.sharePct, `shares[${i}].sharePct`);
    total += bp;
    return { customerId: s.customerId, bp };
  });
  if (seen.size !== members.length) throw fieldError('shares', 'every current member needs a share');
  if (total !== 1_000_000) throw fieldError('shares', `the shares must total 100 (they total ${bpText(total)})`);
  await tx.query(`DELETE FROM customer.group_share WHERE group_id = $1 AND effective_from = $2::date`, [groupId, from]);
  for (const r of rows)
    await tx.query(
      `INSERT INTO customer.group_share (tenant_id, group_id, customer_id, effective_from, share_pct, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::numeric, $5)`,
      [groupId, r.customerId, from, bpText(r.bp), tx.ctx.actorId],
    );
  await audit(tx, 'customer.group.shares', 'customer.customer_group', groupId, { effectiveFrom: from, members: rows.length });
  return { effectiveFrom: from, shares: rows.map((r) => ({ customerId: r.customerId, sharePct: bpText(r.bp) })) };
}

/** The shares in force on a date (the latest set not after it); empty when none was ever set. */
export async function getGroupShares(tx: Tx, groupId: string, asOn?: string): Promise<{ effectiveFrom: string | null; shares: ShareView[] }> {
  await activeMembers(tx, groupId);
  const day = asOn ?? (await todayIn(tx));
  if (!DATE.test(day)) throw fieldError('asOn', 'must be a date (YYYY-MM-DD)');
  const r = await tx.query(
    `SELECT customer_id, share_pct::text, to_char(effective_from,'YYYY-MM-DD') AS eff FROM customer.group_share
      WHERE group_id = $1 AND effective_from = (SELECT max(effective_from) FROM customer.group_share WHERE group_id = $1 AND effective_from <= $2::date) ORDER BY customer_id`,
    [groupId, day],
  );
  return { effectiveFrom: r.rows[0]?.eff ?? null, shares: r.rows.map((x) => ({ customerId: x.customer_id, sharePct: x.share_pct })) };
}

export function splitByShares(amountPaise: number, shares: { customerId: string; bp: number }[]): { customerId: string; paise: number }[] {
  const out = shares.map((s) => ({ customerId: s.customerId, bp: s.bp, paise: Math.floor((amountPaise * s.bp) / 1_000_000) }));
  const rest = amountPaise - out.reduce((a, o) => a + o.paise, 0);
  if (rest > 0) {
    const big = [...out].sort((a, b) => b.bp - a.bp || a.customerId.localeCompare(b.customerId))[0]!;
    big.paise += rest;
  }
  return out.map((o) => ({ customerId: o.customerId, paise: o.paise }));
}

async function load(tx: Tx, id: string): Promise<AllocationView> {
  const h = (
    await tx.query(`SELECT id, group_id, source_ref, amount::text, to_char(as_on,'YYYY-MM-DD') AS as_on FROM customer.group_allocation WHERE id = $1`, [id])
  ).rows[0];
  if (!h) throw notFound('allocation');
  const l = await tx.query(
    `SELECT customer_id, share_pct::text, amount::text FROM customer.group_allocation_line WHERE allocation_id = $1 ORDER BY customer_id`,
    [id],
  );
  return {
    id: h.id,
    groupId: h.group_id,
    sourceRef: h.source_ref,
    amount: h.amount,
    asOn: h.as_on,
    lines: l.rows.map((x) => ({ customerId: x.customer_id, sharePct: x.share_pct, amount: x.amount })),
  };
}

export async function allocateToMembers(tx: Tx, groupId: string, body: unknown): Promise<AllocationView> {
  await activeMembers(tx, groupId);
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['sourceRef', 'amount', 'asOn'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.sourceRef !== 'string' || b.sourceRef.trim().length < 1 || b.sourceRef.length > 100)
    throw fieldError('sourceRef', 'the invoice reference is required (up to 100 characters)');
  if (typeof b.amount !== 'string' || !/^\d{1,15}(\.\d{1,2})?$/.test(b.amount) || Number(b.amount) <= 0)
    throw fieldError('amount', 'must be an amount above zero with up to 2 decimals, as text');
  const asOn = b.asOn == null ? await todayIn(tx) : b.asOn;
  if (typeof asOn !== 'string' || !DATE.test(asOn)) throw fieldError('asOn', 'must be a date (YYYY-MM-DD)');
  const sourceRef = b.sourceRef.trim();
  const again = (await tx.query(`SELECT id, amount::text FROM customer.group_allocation WHERE group_id = $1 AND source_ref = $2`, [groupId, sourceRef]))
    .rows[0];
  if (again) {
    if (Number(again.amount) !== Number(b.amount))
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'this invoice reference was already allocated with a different amount');
    return load(tx, again.id);
  }
  const shares = await getGroupShares(tx, groupId, asOn);
  if (shares.shares.length === 0) throw new DomainError('NO_SHARES', "set the members' share percents before allocating a group invoice");
  const members = new Set(await activeMembers(tx, groupId));
  if (shares.shares.some((s) => !members.has(s.customerId)) || members.size !== shares.shares.length)
    throw new DomainError('SHARES_OUT_OF_DATE', 'the members changed since the shares were set; set the shares again');
  const [i, f = ''] = b.amount.split('.');
  const paise = Number(i) * 100 + Number(f.padEnd(2, '0'));
  const parts = splitByShares(
    paise,
    shares.shares.map((s) => ({ customerId: s.customerId, bp: toBp(s.sharePct, 'sharePct') })),
  );
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.group_allocation (tenant_id, id, group_id, source_ref, amount, as_on, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::date, $6)`,
    [id, groupId, sourceRef, b.amount, asOn, tx.ctx.actorId],
  );
  for (const p of parts) {
    const sp = shares.shares.find((s) => s.customerId === p.customerId)!.sharePct;
    await tx.query(
      `INSERT INTO customer.group_allocation_line (tenant_id, allocation_id, customer_id, share_pct, amount) VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4::numeric)`,
      [id, p.customerId, sp, (p.paise / 100).toFixed(2)],
    );
  }
  await audit(tx, 'customer.group.allocate', 'customer.group_allocation', id, { groupId, sourceRef, members: parts.length });
  return load(tx, id);
}

export async function listGroupAllocations(tx: Tx, groupId: string): Promise<AllocationView[]> {
  await activeMembers(tx, groupId);
  const ids = (await tx.query(`SELECT id FROM customer.group_allocation WHERE group_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`, [groupId])).rows;
  const out: AllocationView[] = [];
  for (const r of ids) out.push(await load(tx, r.id));
  return out;
}
