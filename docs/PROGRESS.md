# AGRO 360 AI - implementation progress

> **Generated** by `npm run docs:progress` from the module trackers in `docs/modules/`. Do not edit by hand: change the tracker (or an ADR / the conformance register) and regenerate. A test fails if this file is stale.

Nothing here is ACCEPTED: acceptance needs named owner approval (Execution Governance step 6). DONE = implemented and covered by automated tests; BLOCKED = needs another module or an owner decision.

## Modules at a glance

| Module | Use cases | Done | Partial | Pending | Blocked | Tracker |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| M01 Platform & Franchise Management | 24 | 8 | 6 | 6 | 4 | [M01-status.md](modules/M01-status.md) |
| M02 Identity, Access & Security | 19 | 11 | 8 | 0 | 0 | [M02-status.md](modules/M02-status.md) |
| M03 Organisation & Configuration | 10 | 4 | 6 | 0 | 0 | [M03-status.md](modules/M03-status.md) |
| M04  | 29 | 8 | 8 | 13 | 0 | [M04-status.md](modules/M04-status.md) |
| **Tracked so far** | **82** | **31** | **28** | **19** | **4** | |

Modules M04-M16 have no tracker yet (not started); the full scope is in `06_Modules/README.md` of the documentation pack (445 use cases).

## M01 Platform & Franchise Management

**Completed (8):** UC-001 Create franchise; UC-002 Franchise id and code; UC-005 List / search; UC-007 Edit profile; UC-010 Plans; UC-011 Assign plan + overrides; UC-018 Audit viewer; UC-422 Tenant feature entitlements

**Pending / partial / blocked (16):**

- **UC-003 Auto-provision defaults** - PARTIAL: Orchestration, leasing, resume and readiness gate done. M02 (identity.defaults) and M03 (org.defaults) provisioners now registered by default and tested; M10 chart of accounts / fiscal defaults still missing (D2708)
- **UC-004 Admin user + invite** - PARTIAL: FranchiseCreated + the M02 worker create the IdP account and send the Keycloak invite (verified live for ordinary users). Delivery via M14 channels (SMS) and invite expiry (M02-OD-09) pending
- **UC-006 Detail and health** - PARTIAL: Profile, plan, entitlements, provisioning, audit done; usage figures unavailable (same reason)
- **UC-008 Suspend / reactivate** - PARTIAL: API gate + events done. IdP session revocation on FranchiseSuspended now done (M02 consumer, tested). Job skipping (M16) pending (CR-022); read-only mode not decided
- **UC-009 Terminate with export** - PENDING: Needs UC-019 export and retention decisions (M01-OD-15)
- **UC-012 Enforce usage limits** - PARTIAL: assertWithinLimit + recordUsage (atomic, concurrency-tested). Callers not wired (no business endpoints yet) and counting rules open (M01-OD-07)
- **UC-013 Platform users** - BLOCKED: Needs M02/Keycloak 2FA and break-glass decision (M01-OD-08)
- **UC-014 Support access** - PENDING: Not started
- **UC-015 Global master data** - BLOCKED: Needs governance of GST rates / crop / restricted-ingredient lists (M01-OD-10) and tax review
- **UC-016 Product template catalog** - PENDING: Depends on M04 and UC-015
- **UC-017 Announcements** - PENDING: Not started
- **UC-019 Full data export** - PENDING: Not started
- **UC-020 Subscription billing records** - BLOCKED: Currency, tax, proration, gateway are commercial/tax decisions
- **UC-421 Subscription and contract billing** - BLOCKED: As UC-020
- **UC-423 Usage metering** - PARTIAL: Idempotent monthly metering for the 3 per-month limits done. Counting of stock-type metrics (storage, devices) and feeding platform views pending
- **UC-424 White-label branding** - PENDING: Not started

## M02 Identity, Access & Security

