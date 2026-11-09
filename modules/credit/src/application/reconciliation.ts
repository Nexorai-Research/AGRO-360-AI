import { add, dec, sub, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { accountBalancesByBranch } from '#finance';
import { receivablesAging } from './credit.ts';
import { outstandingSql, today } from './common.ts';

// D2708 section 7 / D2713 EX-03: the receivable sub-ledger (open items less money received on account) must equal the receivables control account 1100. A difference is shown and traced;
// nothing is posted to make it disappear.
export interface ControlReconciliation {
  asOn: string;
  account: string;
  openItems: string;
  advances: string;
  subLedger: string;
  glBalance: string;
  variance: string;
  reconciled: boolean;
}
export async function receivablesReconciliation(tx: Tx, f: { asOn?: string | undefined } = {}): Promise<ControlReconciliation> {
  const asOn = f.asOn ?? (await today(tx));
  const ag = await receivablesAging(tx, asOn, {});
  const open = ag.rows.reduce((s, r) => add(s, dec(r.total)), 0n);
  const adv = ag.rows.reduce((s, r) => add(s, dec(r.onAccount)), 0n);
  const gl = (await accountBalancesByBranch(tx, { code: '1100', upTo: asOn })).reduce((s, b) => add(s, dec(b.balance)), 0n);
  const net = sub(open, adv);
  return {
    asOn,
    account: '1100',
    openItems: toFixed(open, 2),
    advances: toFixed(adv, 2),
    subLedger: toFixed(net, 2),
    glBalance: toFixed(gl, 2),
    variance: toFixed(sub(net, gl), 2),
    reconciled: sub(net, gl) === 0n,
  };
}

/** What customers still owe on items falling due between two dates (open amount of each item): the expected inflow of the cash-flow forecast (UC-361). Overdue items are not counted. */
export async function receivablesDue(tx: Tx, f: { from: string; to: string }): Promise<string> {
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${outstandingSql('a')}), 0)::text AS v FROM credit.receivable a WHERE a.due_date BETWEEN $1::date AND $2::date AND ${outstandingSql('a')} > 0`,
    [f.from, f.to],
  );
  return r.rows[0]!.v;
}
