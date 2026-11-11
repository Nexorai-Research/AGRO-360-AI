import { DomainError, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen } from '#org';
import { postJournal } from '#finance';
import { Reader } from '../domain/procurement.ts';
import { assertId, assertInScope, audit, emit, fieldError, notFound } from './common.ts';
import { getReturn } from './returns.ts';

// UC-103 / UC-298 the debit note lifecycle (D2802). The debit note posts in one step (ISSUED: payable and input GST already reduced, see returns.ts) and then moves:
//   ISSUED -> ACKNOWLEDGED (the supplier confirmed it) | DISPUTED (the supplier objects; can be acknowledged later)
//   -> SETTLED by the supplier's CREDIT NOTE (number, date, amount; a lower amount than the debit note is a price difference and is posted to purchase price variance, 5040,
//      putting the difference back on what we owe) or by a REPLACEMENT (AWAITING_REPLACEMENT until goods received on later receipts cover the returned quantity).
// The purchase return itself is immutable; the settlement state lives in its own row.

export type ReturnState = 'ISSUED' | 'ACKNOWLEDGED' | 'DISPUTED' | 'AWAITING_REPLACEMENT' | 'SETTLED';
export interface ReturnLifecycle {
  returnId: string;
  number: string;
  supplierId: string;
  supplierName: string;
  total: string;
  state: ReturnState;
  supplierRef: string | null;
  disputeNote: string | null;
  mode: 'CREDIT_NOTE' | 'REPLACEMENT' | null;
  creditNoteNo: string | null;
  creditNoteDate: string | null;
  creditAmount: string | null;
  priceDifference: string | null;
  replacementDue: string | null;
  replacementReceived: string;
  replacements: { grnId: string; qty: string }[];
}

