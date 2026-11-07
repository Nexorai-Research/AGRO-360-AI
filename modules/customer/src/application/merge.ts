import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { MERGE_FIELDS, MERGE_UNDO_DAYS, nameSimilarity, parseMerge } from '../domain/privacy.ts';
import { normName } from '../domain/customer.ts';
import { assertId, audit, emit, fieldError, lock, notFound } from './common.ts';

// UC-154 duplicate detection and merge. A merge never edits a posted record: invoices, receivables and receipts stay under the old customer id, the old record becomes MERGED and
// points at the survivor (`merged_into`), every history read answers for the survivor AND everything merged into it (`customerAliases`), and the books move by ONE reclass journal
// (done by M09 through the `MergeLedger` port). Editable records (farms, plots, crop plans, complaints, tasks, documents, contacts, bookings ...) are re-linked; the ids moved are
// kept in the merge log so the merge can be undone for 7 days.

export interface MergeLedger {
  /** Moves the open balance of `fromId` to `toId` with one reclass journal. Returns what it did so it can be undone, or null when there was nothing to move. */
  reclass(
    tx: Tx,
    p: { fromId: string; toId: string; mergeId: string; asOnDate: string },
  ): Promise<{ journalId: string; amount: string; direction: 'DEBIT' | 'CREDIT' } | null>;
  /** Reverses `reclass`. Refuses (throws) when the old record has had financial activity since the merge. */
  undo(
    tx: Tx,
    p: {
      fromId: string;
      toId: string;
      mergeId: string;
      mergedAt: string;
      ledger: { journalId: string; amount: string; direction: 'DEBIT' | 'CREDIT' } | null;
      asOnDate: string;
    },
  ): Promise<void>;
}

/** The customer itself plus every record merged into it (transitively). Reads of history use this set. */
export async function customerAliases(tx: Tx, customerId: string): Promise<string[]> {
  if (!UUID_RE.test(customerId)) return [customerId];
  const r = await tx.query<{ id: string }>(
    `WITH RECURSIVE a(id) AS (SELECT $1::uuid UNION SELECT c.id FROM customer.customer c JOIN a ON c.merged_into = a.id) SELECT id::text AS id FROM a`,
    [customerId],
  );
  return r.rows.map((x) => x.id);
}

export interface DuplicateGroup {
  reason: string;
  score: number;
  customers: { id: string; code: string; name: string; mobile: string | null; village: string | null; gstin: string | null }[];
}
/**
 * Potential duplicates: the same mobile, the same normalised name in a village, or a similar name (>= 85 % alike) in the same village. Merged and anonymised records are left out.
 * Fuzzy matching only compares customers of one village, so it stays cheap.
 */
export async function findDuplicateGroups(tx: Tx): Promise<DuplicateGroup[]> {
  const rows = (
    await tx.query<{
      id: string;
      code: string;
      name: string;
      name_norm: string;
      mobile: string | null;
      village: string | null;
      gstin: string | null;
      shared_mobile: boolean;
    }>(
      `SELECT id, code, name, name_norm, mobile, village, gstin, shared_mobile FROM customer.customer WHERE status IN ('ACTIVE','INACTIVE') ORDER BY code LIMIT 20000`,
    )
  ).rows;
  const out: DuplicateGroup[] = [];
  const view = (c: (typeof rows)[number]): DuplicateGroup['customers'][number] => ({
    id: c.id,
    code: c.code,
    name: c.name,
    mobile: c.mobile,
    village: c.village,
    gstin: c.gstin,
  });
  const byMobile = new Map<string, typeof rows>();
  // a customer saved with the "family / shared phone" flag has said the mobile is shared on purpose: not a duplicate
  for (const c of rows) if (c.mobile && !c.shared_mobile) byMobile.set(c.mobile, [...(byMobile.get(c.mobile) ?? []), c]);
  const pairKey = new Set<string>();
  for (const [m, list] of byMobile)
    if (list.length > 1) {
      out.push({ reason: `same mobile ${m}`, score: 1, customers: list.map(view) });
      for (const a of list) for (const b of list) pairKey.add(`${a.id}|${b.id}`);
    }
  const byVillage = new Map<string, typeof rows>();
  for (const c of rows) if (c.village) byVillage.set(c.village.toLowerCase(), [...(byVillage.get(c.village.toLowerCase()) ?? []), c]);
  for (const list of byVillage.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (pairKey.has(`${a.id}|${b.id}`)) continue;
        const score = a.name_norm === b.name_norm ? 1 : nameSimilarity(a.name_norm, b.name_norm);
        if (score >= 0.85)
          out.push({
            reason: score === 1 ? 'same name and village' : `similar name in the same village (${Math.round(score * 100)}% alike)`,
            score: Math.round(score * 100) / 100,
            customers: [view(a), view(b)],
          });
      }
  return out.sort((x, y) => y.score - x.score);
}

