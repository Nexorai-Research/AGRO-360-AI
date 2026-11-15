# Business Context Engine: source ownership

The engine (Prompt 12) owns **no business data**. Every element comes from the module that owns it, through that module's public port or a governed M13 report, under the signed-in person's own access, wrapped in an envelope (`modules/reporting/src/domain/context.ts`). The tenant always comes from the session, never from the request. The only table it owns is `reporting.context_projection`, a **derived read model** (see "Projections").

| Context kind (`id`)      | Owner       | Read through                           | Value kind | Class       | Staleness limit | Mode            | Permission to see it                                                                 |
| ------------------------ | ----------- | -------------------------------------- | ---------- | ----------- | --------------- | --------------- | ------------------------------------------------------------------------------------ |
| `organisation.branches`  | M03         | `org.listBranches` (scope applied)     | ACTUAL     | OPERATIONAL | 24 h            | live            | any caller of the combined route                                                     |
| `product.catalogue`      | M04         | `catalogue.listProducts/getProduct`    | ACTUAL     | COMMERCIAL  | 24 h            | live            | `product.view` (no cost, no regulated flags)                                         |
| `inventory.stock`        | M05 via M13 | `reporting.inventoryReport(stock)`     | DERIVED    | COMMERCIAL  | 300 s           | live            | `inventory.view`; value needs `inventory.value.view`                                 |
| `inventory.expiry`       | M05 via M13 | `reporting.inventoryReport(expiry)`    | DERIVED    | COMMERCIAL  | 300 s           | live            | `inventory.view`                                                                     |
| `sales.performance`      | M07 via M13 | `reporting.salesAnalysis`              | DERIVED    | FINANCIAL   | 900 s           | live            | `reports.sales`; margin needs `reports.financial` (M13 masks it)                     |
| `business.dashboard`     | M13         | `reporting.ownerDashboard`             | DERIVED    | FINANCIAL   | 900 s           | live            | `reports.sales`                                                                      |
| `customer.directory`     | M08         | `customer.searchCustomers/getCustomer` | ACTUAL     | PERSONAL    | 24 h            | live            | `customer.view`, not a territory-limited role (else DENIED)                          |
| `finance.position`       | M13/M09/M10 | `reporting.cashPosition`               | DERIVED    | FINANCIAL   | 300 s           | projection/live | `reports.receivables` **and** `reports.financial` (cash, receivables buckets)        |
| `finance.payables`       | M06         | `procurement.payablesDue`              | DERIVED    | FINANCIAL   | 300 s           | projection/live | `reports.financial`                                                                  |
| `finance.reconciliation` | M09/M10     | `credit.receivablesReconciliation`     | DERIVED    | FINANCIAL   | 600 s           | projection/live | `finance.account.view`, and all-branch access (the owner's port has no branch scope) |
| `tax.summary`            | M13/M11     | `reporting.taxSummary` (last 30 days)  | DERIVED    | FINANCIAL   | 900 s           | projection/live | `reports.financial`                                                                  |
| `compliance.alerts`      | M11         | `compliance.openComplianceAlerts(30)`  | ACTUAL     | OPERATIONAL | 900 s           | projection/live | `compliance.registers.view`                                                          |
| `payroll.outlook`        | M12         | `hr.payrollOutlook`                    | DERIVED    | PERSONAL    | 1 h             | projection/live | `hr.salary.view`                                                                     |
| `comms.delivery`         | M14         | `comms.deliverySummary`                | ACTUAL     | OPERATIONAL | 300 s           | projection/live | `crm.greeting.manage`                                                                |

Credit exposure is given as the receivables buckets and collected share in `finance.position` plus the control-account check in `finance.reconciliation`. **Per-customer exposure is not in the context** (customer-level data is personal; it stays behind M09/M13's own routes).

Still not in the engine: purchase-order and goods-receipt status (M06 has no aggregate read port; a per-order list would be a new owner contract).

## Projections

`reporting.context_projection` (migration `0076`) holds, per franchise and per kind in the table above marked projection, the aggregate the owner's port last returned: `projected_at` (what the data reflects), `source_event_id` (the newest outbox event the franchise had when the read started), status `OK | FAILED | QUARANTINED`, a failure count and an error **class name** only. It is rebuilt from the owners' records, never edited, and never used for a consequential action.

- **Refresh** (`refreshProjections`, run per franchise by the scheduler): a missing or `FAILED` projection is read again; an `OK` one when it is older than half its staleness limit, or when a newer change exists and it is at least 30 s old. A change is any outbox event with a greater id (uuidv7) than the projection's watermark. The mapping from events to kinds is deliberately coarse (any change may count), so lag is over-reported, never under-reported. Each read is recomputed from the owner, so a duplicate or out-of-order event can only cause an extra read.
- **Lag** at read time: `pendingEvents` (changes after the watermark, counted to 1001) and `lagSeconds` (age of the oldest such change). A projection with a lag longer than its limit is `STALE` even if it was read a moment ago; `ageSeconds` counts from `projected_at`.
- **Failure**: each kind is read inside a savepoint, so one failing owner does not stop the others. After 5 failures in a row the projection is `QUARANTINED`, audited, and not retried by itself; `POST /context/projections/rebuild` (all-branch access, audited, idempotent) reads it again. While a projection is not `OK` the element is read live and says why.
- **Who is served from it**: only a person who holds every permission of the kind **and** may see every branch. Anyone else is read live under their own scope (or denied). `?source=live` always reads the owner now (use it before a decision).
- Not stored: history. A projection is the current state; it is not a snapshot and does not keep earlier values.

## Rules the code enforces

- A part the caller may not see is returned as `DENIED` with the permission named; it is never dropped and never shown as zero.
- A source failure becomes `ERROR` with a plain note (the cause goes to the log); an element is never presented as empty-but-fine.
- An id from another franchise, or a branch outside the caller's scope (or in no franchise), is "not found". Several plausible matches are `AMBIGUOUS`; a name never resolves to one record.
- Completeness is `COMPLETE` only when every element is available, not stale and not cut short.
- The AI view (`GET /context/ai`) is tier T0, read-only: facts with provenance (including `mode`, `projectedAt`, `lagSeconds`) and freshness, lists capped at 25, personal fields removed at every depth, `PERSONAL`-class elements (customers, payroll) withheld whole, and no AI-written claims.
- Not built: stored historical snapshots, a Redis cache. The cache-key builder exists and is tested so the isolation dimensions (franchise, branch scope, hashed permissions, kind, engine version) are fixed before any cache is added.