async function row(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false) {
  assertId(id, 'purchase return');
  const r = await tx.query(
    `SELECT r.id::text, r.number, r.supplier_id::text, r.branch_id::text, r.total::text, r.return_date::text, s.name AS supplier_name,
            (SELECT sum(l.qty) FROM procurement.purchase_return_line l WHERE l.return_id = r.id)::text AS qty
       FROM procurement.purchase_return r JOIN procurement.supplier s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id WHERE r.id = $1 `,
    [id],
  );
  // a purchase return is immutable (no UPDATE grant), so concurrent settlements are serialised by an advisory lock on the document
  if (lock) await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('procurement.return:' || $1::text, 0))`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('purchase return');
  assertInScope(scope, x.branch_id, 'purchase return');
  return x as Record<string, string>;
}
async function setting(tx: Tx, id: string) {
  return (await tx.query(`SELECT * FROM procurement.return_settlement WHERE return_id = $1 ${'FOR UPDATE'}`, [id])).rows[0] as Record<string, any> | undefined;
}

export async function returnLifecycle(tx: Tx, id: string, scope?: readonly string[]): Promise<ReturnLifecycle> {
  const r = await row(tx, id, scope);
  const s = (
    await tx.query(
      `SELECT *, to_char(credit_note_date,'YYYY-MM-DD') AS cnd, credit_amount::text AS ca, price_difference::text AS pd, replacement_due::text AS rd, replacement_got::text AS rg FROM procurement.return_settlement WHERE return_id = $1`,
      [id],
    )
  ).rows[0];
  const reps = await tx.query(`SELECT grn_id::text, qty::text FROM procurement.return_replacement WHERE return_id = $1 ORDER BY created_at`, [id]);
  return {
    returnId: id,
    number: r.number!,
    supplierId: r.supplier_id!,
    supplierName: r.supplier_name!,
    total: r.total!,
    state: (s?.status ?? 'ISSUED') as ReturnState,
    supplierRef: s?.supplier_ref ?? null,
    disputeNote: s?.dispute_note ?? null,
    mode: s?.mode ?? null,
    creditNoteNo: s?.credit_note_no ?? null,
    creditNoteDate: s?.cnd ?? null,
    creditAmount: s?.ca ?? null,
    priceDifference: s?.pd ?? null,
    replacementDue: s?.rd ?? null,
    replacementReceived: s?.rg ?? '0.000000',
    replacements: reps.rows.map((x) => ({ grnId: x.grn_id, qty: x.qty })),
  };
}

async function move(
  tx: Tx,
  id: string,
  scope: readonly string[] | undefined,
  allowed: ReturnState[],
  to: ReturnState,
  set: Record<string, unknown>,
  action: string,
): Promise<ReturnLifecycle> {
  const r = await row(tx, id, scope, true);
  const cur = await setting(tx, id);
  const state = (cur?.status ?? 'ISSUED') as ReturnState;
  if (!allowed.includes(state)) throw new DomainError('INVALID_STATE', `a debit note that is ${state} cannot be ${action}`);
  const cols = Object.keys(set);
  const vals = Object.values(set);
  if (!cur) {
    await tx.query(
      `INSERT INTO procurement.return_settlement (tenant_id, return_id, status, updated_by${cols.map((c) => `, ${c}`).join('')}) VALUES (shared.current_tenant(), $1, $2, $3${cols.map((_, i) => `, $${i + 4}`).join('')})`,
      [id, to, tx.ctx.actorId, ...vals],
    );
  } else {
    await tx.query(
      `UPDATE procurement.return_settlement SET status = $2, updated_by = $3, updated_at = now()${cols.map((c, i) => `, ${c} = $${i + 4}`).join('')} WHERE return_id = $1`,
      [id, to, tx.ctx.actorId, ...vals],
    );
  }
  await audit(tx, `procurement.return.${action}`, 'procurement.purchase_return', id, { number: r.number, to });
  return returnLifecycle(tx, id, scope);
}

export async function acknowledgeReturn(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ReturnLifecycle> {
  const r = new Reader(body, ['supplierRef']);
  const ref = r.str('supplierRef', { max: 100, nullable: true });
  r.done();
  return move(tx, id, scope, ['ISSUED', 'DISPUTED'], 'ACKNOWLEDGED', { supplier_ref: ref ?? null, dispute_note: null }, 'acknowledged');
}
export async function disputeReturn(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ReturnLifecycle> {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { min: 3, max: 500, required: true }) as string | undefined;
  r.done();
  return move(tx, id, scope, ['ISSUED', 'ACKNOWLEDGED'], 'DISPUTED', { dispute_note: note }, 'disputed');
}

export async function settleReturn(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ReturnLifecycle> {
  const r = new Reader(body, ['mode', 'creditNoteNo', 'creditNoteDate', 'creditAmount']);
  const mode = r.oneOf('mode', ['CREDIT_NOTE', 'REPLACEMENT'] as const, true);
  const no = r.str('creditNoteNo', { max: 60, nullable: true });
  const date = r.date('creditNoteDate', { nullable: true });
  const amount = r.decimal('creditAmount', { dp: 2, positive: true }) as string | undefined;
  if (mode === 'CREDIT_NOTE') {
    if (!no) r.fail('creditNoteNo', 'is required');
    if (!date) r.fail('creditNoteDate', 'is required');
    if (!amount) r.fail('creditAmount', 'is required');
  }
  r.done();
  const ret = await row(tx, id, scope, true);
  if (mode === 'REPLACEMENT') {
    return move(tx, id, scope, ['ISSUED', 'ACKNOWLEDGED', 'DISPUTED'], 'AWAITING_REPLACEMENT', { mode: 'REPLACEMENT', replacement_due: ret.qty }, 'settled');
  }
  const total = dec(ret.total!);
  if (dec(amount!) > total) throw fieldError('creditAmount', `cannot be more than the debit note (${ret.total})`);
  if (date! < ret.return_date!.slice(0, 10)) throw fieldError('creditNoteDate', 'cannot be before the debit note date');
  const diff = sub(total, dec(amount!)); // credited less than debited: what we owe goes back up by the difference, as a price variance
  const cur = await setting(tx, id);
  if (cur && ['SETTLED', 'AWAITING_REPLACEMENT'].includes(cur.status))
    throw new DomainError('INVALID_STATE', `a debit note that is ${cur.status} cannot be settled again`);
  await assertPostingDateOpen(tx, date!);
  if (diff > 0n) {
    const branchId = ret.branch_id!;
    await postJournal(tx, {
      journalDate: date!,
      sourceType: 'procurement.return_settlement',
      sourceId: id,
      purpose: 'RETURN_PRICE_DIFFERENCE',
      narration: `Credit note ${no} against ${ret.number}`,
      lines: [
        { accountCode: '5040', debit: toFixed(diff, 4), branchId },
        { accountCode: '2010', credit: toFixed(diff, 4), branchId, partyType: 'SUPPLIER', partyId: ret.supplier_id! },
      ],
    });
  }
  const out = await move(
    tx,
    id,
    scope,
    ['ISSUED', 'ACKNOWLEDGED', 'DISPUTED'],
    'SETTLED',
    { mode: 'CREDIT_NOTE', credit_note_no: no, credit_note_date: date, credit_amount: amount, price_difference: toFixed(diff, 4), settled_at: new Date() },
    'settled',
  );
  await emit(tx, 'PurchaseReturn', id, 'DebitNoteSettled', {
    returnId: id,
    number: ret.number,
    supplierId: ret.supplier_id,
    creditAmount: amount,
    priceDifference: toFixed(diff, 4),
  });
  return out;
}

/** Records goods received later (a posted receipt from the same supplier) against a replacement settlement; settles it once the returned quantity is covered. */
export async function linkReplacement(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ReturnLifecycle> {
  const r = new Reader(body, ['grnId', 'qty']);
  const grnId = r.uuid('grnId', { required: true }) as string | undefined;
  const qty = r.decimal('qty', { dp: 6, positive: true, required: true }) as string | undefined;
  r.done();
  const ret = await row(tx, id, scope, true);
  const cur = await setting(tx, id);
  if (!cur || cur.status !== 'AWAITING_REPLACEMENT') throw new DomainError('INVALID_STATE', 'the debit note is not waiting for a replacement');
  const g = await tx.query(`SELECT status, supplier_id::text FROM procurement.grn WHERE id = $1`, [grnId]);
  if (!g.rows[0]) throw notFound('receipt');
  if (g.rows[0].status !== 'RECEIVED') throw new DomainError('GRN_NOT_POSTED', 'the replacement must be a posted receipt');
  if (g.rows[0].supplier_id !== ret.supplier_id) throw fieldError('grnId', 'is a receipt from another supplier');
  const left = sub(dec(cur.replacement_due), dec(cur.replacement_got));
  if (dec(qty!) > left)
    throw new DomainError('REPLACEMENT_EXCEEDS_DUE', `only ${toFixed(left, 6)} is still due as a replacement`, {
      errors: [{ field: 'qty', message: `at most ${toFixed(left, 6)}` }],
    });
  await tx.query(
    `INSERT INTO procurement.return_replacement (tenant_id, id, return_id, grn_id, qty, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
    [uuidv7(), id, grnId, qty, tx.ctx.actorId],
  );
  const got = dec(cur.replacement_got) + dec(qty!);
  const done = got >= dec(cur.replacement_due);
  await tx.query(
    `UPDATE procurement.return_settlement SET replacement_got = $2::numeric, status = $3, updated_by = $4, updated_at = now(), settled_at = ${done ? 'now()' : 'NULL'} WHERE return_id = $1`,
    [id, toFixed(got, 6), done ? 'SETTLED' : 'AWAITING_REPLACEMENT', tx.ctx.actorId],
  );
  await audit(tx, 'procurement.return.replacement', 'procurement.purchase_return', id, { grnId, qty, settled: done });
  return returnLifecycle(tx, id, scope);
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Printable debit note (HTML, print to PDF from the browser; a generated PDF waits on the library decision, CR-42). */
export async function renderDebitNoteHtml(tx: Tx, id: string, scope?: readonly string[]): Promise<string> {
  const r = await getReturn(tx, id, scope);
  const lc = await returnLifecycle(tx, id, scope);
  const lines = r.lines
    .map(
      (l) =>
        `<tr><td>${esc(l.skuCode)}</td><td class="n">${esc(l.qty)}</td><td class="n">${esc(l.rate)}</td><td class="n">${esc(l.taxable)}</td><td class="n">${esc(l.taxAmount)}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Debit note ${esc(r.number)}</title></head><body><h1>Debit note ${esc(r.number)}</h1><p>${esc(r.supplierName)} - against bill ${esc(r.billNumber ?? '')} on ${esc(r.returnDate)}. Reason: ${esc(r.reason)}. Status: ${esc(lc.state)}</p><table border="1" cellpadding="4"><thead><tr><th>Product</th><th>Qty</th><th>Rate</th><th>Taxable</th><th>GST</th></tr></thead><tbody>${lines}</tbody></table><p>Taxable ${esc(r.taxable)}, GST ${esc(r.taxTotal)}, total ${esc(r.total)}</p></body></html>`;
}
