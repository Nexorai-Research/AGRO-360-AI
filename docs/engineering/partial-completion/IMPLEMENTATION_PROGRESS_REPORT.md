# Implementation progress report

Updated 2026-11-11.

| Measure                                 | Value                      |
| --------------------------------------- | -------------------------- |
| Partial at the start (dashboard)        | 62 (M01-M12)               |
| Partial in the trackers (including M13) | 67                         |
| Moved to DONE in this execution         | 3 (UC-053, UC-132, UC-061) |
| Improved, still Partial                 | 3 (UC-120, UC-205, UC-076) |
| Partial remaining                       | 64                         |
| Blocked in the trackers                 | 11 (unchanged)             |

Files changed: `modules/sales/src/application/documents.ts`, `modules/sales/src/application/pos.ts`, `apps/api/src/sales.controller.ts`, `apps/web/src/pages/sales.js`, `apps/web/src/ui.js`; tests in `tests/integration/m07-sales.test.ts`, `tests/integration/m11-wiring.test.ts`, `apps/api/test/sales-api.test.ts`, `apps/api/test/inventory-api.test.ts`; trackers M04, M05, M07, M11; `docs/PROGRESS.md`.

## Status changes

| UC     | From    | To            | Date       | Evidence                                                                                                                                                                         |
| ------ | ------- | ------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UC-053 | PARTIAL | DONE          | 2026-11-11 | `m07-sales` tests (intra-state split, inter-state IGST, tax-inclusive prices, `HSN_MISSING`); conformance CR-030 already mitigated                                               |
| UC-132 | PARTIAL | DONE (API+UI) | 2026-11-11 | `sales-api` and `m07-sales` tests; the screen run in a real browser (headless Chrome, throw-away franchise): branch and day, figures, close, closed-days list, no console errors |
| UC-061 | PARTIAL | DONE          | 2026-11-11 | `tests/unit/xlsx-read.test.ts`, `tests/integration/catalogue.test.ts` (xlsx and CSV give the same findings); the screen file chooser was not run in a browser                    |

CI evidence: see CI_VALIDATION_REPORT.md. Audit evidence: none yet (INDEPENDENT_AUDIT_REPORT.md).
