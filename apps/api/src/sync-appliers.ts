// The operations a device may send while offline (M16 slice 2). Each calls the owning module's own command, so a sale made offline goes through exactly the checks of a sale made online.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { createCustomer } from '#customer';
import { finalizeInvoiceInTx } from '#sales';
import type { FinalizeInvoiceCommand, SalesAccess, SalesDeps } from '#sales';
import { applierSet } from '#integration';
import type { ApplierSet, OpApplier } from '#integration';

/** The operations a device may send. `SALE_INVOICE` is money and stock: it is never merged, a refusal becomes a conflict for a person (MANUAL_REVIEW). */
export function buildAppliers(scope: readonly string[], has: (c: string) => boolean, salesDeps: SalesDeps): ApplierSet {
  const access: SalesAccess = {
    discountUnlimited: has('sales.discount.unlimited'),
    belowCost: has('sales.below_cost'),
    priceOverride: has('sales.price.override') || has('sales.price.override.unlimited'),
    priceOverrideUnlimited: has('sales.price.override.unlimited'),
    credit: has('sales.credit'),
    creditOverride: has('sales.credit.override'),
    wholesale: has('sales.wholesale'),
    backdateClosedDay: has('pos.dayend.override'),
    refundUnlimited: has('sales.return.refund.unlimited'),
    licenceOverride: has('org.licence.override'),
    fefoOverride: has('inventory.fefo.override'),
  };
  const sale: OpApplier = {
    kind: 'SALE_INVOICE',
    permission: 'sales.pos.use',
    onConflict: 'MANUAL_REVIEW',
    async apply(tx: Tx, payload, op) {
      const cmd = payload as unknown as Omit<FinalizeInvoiceCommand, 'idempotencyKey'>;
      if (typeof cmd.branchId !== 'string') throw new DomainError('VALIDATION_FAILED', 'branchId: is required');
      if (scope.length > 0 && !scope.includes(cmd.branchId)) throw new DomainError('FORBIDDEN', 'the person may not sell at this branch');
      const lines = Array.isArray(cmd.lines) ? cmd.lines : [];
      const discounts =
        cmd.billDiscountPct !== undefined ||
        cmd.billDiscountAmount !== undefined ||
        lines.some((l) => l && (l.discountPct !== undefined || l.discountAmount !== undefined));
      if (discounts && !has('sales.discount')) throw new DomainError('FORBIDDEN', 'discounts need the sales.discount permission');
      if ((cmd.tenders?.length || cmd.tenderMode) && !has('sales.payment'))
        throw new DomainError('FORBIDDEN', 'accepting payment needs the sales.payment permission');
      // the device's own operation id is the invoice's idempotency key, so a sale can never be booked twice even if the sync tables were lost
      const r = await finalizeInvoiceInTx(tx, { ...cmd, idempotencyKey: `offline-${op.clientOpId}` }, access, salesDeps);
      return r.result;
    },
  };
  const customer: OpApplier = {
    kind: 'CUSTOMER_CREATE',
    permission: 'customer.create',
    // a customer with the same mobile number already exists: a person decides whether it is the same farmer, the device does not guess
    onConflict: 'MANUAL_REVIEW',
    async apply(tx: Tx, payload) {
      const { quick, ...rest } = payload;
      return createCustomer(tx, rest, quick === true ? 'quick' : 'create');
    },
  };
  return applierSet([sale, customer]);
}
