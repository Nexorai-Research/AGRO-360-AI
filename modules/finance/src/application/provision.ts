import { uuidv7 } from '#kernel';
import type { Tx } from '#kernel';

/**
 * Default chart of accounts for a new franchise (M01 UC-003 provisioner for M10), from the D2708 section 2 template. Idempotent: it adds the accounts that are missing
 * and never renames, re-types or re-activates an account the franchise already has. Control accounts (receivable, payable, inventory) accept postings only from their
 * sub-ledger rules (D2708). Tax accounts are ledgers only - no tax rate is seeded or implied here.
 *
 * 3020 "Opening balance equity" is NOT in the D2708 template: UC-066 requires opening stock to post against it, so it is added here as a PROPOSED account (M05-OD-02,
 * pending finance review). Everything else is the template as written.
 */
export const DEFAULT_CHART: readonly { code: string; name: string; type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE'; control?: boolean }[] = [
  { code: '1010', name: 'Cash in hand', type: 'ASSET' },
  { code: '1020', name: 'Bank', type: 'ASSET' },
  { code: '1100', name: 'Accounts receivable (control)', type: 'ASSET', control: true },
  { code: '1200', name: 'Inventory (control)', type: 'ASSET', control: true },
  { code: '1300', name: 'Input tax receivable', type: 'ASSET' },
  { code: '1500', name: 'Employee advances', type: 'ASSET' },
  { code: '2010', name: 'Accounts payable (control)', type: 'LIABILITY', control: true },
  { code: '2100', name: 'GRNI accrual', type: 'LIABILITY' },
  { code: '2200', name: 'Output tax payable', type: 'LIABILITY' },
  { code: '2300', name: 'Customer advances', type: 'LIABILITY' },
  { code: '2400', name: 'Salary payable', type: 'LIABILITY' },
  { code: '2500', name: 'TDS/TCS payable', type: 'LIABILITY' },
  { code: '3010', name: 'Owner capital', type: 'EQUITY' },
  { code: '3020', name: 'Opening balance equity', type: 'EQUITY' },
  { code: '3900', name: 'Retained earnings', type: 'EQUITY' },
  { code: '4010', name: 'Sales', type: 'INCOME' },
  { code: '4020', name: 'Sales returns (contra)', type: 'INCOME' },
  { code: '4030', name: 'Discounts allowed (contra)', type: 'INCOME' },
  { code: '4040', name: 'Settlement discount allowed (contra)', type: 'INCOME' },
  { code: '4900', name: 'Other income', type: 'INCOME' },
  { code: '4910', name: 'Interest on overdue dues', type: 'INCOME' },
  { code: '4920', name: 'Bad debts recovered', type: 'INCOME' },
  { code: '5010', name: 'Cost of goods sold', type: 'EXPENSE' },
  { code: '5020', name: 'Inventory write-off / damage', type: 'EXPENSE' },
  { code: '5030', name: 'Inventory adjustment', type: 'EXPENSE' },
  { code: '5040', name: 'Purchase price variance', type: 'EXPENSE' },
  { code: '5050', name: 'Bad debts written off', type: 'EXPENSE' },
  { code: '6010', name: 'Rent', type: 'EXPENSE' },
  { code: '6020', name: 'Salaries', type: 'EXPENSE' },
  { code: '6030', name: 'Transport', type: 'EXPENSE' },
  { code: '6040', name: 'Utilities', type: 'EXPENSE' },
  { code: '6900', name: 'Rounding', type: 'EXPENSE' },
];

/** Declared structurally (not as the M01 `Provisioner` type): M10 may import M03 only (SAD 6.3), and the registry accepts any object of this shape. */
export const financeProvisioner: { key: string; templateVersion: string; run(tx: Tx): Promise<void> } = {
  key: 'finance.defaults',
  templateVersion: '1',
  async run(tx: Tx) {
    for (const a of DEFAULT_CHART)
      await tx.query(
        `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5) ON CONFLICT (tenant_id, code) DO NOTHING`,
        [uuidv7(), a.code, a.name, a.type, a.control ?? false],
      );
  },
};
