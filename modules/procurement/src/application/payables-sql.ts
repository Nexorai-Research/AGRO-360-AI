// THE standard definition of what a supplier still has to be paid on a posted bill. Every consumer (ledger, ageing, payment allocation, reconciliation, bills-due forecast, AI feeds,
// bill views) builds on these four fragments, so no two reports can disagree about "outstanding". A new way of settling a bill is added HERE and nowhere else.
//
//   outstanding = total - paid (payment allocations) - returned (purchase returns) - reduced (supplier credit-note adjustments, UC-356)
//
// A supplier INCREASE (debit note) is not a term: it is a bill of kind ADJUSTMENT with its own total, so it flows through the same formula.
//
// "As of a date": pass `asOf`, a SQL expression for a date (for example `$1::date`), and only settlements dated on or before it count, each by the date the general ledger books it
// (payment date, return date, note date). Without `asOf` everything counts: today's balance. This is what lets a back-dated report agree with the ledger as of the same date.

const clause = (asOf: string | undefined, column: string): string => (asOf ? ` AND ${column} <= ${asOf}` : '');

export const billPaidSql = (alias = 'b', asOf?: string): string =>
  `coalesce((SELECT sum(x.amount) FROM procurement.payment_allocation x ${
    asOf ? 'JOIN procurement.supplier_payment sp ON sp.tenant_id = x.tenant_id AND sp.id = x.payment_id ' : ''
  }WHERE x.tenant_id = ${alias}.tenant_id AND x.bill_id = ${alias}.id${clause(asOf, 'sp.payment_date')}), 0)`;
export const billReturnedSql = (alias = 'b', asOf?: string): string =>
  `coalesce((SELECT sum(x.total) FROM procurement.purchase_return x WHERE x.tenant_id = ${alias}.tenant_id AND x.bill_id = ${alias}.id${clause(asOf, 'x.return_date')}), 0)`;
export const billReducedSql = (alias = 'b', asOf?: string): string =>
  `coalesce((SELECT sum(x.total) FROM procurement.supplier_adjustment x WHERE x.tenant_id = ${alias}.tenant_id AND x.bill_id = ${alias}.id AND x.kind = 'REDUCTION'${clause(asOf, 'x.adjustment_date')}), 0)`;
export const outstandingSql = (alias = 'b', asOf?: string): string =>
  `(${alias}.total - ${billPaidSql(alias, asOf)} - ${billReturnedSql(alias, asOf)} - ${billReducedSql(alias, asOf)})`;