**Completed (11):** UC-021 Login with franchise code; UC-022 Logout / revocation; UC-023 Refresh rotation; UC-027 Franchise users; UC-028 Custom roles; UC-031 Sessions / devices; UC-032 Brute-force lockout; UC-035 Tenant isolation; UC-398 Device registration / revocation; UC-399 Device permissions; UC-403 Security incident workflow

**Pending / partial / blocked (8):**

- **UC-024 Forgot / reset password** - PARTIAL (PARTIAL / BLOCKED): Keycloak e-mail reset works (SMTP to Mailpit in dev). SMS OTP needs M14 channels; 3 requests/hour policy not configurable in Keycloak without a custom authenticator
- **UC-025 Password policy** - PARTIAL: Per-franchise policy stored with source floors (8 chars, letters+numbers, last 3), GET/PUT /settings/security. Applying it inside Keycloak per franchise is not possible in one realm (policy is realm-wide) - needs a custom authent...
- **UC-026 TOTP 2FA** - PARTIAL: Admin MFA reset (audited, reason, sessions revoked) and per-role requirement stored. Enrolment/challenge is Keycloak; mandating MFA per franchise role needs the same custom authenticator
- **UC-029 Permission matrix** - PARTIAL: Catalogue (5 identity codes), licence-aware matrix, server enforcement, default-deny on every route. Other modules' codes arrive with their modules
- **UC-030 Branch scoping** - PARTIAL: Directory scope resolved and fail-closed; assertBranchAllowed primitive tested. Applied to every M03 endpoint (branches, warehouses, licences, number series) and tested over HTTP; M05/M07 business endpoints still to apply it
- **UC-033 Profile / preferences** - PARTIAL: GET/PUT /me/preferences (language en/hi/mr with English fallback, date format, theme, printer, default branch, display name). Photo upload pending storage decision M02-OD-14
- **UC-034 Approval limits** - PARTIAL: Role limits, maker-checker approvals done. Domain services (sales/purchase/inventory) must call requestApproval/getEffectiveLimit when they exist; expiry/escalation open (M02-OD-15)
- **UC-404 Session / device anomaly monitoring** - PARTIAL: Event ingestion + two rules (many failures from several addresses; token reuse). No automatic feed from Keycloak events yet (needs the Keycloak event listener); AI-based anomaly scoring belongs to M15

## M03 Organisation & Configuration

**Completed (4):** UC-038 Branch management; UC-039 Warehouse management; UC-040 Financial year setup and locking; UC-042 Document number series

**Pending / partial / blocked (6):**

- **UC-036 Franchise company profile** - PARTIAL: GET/PUT /settings/company: PAN/GSTIN/IFSC validation, GSTIN must embed PAN and state, optimistic lock, history for "new documents only", audit names fields never values. Logo upload pending storage decision (M03-OD-03); "logo app...
- **UC-037 Agro licence register** - PARTIAL: Register per branch, status chips derived in SQL, categories, checkLicenceForSale / assertLicenceAllowsSale ports with audited override. Scan upload pending storage; "expired licence blocks the invoice" and "licence numbers print...
- **UC-041 Tax configuration (GST)** - PARTIAL: Effective-dated append-only rates, HSN mapping (longest prefix), composition flag, rounding, taxRateOn / resolveHsnTax. No GST slab is pre-filled (M03-OD-12); the tax engine that consumes it is M11
- **UC-043 Print template settings** - PARTIAL: Per-type paper (A4/A5/80 mm/58 mm) and field toggles, mandatory-field rule, escaped sample-data preview. Real document PDF endpoint and QR generation need M07; non-hideable list is PROPOSED (M03-OD-06)
- **UC-044 Payment modes** - PARTIAL: Seven modes, ledger required to enable (DB + LedgerDirectory), VPA check. "UPI posts to the mapped ledger" needs M07/M10 posting
- **UC-045 General business policies** - PARTIAL: Typed settings with defaults, validation, audit, costing method scheduled at FY start. Business rules must read them (getSetting): negative stock (M05), edit window (M07), etc. Several defaults are PROPOSED (M03-OD-07)

