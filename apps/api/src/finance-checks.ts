// The D2708 section 7 control-account checks, composed at the API layer (the only layer that may see every module): each sub-ledger against its control account. Used by the reconciliation
// screen and by the exception queue run (UC-368). A check never posts anything; it only reports, and the queue raises or closes an item per cause.
import type { Tx } from '#kernel';
import { receivablesReconciliation } from '#credit';
import { grniReport, payablesReconciliation } from '#procurement';
import { inventoryReconciliation } from '#inventory';
import { clearException, raiseException, trialBalance } from '#finance';

export interface CheckSection {
  key: string;
  title: string;
  account: string;
  subLedger: string;
  glBalance: string;
  variance: string;
  reconciled: boolean;
}
export async function controlChecks(
  tx: Tx,
  o: { asOn?: string | undefined; stock: boolean },
): Promise<{ asOn: string; sections: CheckSection[]; reconciled: boolean }> {
  const receivables = await receivablesReconciliation(tx, { asOn: o.asOn });
  const payables = await payablesReconciliation(tx, o.asOn ? { asOf: o.asOn } : {});
  const grni = await grniReport(tx, o.asOn ? { asOf: o.asOn } : {});
  const inventory = o.stock ? await inventoryReconciliation(tx, { scope: [], canSeeValue: true }, { asOn: o.asOn }) : null;
  const sections: CheckSection[] = [
    {
      key: 'receivables',
      title: 'Receivables (customers) against 1100',
      account: '1100',
      subLedger: receivables.subLedger,
      glBalance: receivables.glBalance,
      variance: receivables.variance,
      reconciled: receivables.reconciled,
    },
    {
      key: 'payables',
      title: 'Payables (suppliers) against 2010',
      account: '2010',
      subLedger: payables.subLedger,
      glBalance: payables.glBalance,
      variance: payables.variance,
      reconciled: payables.reconciled,
    },
    {
      key: 'grni',
      title: 'Unbilled receipts (GRNI) against 2100',
      account: '2100',
      subLedger: grni.total,
      glBalance: grni.glBalance,
      variance: grni.variance,
      reconciled: grni.reconciled,
    },
    ...(inventory
      ? [
          {
            key: 'inventory',
            title: 'Stock valuation against 1200',
            account: '1200',
            subLedger: inventory.valuation,
            glBalance: inventory.glBalance,
            variance: inventory.variance,
            reconciled: inventory.reconciled,
          },
        ]
      : []),
  ];
  return { asOn: receivables.asOn, sections, reconciled: sections.every((s) => s.reconciled) };
}

/** Runs every check and the books-balance check, raising one exception per cause and closing the ones that now agree. */
export async function runExceptionChecks(tx: Tx, asOn?: string): Promise<{ checked: number; raised: number; cleared: number; sections: CheckSection[] }> {
  const c = await controlChecks(tx, { asOn, stock: true });
  let raised = 0;
  let cleared = 0;
  for (const s of c.sections) {
    const key = `recon:${s.key}`;
    if (s.reconciled) cleared += await clearException(tx, key);
    else if (
      await raiseException(tx, {
        code: s.key === 'inventory' ? 'EX-02' : 'EX-03',
        dedupeKey: key,
        title: s.title,
        detail: { account: s.account, subLedger: s.subLedger, books: s.glBalance, difference: s.variance, asOn: c.asOn },
      })
    )
      raised++;
  }
  const tb = await trialBalance(tx, { scope: [], perms: [] }, { asOn: c.asOn });
  if (tb.balanced) cleared += await clearException(tx, 'books:balance');
  else if (
    await raiseException(tx, { code: 'EX-04', dedupeKey: 'books:balance', detail: { debit: tb.totals.closingDr, credit: tb.totals.closingCr, asOn: c.asOn } })
  )
    raised++;
  return { checked: c.sections.length + 1, raised, cleared, sections: c.sections };
}
