# M01 Platform & Franchise Management - status tracker

Updated: 2026-11-02. Evidence = automated tests in this repository (`npm run verify`: typecheck + lint + all tests on real PostgreSQL). Nothing here is ACCEPTED or released; acceptance needs named owner approval (Execution Governance step 6). Design record: ADR 0003.

Legend: DONE = implemented and tested | PARTIAL = part implemented, remainder listed | PENDING = can be built, not yet | BLOCKED = needs a decision or another module first.

## Use cases (24)

| UC     | Title                             | Release | Status  | Notes / what remains                                                                                                                                                                              |
| ------ | --------------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UC-001 | Create franchise                  | R0      | DONE    | Idempotent, atomic draft + resumable provisioning. Duplicate admin identity is not rejected (M01-OD-02)                                                                                           |
| UC-002 | Franchise id and code             | R0      | DONE    | Immutable, case-insensitive unique; sequence gaps possible (policy open)                                                                                                                          |
| UC-003 | Auto-provision defaults           | R0      | PARTIAL | Orchestration, leasing, resume and readiness gate done. **Provisioners for M02/M03/M10 not written** (CR-021)                                                                                     |
| UC-004 | Admin user + invite               | R0      | PARTIAL | `FranchiseCreated` + the M02 worker create the IdP account and send the Keycloak invite (verified live for ordinary users). Delivery via M14 channels (SMS) and invite expiry (M02-OD-09) pending |
| UC-005 | List / search                     | R0      | DONE    | Branch/user counts and last activity reported as unavailable until owning modules feed metering                                                                                                   |
| UC-006 | Detail and health                 | R0      | PARTIAL | Profile, plan, entitlements, provisioning, audit done; usage figures unavailable (same reason)                                                                                                    |
| UC-007 | Edit profile                      | R0      | DONE    | Optimistic lock, PII-safe audit diff. Second approval for legal name/GSTIN/state is an open decision                                                                                              |
| UC-008 | Suspend / reactivate              | R0      | PARTIAL | API gate + events done. **IdP session revocation on `FranchiseSuspended` now done** (M02 consumer, tested). Job skipping (M16) pending (CR-022); read-only mode not decided                       |
| UC-009 | Terminate with export             | R5      | PENDING | Needs UC-019 export and retention decisions (M01-OD-15)                                                                                                                                           |
| UC-010 | Plans                             | R0      | DONE    | Immutable versions, publish-completeness, retire. No prices defined (commercial)                                                                                                                  |
| UC-011 | Assign plan + overrides           | R0      | DONE    | Precedence is PROPOSED (M01-OD-06); add-ons not modelled                                                                                                                                          |
| UC-012 | Enforce usage limits              | R0      | PARTIAL | `assertWithinLimit` + `recordUsage` (atomic, concurrency-tested). **Callers not wired** (no business endpoints yet) and counting rules open (M01-OD-07)                                           |
| UC-013 | Platform users                    | R0      | BLOCKED | Needs M02/Keycloak 2FA and break-glass decision (M01-OD-08)                                                                                                                                       |
| UC-014 | Support access                    | R6      | PENDING | Not started                                                                                                                                                                                       |
| UC-015 | Global master data                | R0      | BLOCKED | Needs governance of GST rates / crop / restricted-ingredient lists (M01-OD-10) and tax review                                                                                                     |
| UC-016 | Product template catalog          | R5      | PENDING | Depends on M04 and UC-015                                                                                                                                                                         |
| UC-017 | Announcements                     | R6      | PENDING | Not started                                                                                                                                                                                       |
| UC-018 | Audit viewer                      | R0      | DONE    | Per-row hash only; chain/retention/denied-attempt audit open (CR-024)                                                                                                                             |
| UC-019 | Full data export                  | R5      | PENDING | Not started                                                                                                                                                                                       |
| UC-020 | Subscription billing records      | R6      | BLOCKED | Currency, tax, proration, gateway are commercial/tax decisions                                                                                                                                    |
| UC-421 | Subscription and contract billing | R6      | BLOCKED | As UC-020                                                                                                                                                                                         |
| UC-422 | Tenant feature entitlements       | R0      | DONE    | `EntitlementCheck` port; menu/UI side is front-end work                                                                                                                                           |
| UC-423 | Usage metering                    | R0      | PARTIAL | Idempotent monthly metering for the 3 per-month limits done. Counting of stock-type metrics (storage, devices) and feeding platform views pending                                                 |
| UC-424 | White-label branding              | R5      | PENDING | Not started                                                                                                                                                                                       |

## Cross-cutting items

| Item                                                                                                    | Status                                                                                                   |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Platform DB role `agro_platform`, scope separation, mixed-scope rejection                               | DONE                                                                                                     |
| Platform audit, idempotency, outbox events (FranchiseCreated/Suspended/Reactivated, EntitlementChanged) | DONE                                                                                                     |
| Migration upgrade path on a DB with existing franchises                                                 | DONE (tested)                                                                                            |
| Platform console UI (franchises list/create/detail/suspend/reactivate/retry/plan change, plans, audit)  | DONE (first cut, `apps/web`); plan-version editor, support access, announcements, branding still PENDING |
| Tenant self-service (usage view, plan details)                                                          | PENDING                                                                                                  |
| Dev DB migrated (`npm run env:seed`) and manual e2e with Keycloak platform.admin token                  | PENDING (not run)                                                                                        |
| Evidence record for Phase 2.6 (`npm run evidence`, commit SHA)                                          | PENDING (needs a commit)                                                                                 |
| Open Decisions Register updated with M01-OD-01..19                                                      | PENDING (owner)                                                                                          |

## Next buildable steps (no decision needed)

1. Provisioners: M03 (head-office branch, main godown, number series) and M10 (chart of accounts, fiscal period) - **but** they depend on open decisions A9 (numbering) and D2708 (CoA template); build only after those are answered or mark them PROPOSED.
2. Wire `recordUsage` / `assertWithinLimit` into the first business endpoints when they exist.
3. Platform console UI.