## M04 

**Completed (8):** UC-046 Product category hierarchy; UC-047 Create product (SKU); UC-048 Edit product with change history; UC-049 Deactivate or archive product; UC-050 Brand and manufacturer master; UC-051 Units of measure and conversions; UC-052 Product variants and pack sizes; UC-054 Technical composition and grade

**Pending / partial / blocked (21):**

- **UC-053 HSN and GST mapping** - PARTIAL: Effective-dated HSN/tax category per product, HSN-library check or explicit confirm, bulk update by category/HSN/products with dry run, missing-HSN report, taxFor(sku, date) port. Sales tax is still 0: needs the tax engine (M11)...
- **UC-055 Batch and lot tracking settings** - PARTIAL: Flags with category defaults; stock receipts refuse a missing batch (BATCH_REQUIRED). GRN screens and batch uniqueness per supplier need M06
- **UC-056 Expiry and shelf-life rules** - PARTIAL: Expiry flag, shelf life, computeExpiry, receipts refuse a batch without expiry (EXPIRY_REQUIRED), expired batches not issued (M05). GRN auto-compute and germination-test validity need M06/M11
- **UC-057 Pricing and price lists** - PARTIAL: Draft/publish/revise/end lists, fixed or percent lines, MRP check, deterministic priceFor (customer > category > default) returning list and revision. Sale now resolves the price when a line has no typed price (customer > categor...
- **UC-058 Branch-specific pricing** - PENDING: Not in this slice; priceFor has room for a branch level
- **UC-059 Barcode generation and label printing** - PARTIAL: Internal EAN-13 (2-prefix range), manufacturer barcodes validated, unique per franchise, lookup by barcode, label data + SVG symbol and browser print sheet. Server PDF and batch/expiry labels pending (library decision M04-OD-09)
- **UC-060 Product images and documents** - PENDING: Needs the storage decision (M02-OD-14)
- **UC-061 Bulk product import** - PARTIAL: CSV template, validate with row/column errors, commit all-or-nothing or row-wise, report, create/update by code. CSV only (no XLSX); DB-state errors (HSN library, duplicates, SKU limit) appear at commit
- **UC-062 Bulk product export** - PARTIAL: Same columns as import, filter-aware, cost only with permission, formula-injection guard, export then re-import = unchanged. Synchronous up to 10,000 rows; background job pending
- **UC-063 Regulated and restricted product flags** - PARTIAL: Regulated type (FERTILIZER/PESTICIDE/SEED/NONE), flags, banned/sale-blocked. Sales refuses non-sellable products and checks the M03 licence for the regulated type. Sale requires farmerRef (stored on the invoice) when a product ne...
- **UC-064 Subsidized fertilizer configuration** - PENDING: Not in this slice
- **UC-065 Crop-product mapping** - PENDING: Not in this slice
- **UC-288 Customer-specific price lists** - PENDING: Needs M08; assignments already support customer ids
- **UC-289 Wholesale and retail price tiers** - PENDING: Not in this slice
- **UC-290 Product bundles and kits** - PENDING: Not in this slice
- **UC-318 Fertilizer grade and nutrient attributes** - PENDING: Grade/NPK columns exist; data-driven attribute sets pending (D2901-OD-01)
- **UC-319 Seed variety and crop attributes** - PENDING: Crop/variety columns exist; attribute sets pending
- **UC-320 Pesticide active ingredient and classification** - PENDING: Ingredients exist; toxicity class and registration pending
- **UC-321 Safety Data Sheet records** - PENDING: Needs storage decision
- **UC-322 Product label and instruction versioning** - PENDING: Not in this slice
- **UC-334 Product substitution compatibility constraints** - PENDING: Not in this slice

## Architecture decisions awaiting owner approval

- [ADR 0001 — Repository layout and R0 tooling](adr/0001-repository-and-tooling.md) - no status line
- [ADR 0002 - Platform foundation before business modules](adr/0002-platform-foundation.md) - Accepted (implementation decision, R0). Refines SAD V3.0 §8.5 (outbox), §10 (identity and authorization), §13...
- [ADR 0003 - M01 Platform & Franchise Management, slice 1 (franchise core)](adr/0003-m01-platform-franchise-slice-1.md) - PROPOSED - implementation decisions awaiting owner approval (the owner chose the recommended option for items...
- [ADR 0004 - M02 Identity, Access & Security, slice 1 (directory, roles, access resolution)](adr/0004-m02-identity-access-slice-1.md) - PROPOSED - implementation decisions awaiting owner approval. Refines SAD V3.0 §6.3 (L1), §10, ADR-A2 (Keycloa...
- [ADR 0005 - M03 Organisation & Configuration (UC-036..045)](adr/0005-m03-organisation-configuration.md) - PROPOSED - implementation decisions awaiting owner approval. Refines SAD V3.0 §6.3 (L2), ADR-A9 (numbering),...
- [ADR 0006 - M04 Product Catalogue & Pricing (UC-046..065)](adr/0006-m04-product-catalogue-pricing.md) - PROPOSED - implementation decisions awaiting owner approval. Refines D2901, D3103, D3104 and the refined UC s...

## Conformance register: 15 open or partly mitigated of 22

- **CR-013** (Low) Single package + subpath imports instead of Bun workspaces + Turborepo - Open
- **CR-014** (Low) pg + SQL instead of Drizzle ORM - Open
- **CR-015** (Low) node:test instead of Vitest - Open
- **CR-016** (Medium) NestJS API, authn/z (OIDC), outbox relay worker, OpenAPI generation not yet implemented - Open
- **CR-017** (Medium) Tax is a stub (0); credit tender not supported; no returns/cancellation flows - Open
- **CR-018** (Low) Audit rows carry a per-row hash but no chain - Open
- **CR-019** (Low) Fiscal-year label function uses April–March convention - Open
- **CR-020** (Medium) Costing = weighted average per batch balance row (not per SKU/warehouse across batches) - Open
- **CR-021** (Medium) M01 provisioning has no registered provisioners yet: M02 (roles), M03 (branch/warehouse/series), M10 (chart of accounts, fiscal year) must register t... - Partly mitigated: M02 and M03 provisioners are registered by default; M10 (chart of accounts, D2708) still missing
- **CR-022** (Medium) Franchise lifecycle is enforced at the API gate (15 s per-instance cache); Keycloak login / refresh-token revocation (M02) and scheduled-job skipping... - Partly mitigated: M02 revokes IdP sessions on FranchiseSuspended (live-verified); job skipping (M16) pending
- **CR-023** (Low) Error codes differ from D2709: header problems use VALIDATION (422) and permission failures FORBIDDEN where D2709 lists VALIDATION_FAILED (400) / PER... - Open
- **CR-024** (Low) Platform audit has a per-row hash only (no chain); denied platform attempts (401/403) are neither audited nor logged (only the HTTP response exists);... - Open
- **CR-026** (Medium) Permission cache is per API instance (10 s); revocation on other replicas converges within the TTL; Keycloak sessions ARE revoked on deactivation by... - Open
- **CR-028** (Medium) sales derives the FY label with fyLabel() (April-March) instead of financialYearLabelFor; tax is still a stub (0) and does not read org.tax_rate - Partly mitigated: sales now uses M03 for branch/warehouse state, financial year + period lock, numbering year, composit...
- **CR-029** (High) Number-series design (ADR-A9) and the GST non-hideable print fields are PROPOSED; tax-advisor review pending - Open

## How to keep this current

1. When a use case moves, edit its row in `docs/modules/Mxx-status.md` (status + what exists / what remains). Add `Mxx-status.md` for a new module (same table shape).
2. Record design choices in a new `docs/adr/` file and gaps in `docs/architecture/conformance-register.md`.
3. Run `npm run docs:progress` (regenerates this file). `npm run verify` fails if you forget.
