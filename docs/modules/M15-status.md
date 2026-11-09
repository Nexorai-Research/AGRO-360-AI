# M15 AI & Intelligence - status tracker

Updated: 2026-11-09. Issue #49. Evidence = `tests/unit/ai-engines.test.ts` (engines) and `tests/integration/m15-ai-ports.test.ts` (SQL ports). The three SQL ports (M05 `monthlyDemand`, M07 `invoiceBaskets`, M09 `customerPaymentFacts`) are covered by `tests/integration/m15-ai-ports.test.ts` against a real PostgreSQL (3/3 pass). Nothing is ACCEPTED.

**The official M15 use-case numbers are not available in this repository** (the specification pack `06_Modules` is outside it). The rows below use provisional ids `UC-M15-xx`, taken from what the other module trackers say belongs to M15. Map them to the real UC numbers when the pack is available (M15-OD-01).

M15 is a consumer module (module-dag: it imports nothing; the core never calls it). The API layer reads other modules through their public ports and hands plain numbers to `#ai`. Results are suggestions: nothing is saved or acted on.

Legend: DONE / PARTIAL / PENDING / BLOCKED (another module or a decision is needed).

| UC        | Title                                    | Rel. | Status     | What exists / what remains                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------- | ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UC-M15-01 | AI assistant (typed and spoken commands) | R7   | DONE       | Merged in #46: chat panel, `POST /assistant/chat`, built-in rule fallback. Runs tools with the signed-in person's own token                                                                                                                                                                                               |
| UC-M15-02 | Seasonal demand forecast                 | R7   | DONE (API) | `GET /ai/demand-forecast` and `GET /ai/reorder-suggestion` (M05 `suggestReorder` + forecast over lead time + safety days; seasonal level only with 24+ months, otherwise says so). **M06 supplier lead times still manual query parameters; SQL of `monthlyDemand` not yet run against a database (no integration test)** |
| UC-M15-03 | Anomaly scoring engine                   | R7   | PARTIAL    | `POST /ai/anomalies` robust z-score (median / MAD). **Feeds from M02 security events (UC-404) and M10 daily totals are not wired**                                                                                                                                                                                        |
| UC-M15-04 | POS basket suggestions                   | R7   | PARTIAL    | `POST /ai/basket-suggestions` co-purchase lift; baskets from the body or, with `branch`, from M07 `invoiceBaskets` (last 180 days). **No POS screen shows it**                                                                                                                                                            |
| UC-M15-05 | Credit risk and collection priority      | R7   | PARTIAL    | `GET /ai/credit-risk?customerId=` (M09 `customerPaymentFacts` + explainable 0-100 score, band, reasons, call priority; territory scope applies). **A ranked list for all customers and the collections screen are pending**                                                                                               |
| UC-M15-06 | Customer 360 AI insights                 | R7   | PENDING    | M08 Customer 360 has a placeholder section; needs M08 purchase facts and M15-04 / 05                                                                                                                                                                                                                                      |
| UC-M15-07 | Product-location assistant               | R7   | PENDING    | M03 UC-039 (SRC-258); needs warehouse bins and stock position                                                                                                                                                                                                                                                             |
| UC-M15-08 | Finance insights (cash-flow, expenses)   | R7   | PENDING    | Needs M10 reports through a port; anomaly engine (UC-M15-03) is the base                                                                                                                                                                                                                                                  |
| UC-M15-09 | Model-based (LLM) insights               | R7   | BLOCKED    | Needs the LLM provider, cost and data-privacy decision (M15-OD-02); the assistant already keeps its key on the server                                                                                                                                                                                                     |

## Done for other modules because they depended on this one

- **M05**: `monthlyDemand` public port (units sold per month, zero-filled, branch-scoped) so seasonality (UC-302) can be computed.
- **M07**: `invoiceBaskets` public port (product ids per recent invoice of a branch).
- **M09**: `customerPaymentFacts` public port (on-time / late payments, overdue now, oldest overdue).

## Needs another module or a decision

M15-OD-01 official use-case numbers; M15-OD-02 LLM provider, cost and privacy; M06 supplier lead times; M07 basket port; M09 and M08 ports for UC-M15-05 / 06.
