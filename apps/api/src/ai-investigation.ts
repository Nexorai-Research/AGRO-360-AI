// UC-249: the stock investigation sentences, fixed templates over stock-ledger rows. Pure (no framework), so it is unit-tested on its own.
// ---- stock investigation: fixed sentences over ledger rows (pure) ---------------------------------------------------------------------------------------------
const MOVE_WORDS: Record<string, string> = {
  OPENING: 'opening stock entered',
  GRN_RECEIPT: 'received from suppliers',
  SALE_ISSUE: 'sold',
  SALE_RETURN_IN: 'returned by customers',
  PURCHASE_RETURN_OUT: 'returned to suppliers',
  TRANSFER_OUT: 'sent to another branch',
  TRANSFER_IN: 'received from another branch',
  ADJUST_PLUS: 'adjusted up',
  ADJUST_MINUS: 'adjusted down',
  COUNT_VARIANCE: 'corrected after a stock count',
  QUARANTINE_OUT: 'moved to quarantine',
  QUARANTINE_IN: 'released from quarantine',
  DAMAGE_WRITEOFF: 'written off as damaged or expired',
  REVERSAL: 'reversed',
};
export interface LedgerRowLike {
  businessDate: string;
  movementType: string;
  skuName: string;
  qty: string;
  runningBalance: string;
  sourceType: string | null;
  sourceId: string | null;
  reasonCode: string | null;
  reversalOfId: string | null;
}
const q3 = (n: number): number => Math.round(n * 1000) / 1000;
export function investigation(items: readonly LedgerRowLike[], total: number, currentBalance: string | null, days: number, from: string, to: string) {
  const complete = total === items.length;
  const by = new Map<string, { count: number; qty: number }>();
  for (const m of items) {
    const e = by.get(m.movementType) ?? { count: 0, qty: 0 };
    e.count++;
    e.qty += Number(m.qty);
    by.set(m.movementType, e);
  }
  const byType = [...by.entries()].map(([type, e]) => ({ type, count: e.count, qty: q3(e.qty) })).sort((a, b) => Math.abs(b.qty) - Math.abs(a.qty));
  const sentences: string[] = [];
  const name = items[0]?.skuName ?? 'This product';
  let opening: number | null = null;
  let closing: number | null = null;
  if (items.length === 0) sentences.push(`${name} had no stock movements between ${from} and ${to}.`);
  else {
    const newest = items[0]!;
    const oldest = items[items.length - 1]!;
    closing = Number(newest.runningBalance);
    if (complete) {
      opening = q3(Number(oldest.runningBalance) - Number(oldest.qty));
      sentences.push(`Between ${from} and ${to} the stock of ${name} went from ${opening} to ${closing}.`);
    } else
      sentences.push(
        `There were ${total} movements between ${from} and ${to}; only the newest ${items.length} are read, so the starting stock is not worked out. The stock after the newest one is ${closing}.`,
      );
    for (const t of byType)
      sentences.push(
        `${Math.abs(t.qty)} ${t.qty < 0 ? 'left' : 'came in'}: ${MOVE_WORDS[t.type] ?? t.type.toLowerCase()} (${t.count} ${t.count === 1 ? 'movement' : 'movements'}).`,
      );
    const big = [...items].sort((a, b) => Math.abs(Number(b.qty)) - Math.abs(Number(a.qty)))[0]!;
    sentences.push(
      `The largest single movement was ${Math.abs(Number(big.qty))} ${Number(big.qty) < 0 ? 'out' : 'in'} on ${big.businessDate} (${MOVE_WORDS[big.movementType] ?? big.movementType.toLowerCase()}).`,
    );
    const rev = items.filter((m) => m.reversalOfId !== null).length;
    if (rev > 0) sentences.push(`${rev} of the movements reverse an earlier one.`);
  }
  return {
    days,
    from,
    to,
    complete,
    movements: total,
    openingStock: opening,
    closingStock: closing,
    currentBalance: currentBalance === null ? null : Number(currentBalance),
    byType,
    explanation: sentences,
    recent: items.slice(0, 10).map((m) => ({
      date: m.businessDate,
      type: m.movementType,
      qty: Number(m.qty),
      balanceAfter: Number(m.runningBalance),
      document: m.sourceType ? { type: m.sourceType, id: m.sourceId } : null,
      reason: m.reasonCode,
    })),
    note: 'Read from the stock ledger. The reason behind a movement is the document it links to; no cause is guessed.',
  };
}
