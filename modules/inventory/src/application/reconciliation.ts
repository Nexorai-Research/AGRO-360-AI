import { add, dec, sub, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { accountBalancesByBranch } from '#finance';
import { INVENTORY_ACCOUNT } from './opening.ts';
import { valuation } from './valuation.ts';
import type { StockAccess } from './common.ts';

// UC-090 Inventory to accounts reconciliation (D2708 section 7, D2713 EX-02): the stock valuation (from the stock ledger) against the books (control account 1200), per branch, as on a date.
// The report only shows the difference; it never posts a balancing entry. A difference is investigated and corrected through an adjustment or a reversal, with a reason and an approver.

export interface ReconciliationRow {
  branchId: string | null;
  branchName: string;
  valuation: string;
  glBalance: string;
  variance: string;
}
export interface InventoryReconciliation {
  asOn: string;
  account: string;
  valuation: string;
  glBalance: string;
  variance: string;
  reconciled: boolean;
  costingMethod: string;
  rows: ReconciliationRow[];
}

export async function inventoryReconciliation(tx: Tx, a: StockAccess, f: { asOn?: string | undefined } = {}): Promise<InventoryReconciliation> {
  const v = await valuation(tx, a, { asOn: f.asOn, groupBy: 'warehouse' });
  const stock = new Map<string, { name: string; value: bigint }>();
  for (const r of v.rows) {
    const cur = stock.get(r.branchId) ?? { name: r.branchName, value: 0n };
    stock.set(r.branchId, { name: cur.name, value: add(cur.value, dec(r.value)) });
  }
  const gl = new Map<string | null, bigint>();
  for (const b of await accountBalancesByBranch(tx, { code: INVENTORY_ACCOUNT, upTo: v.asOn, scope: a.scope })) gl.set(b.branchId, dec(b.balance));
  const names = new Map<string, string>();
  const nm = await tx.query<{ id: string; name: string }>(`SELECT id::text, name FROM org.branch`);
  for (const b of nm.rows) names.set(b.id, b.name);
  const keys = new Set<string | null>([...stock.keys(), ...gl.keys()]);
  const rows: ReconciliationRow[] = [...keys]
    .map((k) => {
      const sv = k ? (stock.get(k)?.value ?? 0n) : 0n;
      const gv = gl.get(k) ?? 0n;
      return {
        branchId: k,
        branchName: k ? (stock.get(k)?.name ?? names.get(k) ?? k.slice(0, 8)) : 'No branch on the entry',
        valuation: toFixed(sv, 2),
        glBalance: toFixed(gv, 2),
        variance: toFixed(sub(sv, gv), 2),
      };
    })
    .sort((x, y) => x.branchName.localeCompare(y.branchName));
  const tv = rows.reduce((s, r) => add(s, dec(r.valuation)), 0n);
  const tg = rows.reduce((s, r) => add(s, dec(r.glBalance)), 0n);
  return {
    asOn: v.asOn,
    account: INVENTORY_ACCOUNT,
    valuation: toFixed(tv, 2),
    glBalance: toFixed(tg, 2),
    variance: toFixed(sub(tv, tg), 2),
    reconciled: sub(tv, tg) === 0n,
    costingMethod: v.costingMethod,
    rows,
  };
}
