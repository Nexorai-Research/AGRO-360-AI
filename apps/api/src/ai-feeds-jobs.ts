// The scheduled work of package C2 (UC-258 score history, UC-376 price scan), kept out of ai-jobs.ts so that file only lists jobs. Both run as the system and only READ other modules.
// They answer the two things the core cannot do: the sale/bill screens of M07/M06 never call M15 (ADR 0018), so the credit-extension alert and the "price looks wrong" case appear when the
// next pass runs (the scheduler timer, so within minutes to hours of the sale or bill; the daily claim means a once-a-day scan), not at the moment of entry.
import type { Tx } from '#kernel';
import { billLineRates } from '#procurement';
import { customerSignals } from '#reporting';
import { MODEL_VERSION, creditRisk, flaggedLines, notify, raiseRisks, saveCreditSnapshots, KIND_PERMISSION } from '#ai';
import type { LineRate } from '#ai';
import { reportAccess, systemWho } from './ai-scan.ts';

export const toLineRate = (l: Awaited<ReturnType<typeof billLineRates>>[number]): LineRate => ({
  lineId: l.lineId,
  skuId: l.skuId,
  skuName: l.skuName,
  supplierId: l.supplierId,
  supplierName: l.supplierName,
  at: l.invoiceDate,
  rate: l.rate,
});

/** UC-258: one score per customer per day into ai.credit_score_snapshot. Customers with no credit history have no score and are not stored. */
export async function creditSnapshotWork(tx: Tx, day: string): Promise<Record<string, unknown>> {
  const sig = await customerSignals(tx, reportAccess(systemWho()), { limit: 2000 });
  const rows = sig.items
    .map((c) => ({ c, r: creditRisk(c) }))
    .filter((x) => x.r.state === 'OK' && x.r.score !== null && x.r.band !== null)
    .map((x) => ({ customerId: x.c.customerId, score: x.r.score as number, band: x.r.band as string, factors: x.r.factors, outstanding: x.c.outstanding }));
  const saved = await saveCreditSnapshots(tx, day, MODEL_VERSION, rows);
  return { customers: sig.items.length, scored: rows.length, saved };
}

/** UC-376: bill lines posted in the last 7 days checked against the other lines of the same product; a flagged line becomes a PRICE_ANOMALY case (one per line) and, when HIGH, a notice. */
export async function priceScanWork(tx: Tx, week: string): Promise<Record<string, unknown>> {
  const all = await billLineRates(tx, { invoiceWithinDays: 730, limit: 20000 });
  const recentIds = new Set((await billLineRates(tx, { postedWithinDays: 7, limit: 5000 })).map((l) => l.lineId));
  const branchOf = new Map(all.map((l) => [l.lineId, l.branchId]));
  const lines = all.map(toLineRate);
  const found = flaggedLines(
    lines,
    lines.filter((l) => recentIds.has(l.lineId)),
  );
  const r = await raiseRisks(
    tx,
    found.map((f) => ({
      kind: 'PRICE_ANOMALY',
      severity: f.check.severity ?? 'LOW',
      subjectRef: f.lineId,
      branchId: branchOf.get(f.lineId) ?? null,
      title: `${f.skuName} bought from ${f.supplierName} at ${f.rate}: ${Math.abs(f.check.deviationPct ?? 0)}% ${(f.check.deviationPct ?? 0) > 0 ? 'above' : 'below'} the usual`,
      detail: {
        detail: f.check.reason,
        link: '/ai/anomalies/suppliers',
        skuId: f.skuId,
        supplierId: f.supplierId,
        rate: f.rate,
        median: f.check.median,
        deviationPct: f.check.deviationPct,
        supplierMedian: f.check.supplierMedian,
        basedOn: f.check.basedOn,
        invoiceDate: f.at,
      },
      dedupeKey: `PRICE:${f.lineId}`,
    })),
  );
  let notices = 0;
  for (const f of found.filter((x) => x.check.severity === 'HIGH').slice(0, 10))
    if (
      await notify(tx, {
        kind: 'DIGEST',
        severity: 'HIGH',
        title: `Price far from the usual: ${f.skuName} from ${f.supplierName}`,
        body: f.check.reason + ' Review the bill; nothing was blocked.',
        link: '/ai/anomalies/suppliers',
        branchId: branchOf.get(f.lineId) ?? null,
        needsPermission: KIND_PERMISSION.PRICE_ANOMALY ?? null,
        dedupeKey: `PRICE:${f.lineId}:${week}`,
      })
    )
      notices++;
  return { checked: recentIds.size, flagged: found.length, created: r.created, refreshed: r.refreshed, notices };
}
