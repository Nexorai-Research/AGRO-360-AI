# D2906 — Reporting & KPI Semantic Layer

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/data review. Metric definitions need finance and domain sign-off. Not approved. |
| Owner / reviewers | Data/BI owner (owner); Finance owner, Product owner, Security owner |
| Sources | Doc 10 Reporting, Doc 22, D2708; UC-223–240, 420 |
| Depends on | Stable schemas; D2708 |
| Required before | R4 (core reports), R5+ |

## 1. Purpose
One governed definition for every number shown to a user, with its source of truth, grain, dimensions, access rule and reconciliation, so dashboards, reports, exports, notifications and AI use the same figures.

## 2. Architecture
Reports read **projections or the read replica**, never the OLTP primary at peak. Projections are rebuilt from events/SQL materialisations, are tenant-scoped, and are disposable. A metric registry holds definitions; report code calls the registry rather than embedding SQL logic per screen. Heavy exports run as background jobs.

## 3. Metric definition standard
Each metric record: id, name, business definition, formula, grain (invoice line / day / branch…), source tables/events, filters (e.g., excludes cancelled invoices), time basis (invoice date vs posting date), currency/UOM handling, dimensions allowed, permission required, owner, version, reconciliation rule, known limitations.

## 4. Core metrics (initial catalogue; formulas to be signed by Finance)
| Metric | Definition (summary) | Source of truth | Reconciles to |
|---|---|---|---|
| Net sales | Σ finalized invoice taxable value − returns/credit notes | sales.invoice_line, credit notes | Sales + returns accounts |
| Gross margin | Net sales − COGS (issue cost) | invoice lines + movement cost | Sales − COGS accounts |
| Units sold | Σ base-UOM qty issued on sales net of returns | stock_movement | — |
| Stock value | qty × avg cost at date | valuation snapshot | Inventory control account |
| Stock-out count / low stock | SKUs with available ≤ reorder point | stock_balance + parameters | — |
| Expiry exposure | Value of stock expiring in 30/60/90 days | batch + balance + cost | Inventory value |
| Receivables outstanding / ageing | Open invoice balances by bucket | credit ledger | Receivable control |
| Collection efficiency | Collected ÷ due in period | receipts, invoices | — |
| Purchases | Σ matched bill value | bills | Purchases/AP |
| Cash position | Cash+bank balances | journals | Cash/bank accounts |
| Discount % / override rate | Discounts ÷ gross; overrides ÷ invoices | invoice lines, audit | — |
| Return rate | Returned value ÷ sold value | returns | — |
| Product profitability | Margin by SKU/brand/batch | lines + cost layers | Total margin |
Dashboards (owner, branch, platform) compose these metrics; each tile shows value, period, last refresh, and drill-down; unavailable data shows "insufficient data", never a placeholder number.

## 5. Dimensions and conformance
Time (day, week, month, FY, season), branch, warehouse, product (category, brand, SKU, batch), customer (category, village, territory), supplier, user (cashier), payment mode. Conformed dimension tables shared across projections; slowly-changing attributes (price, category) captured as of transaction date where needed.

## 6. Access control
Row scope by tenant/branch; column masking for cost/margin (`reports.margin`), personal data; saved views and scheduled reports run under the owner's permissions at run time (not escalated); exports audited; auditor read-only.

## 7. Refresh and consistency
Near-real-time (seconds–minutes) for operational tiles from events; nightly for heavy aggregates; every dataset has `as_of`; reconciliation jobs compare totals with ledgers and flag drift; rebuild tooling documented in D2713.

## 8. Product analytics boundary
Usage telemetry (Doc 22) is a separate pipeline from business facts; no business metric depends on product analytics.

## 9. API
GET /reports/{id}?params, POST /reports/{id}:export, GET /metrics/{id}, CRUD saved views/schedules; events ReportDelivered, ExportCompleted.

## 10. Tests
Each metric: worked example; reconciliation to source ledgers; permission masking; cancelled/returned handling; time-basis correctness; tenant isolation; projection rebuild equals incremental; performance on large data.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2906-OD-01 | Final formulas and time basis for each core metric | Finance |
| D2906-OD-02 | Refresh SLAs per dashboard | Product + Ops |
| D2906-OD-03 | BI tool vs built-in reporting | Architect |
| D2906-OD-04 | Retention of projections | Data owner |

## 12. Acceptance criteria
- AC-D2906-01: Every dashboard metric exists in the registry and reconciles to its source.
- AC-D2906-02: No report queries the primary at peak (checked by DB role/routing).
- AC-D2906-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
