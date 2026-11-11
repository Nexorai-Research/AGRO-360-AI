import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { rcmRuleFor, rcmTax } from '../domain/returns.ts';
import type { InBill, RcmRule } from '../domain/returns.ts';
import { assertId, audit, emit, fieldError, nextNo, notFound } from './common.ts';
import { loadItcConfig } from './itc.ts';
import { getSettings } from './settings.ts';

// UC-205 reverse charge. WHO is under reverse charge is configuration (a rule per unregistered supplier, supplier or product category); the entry computes the tax payable by us on the taxable value,
// gives the self-invoice a number from its own series, and feeds GSTR-3B 3.1(d). The API layer posts the journal (Dr input tax, Cr reverse-charge payable) because M11 cannot import M10.

export interface RcmRuleView {
  id: string;
  name: string;
  appliesTo: 'UNREGISTERED_SUPPLIER' | 'SUPPLIER' | 'CATEGORY';
  refId: string | null;
  refName: string | null;
  active: boolean;
}
export async function listRcmRules(tx: Tx): Promise<RcmRuleView[]> {
  const r = await tx.query(
    `SELECT r.id::text, r.name, r.applies_to, r.ref_id::text, r.active, coalesce(s.name, c.name) AS ref_name
       FROM compliance.rcm_rule r LEFT JOIN procurement.supplier s ON r.applies_to = 'SUPPLIER' AND s.tenant_id = r.tenant_id AND s.id = r.ref_id
       LEFT JOIN catalogue.category c ON r.applies_to = 'CATEGORY' AND c.tenant_id = r.tenant_id AND c.id = r.ref_id ORDER BY r.created_at`,
  );
  return r.rows.map((x) => ({ id: x.id, name: x.name, appliesTo: x.applies_to, refId: x.ref_id ?? null, refName: x.ref_name ?? null, active: x.active }));
}
export async function createRcmRule(tx: Tx, body: unknown, userId?: string): Promise<RcmRuleView> {
  const r = new Reader(body, ['name', 'appliesTo', 'refId']);
  const name = r.str('name', { min: 2, max: 120, required: true });
  const appliesTo = r.oneOf('appliesTo', ['UNREGISTERED_SUPPLIER', 'SUPPLIER', 'CATEGORY'] as const, true);
  const refId = r.uuid('refId', { nullable: true });
  if (appliesTo === 'UNREGISTERED_SUPPLIER' && refId) r.fail('refId', 'is not used for unregistered suppliers');
  if ((appliesTo === 'SUPPLIER' || appliesTo === 'CATEGORY') && !refId) r.fail('refId', 'is required');
  r.done();
  if (refId) {
    const have = await tx.query(
      appliesTo === 'SUPPLIER' ? `SELECT 1 FROM procurement.supplier WHERE id = $1` : `SELECT 1 FROM catalogue.category WHERE id = $1`,
      [refId],
    );
    if (!have.rows[0]) throw fieldError('refId', `${appliesTo === 'SUPPLIER' ? 'supplier' : 'category'} not found`);
  }
  const id = uuidv7();
  await tx.query(`INSERT INTO compliance.rcm_rule (tenant_id, id, name, applies_to, ref_id, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    name,
    appliesTo,
    refId ?? null,
    userId ?? null,
  ]);
  await audit(tx, 'compliance.rcm_rule.create', 'compliance.rcm_rule', id, { appliesTo });
  return (await listRcmRules(tx)).find((x) => x.id === id)!;
}
export async function setRcmRuleActive(tx: Tx, id: string, active: boolean): Promise<RcmRuleView> {
  assertId(id, 'reverse charge rule');
  const u = await tx.query(`UPDATE compliance.rcm_rule SET active = $2 WHERE id = $1 RETURNING id`, [id, active]);
  if (!u.rows[0]) throw notFound('reverse charge rule');
  await audit(tx, 'compliance.rcm_rule.toggle', 'compliance.rcm_rule', id, { active });
  return (await listRcmRules(tx)).find((x) => x.id === id)!;
}

export interface RcmEntryView {
  id: string;
  billId: string;
  supplierId: string;
  supplierName: string;
  entryDate: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  selfInvoiceNo: string;
  itcClaimable: boolean;
  status: 'DRAFT' | 'POSTED' | 'REVERSED';
  journalId: string | null;
}
const COLS = `id::text, bill_id::text, supplier_id::text, supplier_name, to_char(entry_date,'YYYY-MM-DD') AS d, taxable::text, cgst::text, sgst::text, igst::text, self_invoice_no, itc_claimable, status, journal_id::text`;
const view = (x: Record<string, unknown>): RcmEntryView => ({
  id: x.id as string,
  billId: x.bill_id as string,
  supplierId: x.supplier_id as string,
  supplierName: x.supplier_name as string,
  entryDate: x.d as string,
  taxable: x.taxable as string,
  cgst: x.cgst as string,
  sgst: x.sgst as string,
  igst: x.igst as string,
  selfInvoiceNo: x.self_invoice_no as string,
  itcClaimable: x.itc_claimable as boolean,
  status: x.status as RcmEntryView['status'],
  journalId: (x.journal_id as string | null) ?? null,
});
export async function listRcmEntries(tx: Tx, f: { from?: string; to?: string; status?: string } = {}): Promise<RcmEntryView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.rcm_entry WHERE ($1::date IS NULL OR entry_date >= $1) AND ($2::date IS NULL OR entry_date <= $2) AND ($3::text IS NULL OR status = $3) ORDER BY entry_date DESC, self_invoice_no DESC LIMIT 500`,
    [f.from ?? null, f.to ?? null, f.status ?? null],
  );
  return r.rows.map(view);
}
export async function getRcmEntry(tx: Tx, id: string): Promise<RcmEntryView & { branchId: string | null }> {
  assertId(id, 'reverse charge entry');
  const r = await tx.query(`SELECT ${COLS}, branch_id::text FROM compliance.rcm_entry WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('reverse charge entry');
  return { ...view(r.rows[0]), branchId: (r.rows[0].branch_id as string | null) ?? null };
}

/** Does reverse charge apply to this bill, and what would it be? Nothing is written. */
export async function previewRcm(
  tx: Tx,
  bill: InBill,
  rateOf: ReadonlyMap<string, string>,
): Promise<{ applies: boolean; ruleId: string | null; reason: string | null; tax: ReturnType<typeof rcmTax> | null }> {
  const s = await getSettings(tx);
  if (!s.rcmEnabled) return { applies: false, ruleId: null, reason: 'reverse charge is switched off in the compliance settings', tax: null };
  const rule = rcmRuleFor(bill, await activeRules(tx));
  if (!rule) return { applies: false, ruleId: null, reason: 'no reverse charge rule matches this supplier or product', tax: null };
  const lines = bill.lines.map((l) => ({ taxable: l.taxable, ratePct: Number(l.taxPct) > 0 ? l.taxPct : (rateOf.get(l.skuId) ?? '') }));
  if (lines.some((l) => l.ratePct === ''))
    return { applies: true, ruleId: rule.id, reason: 'a product on the bill has no tax rate on the bill date', tax: null };
  return { applies: true, ruleId: rule.id, reason: null, tax: rcmTax(lines, bill.intraState) };
}
async function activeRules(tx: Tx): Promise<RcmRule[]> {
  const r = await tx.query(`SELECT id::text, applies_to, ref_id::text FROM compliance.rcm_rule WHERE active ORDER BY created_at`);
  return r.rows.map((x) => ({ id: x.id, appliesTo: x.applies_to, refId: x.ref_id ?? null }));
}

/**
 * Record the reverse-charge liability of one purchase bill. Reverse charge is for supplies on which the supplier did NOT charge tax: a bill that already carries tax is refused, because booking
 * the tax again would count it twice (enter the bill without tax, or use the supplier's own invoice). One entry per bill.
 */
export async function createRcmEntry(tx: Tx, bill: InBill, rateOf: ReadonlyMap<string, string>, userId?: string): Promise<RcmEntryView> {
  const p = await previewRcm(tx, bill, rateOf);
  if (!p.applies || !p.tax) throw new DomainError('RCM_NOT_APPLICABLE', p.reason ?? 'reverse charge does not apply');
  if (Number(bill.cgst) + Number(bill.sgst) + Number(bill.igst) > 0)
    throw new DomainError(
      'RCM_TAX_ALREADY_BOOKED',
      'the bill already carries tax; reverse charge applies where the supplier charged none, so booking it again would count the tax twice',
    );
  const have = await tx.query(`SELECT self_invoice_no FROM compliance.rcm_entry WHERE bill_id = $1`, [bill.id]);
  if (have.rows[0]) throw new DomainError('RCM_ALREADY_RECORDED', `this bill already has self-invoice ${have.rows[0].self_invoice_no}`);
  const cfg = await loadItcConfig(tx);
  const claimable = !bill.lines.some((l) => cfg.blockedSkus.has(l.skuId) || (l.categoryId !== null && cfg.blockedCategories.has(l.categoryId)));
  const id = uuidv7();
  const no = await nextNo(tx, 'SELF_INVOICE', 'SI');
  await tx.query(
    `INSERT INTO compliance.rcm_entry (tenant_id, id, bill_id, supplier_id, supplier_name, branch_id, entry_date, taxable, cgst, sgst, igst, self_invoice_no, rule_id, itc_claimable, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11, $12, $13, $14)`,
    [
      id,
      bill.id,
      bill.supplierId,
      bill.supplierName,
      bill.branchId,
      bill.date,
      p.tax.taxable,
      p.tax.cgst,
      p.tax.sgst,
      p.tax.igst,
      no,
      p.ruleId,
      claimable,
      userId ?? null,
    ],
  );
  await audit(tx, 'compliance.rcm.create', 'compliance.rcm_entry', id, { billId: bill.id, selfInvoiceNo: no });
  await emit(tx, 'compliance.rcm_entry', id, 'ReverseChargeRecorded', { billId: bill.id, selfInvoiceNo: no });
  return (await listRcmEntries(tx)).find((x) => x.id === id)!;
}
/** Called by the API layer after the journal is posted. A non-claimable entry has no journal: it is POSTED to the register only. */
export async function markRcmPosted(tx: Tx, id: string, journalId: string | null): Promise<RcmEntryView> {
  const u = await tx.query(`UPDATE compliance.rcm_entry SET status = 'POSTED', journal_id = $2 WHERE id = $1 AND status = 'DRAFT' RETURNING ${COLS}`, [
    id,
    journalId,
  ]);
  if (!u.rows[0]) throw new DomainError('INVALID_STATE', 'only a draft reverse-charge entry can be posted');
  await audit(tx, 'compliance.rcm.post', 'compliance.rcm_entry', id, { journalId });
  return view(u.rows[0]);
}
export async function markRcmReversed(tx: Tx, id: string): Promise<RcmEntryView> {
  const u = await tx.query(`UPDATE compliance.rcm_entry SET status = 'REVERSED' WHERE id = $1 AND status IN ('DRAFT','POSTED') RETURNING ${COLS}`, [id]);
  if (!u.rows[0]) throw new DomainError('INVALID_STATE', 'the entry is already reversed');
  await audit(tx, 'compliance.rcm.reverse', 'compliance.rcm_entry', id);
  return view(u.rows[0]);
}

/**
 * UC-205 posting. The journal itself is written by the caller (M11 cannot import M10): Dr input tax 1300 / Cr reverse-charge payable 2250 for the tax of the self-invoice, and nothing
 * on the supplier account, because the supplier invoice carries no tax and is paid at its face value (assumption for the open treatment question CR-45 / CR-67: the liability is settled
 * through the GSTR-3B cash payment, which clears 2250, and the input credit is claimed in the same return). A non-claimable entry (blocked credit) is registered without a journal.
 */
export async function postRcmEntry(
  tx: Tx,
  entry: RcmEntryView,
  post: (a: { entryId: string; entryDate: string; amount: string; selfInvoiceNo: string }) => Promise<string>,
): Promise<RcmEntryView> {
  const fresh = await getRcmEntry(tx, entry.id);
  if (fresh.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft reverse-charge entry can be posted');
  const amount = (Number(entry.cgst) + Number(entry.sgst) + Number(entry.igst)).toFixed(2);
  const journalId =
    entry.itcClaimable && Number(amount) > 0 ? await post({ entryId: entry.id, entryDate: entry.entryDate, amount, selfInvoiceNo: entry.selfInvoiceNo }) : null;
  return markRcmPosted(tx, entry.id, journalId);
}
/** Reverses an entry; `reverse` undoes the journal when there is one. */
export async function reverseRcmEntry(tx: Tx, id: string, reverse: (e: { id: string; entryDate: string }) => Promise<void>): Promise<RcmEntryView> {
  const e = await getRcmEntry(tx, id);
  if (e.journalId) await reverse({ id: e.id, entryDate: e.entryDate });
  return markRcmReversed(tx, id);
}
