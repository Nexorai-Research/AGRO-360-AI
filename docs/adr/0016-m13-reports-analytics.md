# ADR 0016 - M13 Reports & Analytics, slice 1

Status: proposed. Issue #51. Source: D2906 Reporting & KPI Semantic Layer, Doc 10, UC-223..240.

## Context

The module DAG makes M13 a consumer (`allowedImports.M13 = []`, the core never calls it). Many reports already exist in M05, M06, M07, M09 and M10. D2906 requires one governed definition for every number, reports that do not read the primary at peak, and permission masking of cost and margin.

## Decision

- `modules/reporting` holds pure engines: the metric registry, the CSV export, season handling and comparison, saved-view validation, and dashboard tiles. It has no database access and imports no module.
- Data reaches it through the API layer (`apps/api/src/reporting.controller.ts`), which calls other modules' public ports. Slice 1 exposes only routes that read no business data: `GET /reports/metrics`, `GET /reports/metrics/:id`, `GET /reports/custom/datasets`, `POST /reports/custom/validate`, `GET /reports/seasons/defaults`.
- Metrics are filtered by the caller's permissions. A metric the caller may not see answers 404, the same as an unknown id.
- A saved view is a whitelist of dataset fields, never SQL. Cost and margin fields need `reports.financial`.
- A dashboard tile never shows a made-up number: `INSUFFICIENT_DATA` (the source could not answer) is kept apart from `NO_ACTIVITY` (a real zero).
- CSV exports guard against formula injection and carry a byte-order mark so Hindi and Marathi open correctly. XLSX and PDF are refused until the library decision (M07-OD-09) is made.
- The existing codes `reports.sales / purchase / receivables / financial` are reused; the spec's `dashboard.*` and `reports.margin` are deferred (M13-OD-03).

## Consequences

The engines are unit-tested without a database. Each dashboard or report that needs data adds a public port on the owning module, which keeps the DAG intact. Reading from a replica or projections (D2906 AC-02) is not done yet (M13-OD-06).
