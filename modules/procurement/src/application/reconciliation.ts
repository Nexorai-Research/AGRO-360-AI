import { add, dec, sub, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { accountBalancesByBranch } from '#finance';
import { isIsoDate } from '../domain/procurement.ts';
import { businessToday, fieldError, scopeClause } from './common.ts';
import { outstandingSql } from './payables-sql.ts';
import { payablesAging } from './reports.ts';

// D2708 section 7 / D2713 EX-02: the payables sub-ledger must equal the accounts-payable control account (2010) and the list of unbilled receipts must equal the GRNI accrual (2100).
// A difference is shown and traced, never plugged.

export interface ControlRecon {
  asOf: string;
  account: string;
  subLedger: string;
  glBalance: string;
  variance: string;
  reconciled: boolean;
}
/** Liability accounts hold credit balances: the amount "owed" is credit - debit. */
const glCredit = async (tx: Tx, code: string, asOf: string): Promise<bigint> =>
  (await accountBalancesByBranch(tx, { code, upTo: asOf })).reduce((s, b) => sub(s, dec(b.balance)), 0n);

/** Open supplier bills less unallocated supplier advances, against the accounts-payable control account. */
export async function payablesReconciliation(tx: Tx, f: { asOf?: string } = {}): Promise<ControlRecon & { openBills: string; advances: string }> {
  const ag = await payablesAging(tx, f.asOf ? { asOf: f.asOf } : {});
  const advances = ag.rows.reduce((s, r) => add(s, dec(r.unallocatedAdvance)), 0n);
  const open = dec(ag.total);
  const net = sub(open, advances);
  const gl = await glCredit(tx, '2010', ag.asOf);
  return {
    asOf: ag.asOf,
    account: '2010',
    openBills: toFixed(open, 2),
    advances: toFixed(advances, 2),
    subLedger: toFixed(net, 2),
    glBalance: toFixed(gl, 2),
    variance: toFixed(sub(net, gl), 2),
    reconciled: sub(net, gl) === 0n,
  };
}

export interface GrniRow {
  grnId: string;
  number: string;
  supplierId: string;
  supplierName: string;
  receiptDate: string;
  branchId: string;
  accepted: string;
  billed: string;
  unbilled: string;
}
/**
 * UC-179 acceptance "GRNI report shows only unbilled receipts": the accepted value of every posted receipt line that no POSTED bill has released yet. A fully billed receipt does not appear;
 * the total is compared with the GRNI accrual account (2100, credit balance).
 */
export async function grniReport(
  tx: Tx,
  f: { asOf?: string; supplierId?: string; scope?: readonly string[] } = {},
): Promise<{ asOf: string; rows: GrniRow[]; total: string; glBalance: string; variance: string; reconciled: boolean }> {
  const asOf = f.asOf ?? (await businessToday(tx));
  if (!isIsoDate(asOf)) throw fieldError('asOf', 'must be a date (YYYY-MM-DD)');
  const p: unknown[] = [asOf];
  let where = `WHERE g.status = 'RECEIVED' AND g.receipt_date <= $1::date` + scopeClause(f.scope, 'g.branch_id', p);
  if (f.supplierId) {
    p.push(f.supplierId);
    where += ` AND g.supplier_id = $${p.length}`;
  }
  const r = await tx.query<{ id: string; number: string; supplier_id: string; name: string; d: string; branch_id: string; accepted: string; billed: string }>(
    `SELECT g.id::text, g.number, g.supplier_id::text, s.name, to_char(g.receipt_date, 'YYYY-MM-DD') AS d, g.branch_id::text,
            round(sum(l.accepted_qty * l.unit_cost), 4)::text AS accepted,
            round(sum(least(l.accepted_qty, coalesce((SELECT sum(bl.qty) FROM procurement.purchase_bill_line bl JOIN procurement.purchase_bill b ON b.tenant_id = bl.tenant_id AND b.id = bl.bill_id
                                                 WHERE bl.tenant_id = l.tenant_id AND bl.grn_line_id = l.id AND b.status = 'POSTED' AND b.invoice_date <= $1::date), 0)) * l.unit_cost), 4)::text AS billed
       FROM procurement.grn g JOIN procurement.grn_line l ON l.tenant_id = g.tenant_id AND l.grn_id = g.id
       JOIN procurement.supplier s ON s.tenant_id = g.tenant_id AND s.id = g.supplier_id ${where}
      GROUP BY g.tenant_id, g.id, s.tenant_id, s.id ORDER BY g.receipt_date, g.number`,
    p,
  );
  const rows: GrniRow[] = r.rows
    .map((x) => ({
      grnId: x.id,
      number: x.number,
      supplierId: x.supplier_id,
      supplierName: x.name,
      receiptDate: x.d,
      branchId: x.branch_id,
      accepted: toFixed(dec(x.accepted), 4),
      billed: toFixed(dec(x.billed), 4),
      unbilled: toFixed(sub(dec(x.accepted), dec(x.billed)), 4),
    }))
    .filter((x) => dec(x.unbilled) > 0n);
  const total = rows.reduce((s, x) => add(s, dec(x.unbilled)), 0n);
  const gl = await glCredit(tx, '2100', asOf);
  return { asOf, rows, total: toFixed(total, 2), glBalance: toFixed(gl, 2), variance: toFixed(sub(total, gl), 2), reconciled: sub(total, gl) === 0n };
}

/** What is still owed on posted supplier bills falling due between two dates: the expected outflow of the cash-flow forecast (UC-361). */
export async function billsDue(tx: Tx, f: { from: string; to: string }): Promise<string> {
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${outstandingSql('b')}), 0)::text AS v FROM procurement.purchase_bill b WHERE b.status = 'POSTED' AND b.due_date BETWEEN $1::date AND $2::date AND ${outstandingSql('b')} > 0`,
    [f.from, f.to],
  );
  return r.rows[0]!.v;
}
