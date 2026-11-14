// THE standard definition of what a supplier still has to be paid on a posted bill. Every consumer (ledger, ageing, payment allocation, reconciliation, bills-due forecast, AI feeds,
// bill views) builds on these four fragments, so no two reports can disagree about "outstanding". A new way of settling a bill is added HERE and nowhere else.
//
//   outstanding = total - paid (payment allocations) - returned (purchase returns) - reduced (supplier credit-note adjustments, UC-356)
//
// A supplier INCREASE (debit note) is not a term: it is a bill of kind ADJUSTMENT with its own total, so it flows through the same formula.

const exists = (alias: string, expr: string, table: string, key: string): string =>
  `coalesce((SELECT sum(${expr}) FROM ${table} x WHERE x.tenant_id = ${alias}.tenant_id AND x.${key} = ${alias}.id), 0)`;

export const billPaidSql = (alias = 'b'): string => exists(alias, 'x.amount', 'procurement.payment_allocation', 'bill_id');
export const billReturnedSql = (alias = 'b'): string => exists(alias, 'x.total', 'procurement.purchase_return', 'bill_id');
export const billReducedSql = (alias = 'b'): string =>
  `coalesce((SELECT sum(x.total) FROM procurement.supplier_adjustment x WHERE x.tenant_id = ${alias}.tenant_id AND x.bill_id = ${alias}.id AND x.kind = 'REDUCTION'), 0)`;
export const outstandingSql = (alias = 'b'): string => `(${alias}.total - ${billPaidSql(alias)} - ${billReturnedSql(alias)} - ${billReducedSql(alias)})`;
