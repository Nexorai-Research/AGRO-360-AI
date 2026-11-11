// The D2708 section 7 control-account checks, composed at the API layer (the only layer that may see every module): each sub-ledger against its control account. Used by the reconciliation
// screen and by the exception queue run (UC-368). A check never posts anything; it only reports, and the queue raises or closes an item per cause.
import type { Tx } from '#kernel';
import { receivablesReconciliation } from '#credit';
import { grniReport, payablesReconciliation } from '#procurement';
import { inventoryReconciliation } from '#inventory';
import { clearException, raiseException, trialBalance } from '#finance';
import { gstr3bFor } from '#compliance';
import { gstInwardData } from '#procurement';
import { gstOutwardData } from '#sales';
import { getCompanyProfile } from '#org';
import { add, dec, sub, toFixed } from '#kernel';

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

export interface ReturnsComparison {
  period: { from: string; to: string };
  output: { gstr3b: string; books: string; difference: string; reconciled: boolean; account: string };
  input: { gstr3bNetCredit: string; books: string; difference: string; reconciled: boolean; account: string };
  blockedCredit: string;
  matchesGstr1: boolean;
  note: string;
}
/**
 * UC-360, composed at the API layer: the GSTR-3B figures of M11 (outward tax and net input credit after blocking and reversal) against what the books hold on 2200 and 1300 for the same dates.
 * Blocked credit is shown on its own because it is not an asset: it belongs in expense. A difference is reported, never adjusted. `movement` is the books movement of one account (debit - credit).
 */
export async function returnsComparison(tx: Tx, o: { from: string; to: string; movement: (code: string) => Promise<string> }): Promise<ReturnsComparison> {
  const gstin = await getCompanyProfile(tx).then(
    (p) => p.gstin ?? null,
    () => null,
  );
  const g = await gstr3bFor(
    tx,
    await gstOutwardData(tx, { from: o.from, to: o.to, scope: [] }),
    await gstInwardData(tx, { from: o.from, to: o.to, scope: [] }),
    o.from.slice(0, 7),
    gstin,
  );
  const tax = (t: { igst: string; cgst: string; sgst: string }): bigint => add(add(dec(t.igst), dec(t.cgst)), dec(t.sgst));
  const outG = add(tax(g.outward), tax(g.reverseCharge));
  const inG = tax(g.itc.net);
  const outBooks = -dec(await o.movement('2200'));
  const inBooks = dec(await o.movement('1300'));
  const m = (v: bigint): string => toFixed(v, 2);
  return {
    period: { from: o.from, to: o.to },
    output: { gstr3b: m(outG), books: m(outBooks), difference: m(sub(outG, outBooks)), reconciled: sub(outG, outBooks) === 0n, account: '2200' },
    input: { gstr3bNetCredit: m(inG), books: m(inBooks), difference: m(sub(inG, inBooks)), reconciled: sub(inG, inBooks) === 0n, account: '1300' },
    blockedCredit: m(tax(g.itc.blocked)),
    matchesGstr1: g.matchesGstr1,
    note: 'Data for a qualified person to review; this is not a return and not tax advice. The comparison runs from the first day of the month of the end date to the end date.',
  };
}