type Row = Record<string, unknown>;
const SNAP = `id, code, name, mobile, alt_mobile, shared_mobile, village, taluka, district, state_code, pin, village_id, category_id, language, gstin, status, birth_date, version`;
const FIELD_COL: Record<string, string> = {
  name: 'name',
  mobile: 'mobile',
  altMobile: 'alt_mobile',
  village: 'village',
  taluka: 'taluka',
  district: 'district',
  stateCode: 'state_code',
  pin: 'pin',
  categoryId: 'category_id',
  language: 'language',
  gstin: 'gstin',
};
/** Tables whose rows are re-linked on a merge (the others are history that stays, or are read through the alias set). */
const MOVED: { table: string; where?: string }[] = [
  { table: 'customer.farm' },
  { table: 'customer.plot' },
  { table: 'customer.crop_plan' },
  { table: 'customer.purchase_plan' },
  { table: 'customer.complaint' },
  { table: 'customer.follow_up_task' },
  { table: 'customer.service_case' },
  { table: 'customer.kyc_document' },
  { table: 'customer.contact' },
  { table: 'customer.booking' },
  { table: 'customer.application_record', where: 'verified_at IS NULL' },
];

export interface MergeView {
  id: string;
  survivorId: string;
  mergedId: string;
  survivorCode: string | null;
  mergedCode: string | null;
  reason: string;
  status: string;
  mergedAt: string;
  undoableUntil: string;
  undone: boolean;
  moved: Record<string, number>;
  ledger: { journalId: string; amount: string; direction: string } | null;
}
async function mview(tx: Tx, r: Row): Promise<MergeView> {
  const codes = await tx.query<{ id: string; code: string }>(`SELECT id, code FROM customer.customer WHERE id = ANY($1::uuid[])`, [
    [r.survivor_id, r.merged_id],
  ]);
  const code = (id: unknown): string | null => codes.rows.find((c) => c.id === id)?.code ?? null;
  const at = new Date(r.merged_at as string);
  return {
    id: r.id as string,
    survivorId: r.survivor_id as string,
    mergedId: r.merged_id as string,
    survivorCode: code(r.survivor_id),
    mergedCode: code(r.merged_id),
    reason: r.reason as string,
    status: r.status as string,
    mergedAt: at.toISOString(),
    undoableUntil: new Date(at.getTime() + MERGE_UNDO_DAYS * 86_400_000).toISOString(),
    undone: r.status === 'UNDONE',
    moved: Object.fromEntries(Object.entries((r.moved ?? {}) as Record<string, string[]>).map(([k, v]) => [k, v.length])),
    ledger: (r.ledger as MergeView['ledger']) ?? null,
  };
}
export async function listMerges(tx: Tx, limit = 100): Promise<MergeView[]> {
  const r = await tx.query(
    `SELECT id, survivor_id, merged_id, reason, status, merged_at, moved, ledger FROM customer.merge_log ORDER BY merged_at DESC, id DESC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 500)],
  );
  return Promise.all(r.rows.map((x) => mview(tx, x)));
}

export async function mergeCustomers(tx: Tx, body: unknown, deps: MergeLedger, asOnDate: string): Promise<MergeView> {
  const i = parseMerge(body);
  await lock(tx, 'customer');
  const load = async (id: string): Promise<Row> => {
    const r = (await tx.query(`SELECT ${SNAP} FROM customer.customer WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw notFound('customer');
    return r;
  };
  const s = await load(i.survivorId);
  const m = await load(i.mergedId);
  for (const [which, c] of [
    ['survivorId', s],
    ['mergedId', m],
  ] as const)
    if (c.status === 'MERGED' || c.status === 'ANONYMIZED')
      throw fieldError(which, `the customer is ${String(c.status).toLowerCase()} and cannot be merged`, 'INVALID_TRANSITION');
  // customers with different GSTINs are different businesses (UC-154)
  if (s.gstin && m.gstin && s.gstin !== m.gstin) throw new DomainError('GSTIN_CONFLICT', 'customers with different GSTINs cannot be merged');
  const mergeId = uuidv7();
  // what the survivor keeps: the survivor's value unless the user chose the other record's, and a blank is filled from the other record
  const next: Row = {};
  for (const f of MERGE_FIELDS) {
    const col = FIELD_COL[f]!;
    const pick = i.choices[f];
    next[col] = pick === 'merged' ? (m[col] ?? s[col]) : pick === 'survivor' ? s[col] : (s[col] ?? m[col]);
  }
  next.village_id = next.village === m.village && next.village !== s.village ? m.village_id : s.village_id;
  // 1) the old record stops being a customer (so its mobile is free again), 2) the survivor takes the chosen fields
  await tx.query(`UPDATE customer.customer SET status = 'MERGED', merged_into = $2, version = version + 1, updated_at = now() WHERE id = $1`, [
    i.mergedId,
    i.survivorId,
  ]);
  await tx.query(
    `UPDATE customer.customer SET name = $2, name_norm = $3, mobile = $4, alt_mobile = $5, village = $6, taluka = $7, district = $8, state_code = $9, pin = $10, category_id = $11, language = $12, gstin = $13, village_id = $14,
       version = version + 1, updated_at = now() WHERE id = $1`,
    [
      i.survivorId,
      next.name,
      normName(String(next.name)),
      next.mobile,
      next.alt_mobile,
      next.village,
      next.taluka,
      next.district,
      next.state_code,
      next.pin,
      next.category_id,
      next.language,
      next.gstin,
      next.village_id,
    ],
  );
  // 3) editable records move
  const moved: Record<string, string[]> = {};
  for (const t of MOVED) {
    const r = await tx.query<{ id: string }>(`UPDATE ${t.table} SET customer_id = $2 WHERE customer_id = $1 ${t.where ? 'AND ' + t.where : ''} RETURNING id`, [
      i.mergedId,
      i.survivorId,
    ]);
    if (r.rows.length) moved[t.table] = r.rows.map((x) => x.id);
  }
  // a member of groups and of a household: keep the survivor's own memberships, move the rest
  const gm = await tx.query<{ group_id: string }>(
    `UPDATE customer.customer_group_member SET customer_id = $2 WHERE customer_id = $1 AND group_id NOT IN (SELECT group_id FROM customer.customer_group_member WHERE customer_id = $2) RETURNING group_id`,
    [i.mergedId, i.survivorId],
  );
  if (gm.rows.length) moved['customer.customer_group_member'] = gm.rows.map((x) => x.group_id);
  const hm = await tx.query<{ household_id: string }>(
    `UPDATE customer.household_member SET customer_id = $2 WHERE customer_id = $1 AND NOT EXISTS (SELECT 1 FROM customer.household_member WHERE customer_id = $2) RETURNING household_id`,
    [i.mergedId, i.survivorId],
  );
  if (hm.rows.length) moved['customer.household_member'] = hm.rows.map((x) => x.household_id);
  // 4) the books: one reclass journal
  const ledger = await deps.reclass(tx, { fromId: i.mergedId, toId: i.survivorId, mergeId, asOnDate });
  await tx.query(
    `INSERT INTO customer.merge_log (tenant_id, id, survivor_id, merged_id, reason, field_choices, snapshot, moved, ledger, merged_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9)`,
    [
      mergeId,
      i.survivorId,
      i.mergedId,
      i.reason,
      JSON.stringify(i.choices),
      JSON.stringify({ survivor: s, merged: m }),
      JSON.stringify(moved),
      ledger ? JSON.stringify(ledger) : null,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'customer.merge', 'customer.customer', i.survivorId, { mergeId, merged: i.mergedId, ledger: ledger?.amount ?? '0' });
  await emit(tx, 'Customer', i.survivorId, 'CustomersMerged', { mergeId, survivorId: i.survivorId, mergedId: i.mergedId });
  return mview(
    tx,
    (await tx.query(`SELECT id, survivor_id, merged_id, reason, status, merged_at, moved, ledger FROM customer.merge_log WHERE id = $1`, [mergeId])).rows[0]!,
  );
}

/** Undo within 7 days, if the old record has had no financial activity since (otherwise the books would have to be unpicked, which a merge never does). */
export async function undoMerge(tx: Tx, mergeId: string, deps: MergeLedger, asOnDate: string): Promise<MergeView> {
  assertId(mergeId, 'merge');
  await lock(tx, 'customer');
  const log = (await tx.query(`SELECT * FROM customer.merge_log WHERE id = $1 FOR UPDATE`, [mergeId])).rows[0];
  if (!log) throw notFound('merge');
  if (log.status !== 'MERGED') throw new DomainError('INVALID_TRANSITION', 'this merge was already undone');
  const age = (await tx.query<{ ok: boolean }>(`SELECT ($1::timestamptz > now() - ($2::int * interval '1 day')) AS ok`, [log.merged_at, MERGE_UNDO_DAYS]))
    .rows[0]!.ok;
  if (!age) throw new DomainError('MERGE_NOT_UNDOABLE', `a merge can be undone only within ${MERGE_UNDO_DAYS} days`);
  const sv = (await tx.query(`SELECT status FROM customer.customer WHERE id = $1`, [log.survivor_id])).rows[0];
  if (!sv || sv.status === 'MERGED' || sv.status === 'ANONYMIZED')
    throw new DomainError('MERGE_NOT_UNDOABLE', 'the surviving customer has since been merged or anonymised');
  await deps.undo(tx, {
    fromId: log.merged_id,
    toId: log.survivor_id,
    mergeId,
    mergedAt: new Date(log.merged_at as string).toISOString(),
    ledger: (log.ledger as { journalId: string; amount: string; direction: 'DEBIT' | 'CREDIT' } | null) ?? null,
    asOnDate,
  });
  const moved = log.moved as Record<string, string[]>;
  for (const t of MOVED)
    if (moved[t.table]?.length)
      await tx.query(`UPDATE ${t.table} SET customer_id = $2 WHERE id = ANY($1::uuid[]) AND customer_id = $3`, [
        moved[t.table],
        log.merged_id,
        log.survivor_id,
      ]);
  if (moved['customer.customer_group_member']?.length)
    await tx.query(`UPDATE customer.customer_group_member SET customer_id = $3 WHERE group_id = ANY($1::uuid[]) AND customer_id = $2`, [
      moved['customer.customer_group_member'],
      log.survivor_id,
      log.merged_id,
    ]);
  if (moved['customer.household_member']?.length)
    await tx.query(`UPDATE customer.household_member SET customer_id = $3 WHERE household_id = ANY($1::uuid[]) AND customer_id = $2`, [
      moved['customer.household_member'],
      log.survivor_id,
      log.merged_id,
    ]);
  const snap = log.snapshot as { survivor: Row; merged: Row };
  const a = snap.merged;
  await tx.query(`UPDATE customer.customer SET status = $2, merged_into = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [
    log.merged_id,
    a.status,
  ]);
  const b = snap.survivor;
  await tx.query(
    `UPDATE customer.customer SET name = $2, name_norm = $3, mobile = $4, alt_mobile = $5, village = $6, taluka = $7, district = $8, state_code = $9, pin = $10, category_id = $11, language = $12, gstin = $13, village_id = $14,
       version = version + 1, updated_at = now() WHERE id = $1`,
    [
      log.survivor_id,
      b.name,
      normName(String(b.name)),
      b.mobile,
      b.alt_mobile,
      b.village,
      b.taluka,
      b.district,
      b.state_code,
      b.pin,
      b.category_id,
      b.language,
      b.gstin,
      b.village_id,
    ],
  );
  await tx.query(`UPDATE customer.merge_log SET status = 'UNDONE', undone_at = now(), undone_by = $2 WHERE id = $1`, [mergeId, tx.ctx.actorId]);
  await audit(tx, 'customer.merge.undo', 'customer.customer', log.survivor_id as string, { mergeId });
  return mview(
    tx,
    (await tx.query(`SELECT id, survivor_id, merged_id, reason, status, merged_at, moved, ledger FROM customer.merge_log WHERE id = $1`, [mergeId])).rows[0]!,
  );
}
