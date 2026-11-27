// UC-167 / UC-230 on one screen: what the Collections dashboard shows, worked out from the API answers. Pure; the screen only paints what this says.
// Money is added in paise (whole numbers), so many small dues never drift the total.

const BUCKETS = [
  ['NOT_DUE', 'Not due', 'age-ok'],
  ['0-30', '1–30 days', 'age-info'],
  ['31-60', '31–60 days', 'age-warn'],
  ['61-90', '61–90 days', 'age-warn2'],
  ['91-180', '91–180 days', 'age-bad'],
  ['180+', 'Over 180 days', 'age-bad2'],
];

const paise = (v) => Math.round(Number(v || 0) * 100);

/**
 * The ageing report (GET /reports/receivables/aging) as headline figures, one line per age and the customers who owe the most.
 * Advances held on account are shown apart: they are not taken off the dues, the same as on the Ageing tab.
 */
export function duesModel(aging, { top = 10 } = {}) {
  const rows = aging?.rows ?? [];
  const buckets = BUCKETS.map(([key, label, tone]) => ({
    key,
    label,
    tone,
    amount: paise(aging?.totals?.[key]) / 100,
    customers: rows.filter((r) => paise(r.buckets?.[key]) > 0).length,
  }));
  const total = buckets.reduce((a, b) => a + paise(b.amount), 0);
  const overdue = total - paise(buckets[0].amount);
  const debtors = rows
    .map((r) => {
      const owed = paise(r.total);
      // the oldest age this customer has money in (the last bucket that is not empty)
      const oldest = [...BUCKETS].reverse().find(([key]) => paise(r.buckets?.[key]) > 0);
      return {
        customerId: r.customerId,
        name: r.customerName,
        total: owed / 100,
        overdue: (owed - paise(r.buckets?.NOT_DUE)) / 100,
        oldest: oldest && oldest[0] !== 'NOT_DUE' ? oldest[1] : null,
      };
    })
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)));
  return {
    total: total / 100,
    overdue: overdue / 100,
    overduePct: total ? Math.round((overdue / total) * 100) : 0,
    advance: rows.reduce((a, r) => a + paise(r.onAccount), 0) / 100,
    buckets,
    debtorCount: debtors.length,
    overdueCount: debtors.filter((r) => r.overdue > 0).length,
    debtors: debtors.slice(0, top),
  };
}

/** The collection-efficiency report grouped by village: the villages with the most money still open on documents already due. */
export function villageModel(report, { top = 8 } = {}) {
  const all = (report?.rows ?? [])
    .map((r) => ({ name: r.label || 'Unknown', total: paise(r.outstanding) / 100, efficiencyPct: r.efficiencyPct ?? null }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { villages: all.slice(0, top), omitted: Math.max(0, all.length - top) };
}

/** Promises still waiting and due by `asOn`, split into today's and the ones whose date has passed. */
export function promiseModel(items, asOn) {
  const due = (items ?? []).filter((p) => p.status === 'PENDING' && p.promiseDate <= asOn);
  return { today: due.filter((p) => p.promiseDate === asOn).length, late: due.filter((p) => p.promiseDate < asOn).length };
}
