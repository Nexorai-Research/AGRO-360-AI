# M03 Organisation & Configuration - status tracker

Updated: 2026-11-03. Evidence = automated tests (`npm run verify`, real PostgreSQL) plus a live run against the dev stack (real Keycloak tokens, API, database). Nothing is ACCEPTED; acceptance needs named owner approval. Design record: ADR 0005 (PROPOSED).

Legend: DONE / PARTIAL / PENDING / BLOCKED (another module or a decision is needed).

| UC     | Title                            | Rel. | Status        | What exists / what remains                                                                                                                                                                                                                                                                                                        |
| ------ | -------------------------------- | ---- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UC-036 | Franchise company profile        | R0   | PARTIAL       | `GET/PUT /settings/company`: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names fields never values. **Logo upload pending storage decision (M03-OD-03)**; "logo appears on invoice print" needs M07                                                       |
| UC-037 | Agro licence register            | R0   | PARTIAL       | Register per branch, status chips derived in SQL, categories, `checkLicenceForSale` / `assertLicenceAllowsSale` ports with audited override. **Scan upload pending storage**; "expired licence blocks the invoice" and "licence numbers print" need M07 (UC-207) and M04 regulated flags; renewal-reminder notification needs M14 |
| UC-038 | Branch management                | R0   | DONE (API+UI) | Create/edit/deactivate/reactivate, default warehouse and own series, plan limit under concurrency, code unique, head office protected, scope-aware lists. Open: deactivating with open documents (M03-OD-13)                                                                                                                      |
| UC-039 | Warehouse management             | R0   | DONE (API+UI) | Kinds, database-derived `sellable`, last-sellable rule, stock check via `StockProbe` (live inventory implementation), bins with rack/shelf. Product-location assistant (SRC-258) is AI, M15                                                                                                                                       |
| UC-040 | Financial year setup and locking | R0   | DONE (API+UI) | DB-enforced no-overlap, continuity, monthly periods, period/year lock (permanent), `assertPostingDateOpen`. **M10 and sales must adopt it** (CR-027/028)                                                                                                                                                                          |
| UC-041 | Tax configuration (GST)          | R0   | PARTIAL       | Effective-dated append-only rates, HSN mapping (longest prefix), composition flag, rounding, `taxRateOn` / `resolveHsnTax`. **No GST slab is pre-filled** (M03-OD-12); the tax engine that consumes it is M11                                                                                                                     |
| UC-042 | Document number series           | R0   | DONE (API+UI) | Gapless allocator (100-concurrent test, rollback leaves no gap), per branch/type/year, 16-char GST limit (DB + allocator), frozen after first issue. **A9 tax-advisor review pending**: do not use on real data until signed off                                                                                                  |
| UC-043 | Print template settings          | R0   | PARTIAL       | Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule, escaped sample-data preview. **Real document PDF endpoint and QR generation need M07**; non-hideable list is PROPOSED (M03-OD-06)                                                                                                                     |
| UC-044 | Payment modes                    | R0   | DONE (API+UI) | Seven modes, ledger required to enable (DB + `LedgerDirectory`), VPA check; the ledger is now chosen from the M10 chart (cash and bank ledgers first) instead of pasting an id; sales, receipts and supplier payments post to the mapped ledger                                                                                   |
| UC-045 | General business policies        | R0   | PARTIAL       | Typed settings with defaults, validation, audit, costing method scheduled at FY start. **Business rules must read them** (`getSetting`): negative stock (M05), edit window (M07), etc. Several defaults are PROPOSED (M03-OD-07)                                                                                                  |

## Done for other modules because they depended on M03

- **M01 UC-003**: `org.defaults` provisioner registered by default (profile, head office + warehouse, current financial year with periods, series, exempt/nil, payment modes); idempotent. M10's chart-of-accounts provisioners (`finance.defaults`, `finance.structure`) are registered too.
- **M02 UC-030**: branch scope is applied to every M03 endpoint (lists filtered, writes outside scope refused 403/404) and the `BranchDirectory` port now sees real branch data.
- **M02 branch manager**: `org` permissions added to the system roles; migration back-fills existing franchises.
- Cross-module ports added to M05 (`warehouseHasStock`), M10 (`allActiveAccounts`) and M02 (`isActiveUser`). **UC-040 / UC-195**: M10 now locks and, with a reason, reopens the latest locked month (`unlockPeriod`).

## Platform configuration, documents and import history (2026-11-04, ADR 0010)

Not use cases of the original M03 spec; added after comparing with the owner's reference prompt. Status: implemented and covered by `apps/api/test/platform-config-api.test.ts`; nothing is ACCEPTED.

| Capability          | Status  | What exists / what remains                                                                                                                                                                                                                                                                          |
| ------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field configuration | PARTIAL | Registry + per-franchise overrides (shown, required, labels en/hi/mr, order), `GET/PUT /config/fields/:screen`, editor in Configuration. Wired into `users.create`, `users.edit`, `documents.upload`; other screens still use fixed forms. Custom fields and form step layout not built (M03-OD-14) |
| Menu configuration  | DONE    | Rename + reorder only (no hide), `GET/PUT /config/menu`, applied to the sidebar, breadcrumbs and search                                                                                                                                                                                             |
| Document library    | PARTIAL | Upload, duplicate refusal (SHA-256), content check, versions, download, replace, deactivate/restore, filters, dashboard, audit. Stored in the database (4 MB); object storage, preview, virus scan, retention pending (M03-OD-15)                                                                   |
| Bulk-import history | PARTIAL | `GET /products/import-jobs` and the Import history screen with error-report download. Products only; no background queue, no XLSX, no other entities                                                                                                                                                |

## Downstream modules that now obey M03

See `M03-downstream-checklist.md` for the item-by-item check. Summary: sales (M07), stock (M05) and finance (M10) refuse inactive branches/warehouses, non-sellable stock, dates outside an open financial year, disabled payment modes; payments post to the mapped ledger; composition dealers get bills of supply; numbering uses the M03 year.

## Cross-cutting

- UI: Settings (10 tabs) in `apps/web`. Not exercised in a real browser by an automated run (the browser extension was unavailable); API calls verified live.
- Existing code that should adopt M03: `sales` (FY label, tax, numbering failures), `finance.fiscal_period` (duplicate of `org.accounting_period`).

## Needs another module or a decision

M04/M07 (regulated flags, invoice blocking and printing, PDF), M10 (posting to mapped ledgers, period adoption), M11 (tax engine), M14 (renewal reminders), M15 (location assistant), storage decision (logo/scans), tax-advisor review (A9 numbering, GST slabs, non-hideable fields), M03-OD-01..13.
