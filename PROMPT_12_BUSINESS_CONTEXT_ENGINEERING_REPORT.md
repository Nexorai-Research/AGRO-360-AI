# PROMPT 12 — Business Context Engineering: Report

Status: **CONDITIONALLY ACCEPTED** (the approved read-composition slice only; see sections 19 to 21).

## 1. Executive summary

The owner approved a first slice (on-demand context, pure engine in M13, no projections, no cache) and then asked for two additions: context for credit, payables, tax, payroll and communications, and **projections so that real lag can be shown**. Both are built and tested. The engine returns the business position as **elements**, each read through its owning module's public port or governed M13 report under the caller's own access, each with its source, freshness, classification and status. Fourteen kinds exist; seven tenant-wide aggregates (finance position, payables, receivables control check, tax, compliance alerts, payroll outlook, message delivery) can be served from a stored projection that reports its real age and how far behind it is.

Correction to the earlier version of this report: it said no read port existed for credit, payables, tax, payroll or communications. That was wrong; the ports exist (`cashPosition`, `payablesDue`, `receivablesReconciliation`, `taxSummary`, `openComplianceAlerts`, `payrollOutlook`, `deliverySummary`) and are now used.

## 2. Repository baseline

- Branch `90-business-context-engineering`, created from `main` (`981e1c7`) by the owner. Prompt 11 is on its own branch and is not in this one.
- Migration numbering: Prompt 11 (PR #89) merged into `main` with `0076_m14_notification_core.sql` while this branch also used `0076`; the CI standards check (STD-001) then failed on the merged tree. `main` was merged into this branch and this branch's migration was renumbered to `0077_m13_context_projection.sql`.
- Pre-existing untracked `docs/USE_CASE_CHECKLIST.md` was not touched.

## 3. Approved scope and change budget

Approved first: WP-12-01/03/04/05, on-demand parts of 12-06/07/10, search by id and code, cache-key rules, the T0 AI view. Added at the owner's request: context for credit, payables, tax, compliance, payroll and communications, and projections (a C3 schema change: migration `0077`, one table). Still not done: stored historical snapshots, Redis cache, fuzzy search, M13 metric versions.

## 4. Files

Created: `modules/reporting/src/domain/context.ts`, `apps/api/src/context-data.ts`, `apps/api/src/context-projection.ts`, `apps/api/src/context.controller.ts`, `database/migrations/0077_m13_context_projection.sql`, `tests/unit/context-engine.test.ts`, `apps/api/test/context-api.test.ts`, `apps/api/test/context-projection.test.ts`, `docs/architecture/context-ownership.md`, this report.
Modified: `modules/reporting/src/public/index.ts`, `apps/api/src/app.ts`, `apps/api/src/scheduler.ts` (per-franchise projection refresh). Deleted: none.

## 5. Context domain model

`ContextElement` = kind, status (`AVAILABLE`, `DENIED`, `MISSING`, `ERROR`), value kind (`ACTUAL`, `DERIVED`, `ESTIMATED`), classification, freshness class, age, provenance (source module, source ref, source time, processing time, projection version), truncated flag, data and notes. Seven kinds exist.

## 6. Source-ownership matrix

See `docs/architecture/context-ownership.md` (fourteen kinds, owner, port, class, limit, mode, permission). Not included: purchase-order and goods-receipt status (no aggregate read port) and per-customer credit exposure (personal data).

## 7. Aggregation and projection architecture

Read-time composition in the API layer through owner ports, plus a stored projection (`reporting.context_projection`) for seven tenant-wide aggregates. Refresh runs per franchise in the scheduler: a missing or failed projection is read again, an OK one when older than half its limit or when a newer outbox event exists and it is 30 s old. Every read is recomputed from the owner, so duplicate and out-of-order events can only cause an extra read. Each kind is read in its own savepoint; five failures in a row quarantine it (audited) until an audited, idempotent rebuild. Eventual consistency is visible: every projected element carries `mode`, `projectedAt`, `lagSeconds` and `pendingEvents`.

## 8. Context resolution and API status

Routes (all read-only, guarded): `GET /context/business`, `/branches`, `/sales`, `/inventory`, `/products`, `/customers`, `/ai`. Tested: unknown query parameters (including a tenant id) are refused; an id of another franchise or a branch outside scope is "not found"; several matches are `AMBIGUOUS` and none is chosen; an id or unique code resolves; limits are clamped at 200 and the platform maximum is enforced; bad dates, limits and ids give 400.

## 9. Business snapshot results

Stored **historical** snapshots are not implemented. A projection is the current state only and keeps no history; the business context is a point-in-time read with `asOf`.

## 10. Freshness and provenance

Freshness classes with a per-kind limit. Stale is never labelled real-time. For a projection the age counts from the time the owner was read, and the lag is the age of the oldest change the projection has not seen; a lag longer than the limit makes the element STALE although it was read a moment ago (tested with an hour-old pending change). Source time and processing time stay apart. Limitations that remain: the event-to-kind mapping is coarse (any change may count), so lag is over-reported rather than under-reported; and the watermark compares uuidv7 ids, so a change that commits late with an earlier id can be missed until the next age-based refresh (at most half the limit).

## 11. Search and cache

Search is by id or exact code; a name match is only an ambiguous candidate list. No Redis cache; `cacheKey` is implemented and tested so the isolation dimensions are fixed first. The projection table is not a per-user cache: it is served only to a person with all permissions and all branches.

## 12. Data governance and privacy

Customer context returns only id, code, name, category, village and status (no phone, GSTIN, address, PIN); branch context omits GSTIN, phone, address and manager; product context omits cost and regulated flags. A territory-limited role gets `DENIED` for customers. The AI view removes personal fields at every depth and withholds personal-class elements whole. Retention and deletion policy: not addressed, since nothing is stored.

## 13. M13 and M15 integration

M13: dashboard, sales, stock, finance position and tax context use the existing governed reports, so figures follow M13's definitions and masking. M15: `GET /context/ai` gives tier T0 facts with provenance (including projection mode and lag), bounded, with customer and payroll data withheld whole and an always-empty `claims` list. It is not wired into any M15 feature yet.

## 14. Reliability and recovery

Tested on real PostgreSQL: a failing source is isolated by savepoint (the other six still refresh, the transaction is not aborted), retried, quarantined after five failures with an audit record, not retried by itself, read live meanwhile (and shown as ERROR if the live read also fails), and restored by an audited rebuild that resets its count. Repeating a refresh is harmless. The stored error is the class name only (a test proves a message containing a number is not stored). Not tested: a worker crash in the middle of a refresh (the transaction rolls back as a unit), Redis loss (no Redis), schema-version mismatch between a stored projection and a newer engine (projection_version is stored but no migration path is built).

## 15. Security and tenant isolation

Tested over HTTP and on the database: cross-franchise branch, customer, product ids; roles without each permission; unauthenticated; territory-limited role; tenant parameter refused; personal fields absent; a branch-limited person is never given the whole-franchise projection (read live with their scope, or denied for the reconciliation); another franchise sees no projection rows (RLS). Not tested: stale authorization after a role change mid-session.

## 16. Test commands and verified outcomes

Run on the disposable cluster `agro360-pgtest` (127.0.0.1:55433); the development database was not used.

- `tests/unit/context-engine.test.ts`: 12 of 12 pass.
- `apps/api/test/context-api.test.ts`: 9 of 9 pass.
- `apps/api/test/context-projection.test.ts`: 5 of 5 pass.
- `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run docs:check`, `node scripts/ci/standards.ts`: pass.
- Full `npm test` on the final merged tree (`main` with Prompt 11 merged in, migrations `0076` and `0077`, the architecture tests and every earlier module suite): **1471 of 1471 pass, 0 fail**. An earlier run before the merge passed 1454 of 1454.
- CI Security check (gitleaks on the pull-request commits, dependency audit): reproduced locally; one reviewed false positive (a made-up test fixture) is recorded by fingerprint in `.gitleaksignore`; no leaks found, no high or critical advisories.

## 17. Architecture conformance

M13 stays free of imports; the engine adds no cross-module SQL; the API composes owner ports as the existing AI data layer does.

## 18. Safety gates

G0 pass; G1 pass (approved budget); G2 pass; G3 pass; G4 pass for the tested cases; G5 pass (no external call); G6 pass (no schema change); G7 partial; G8 pending final diff review.

## 19. Unresolved dependencies

Read ports for purchase-order and goods-receipt status; a decision on stored historical snapshots and their reproducibility rules; a finer event-to-kind mapping if lag precision matters.

## 20. Residual risks

1. The projection is a second copy of aggregates (derived, rebuildable, never authoritative). A defect in a refresh could serve an old aggregate; the lag and age fields and `?source=live` exist for that reason.
2. Lag is conservative (over-reports) because events are not mapped to kinds.
3. A late-committing event with an earlier uuidv7 can be missed until the age-based refresh.
4. Context is built per request in one transaction; live kinds pay the report cost each time (bounded by limits, not cached).
5. The combined route needs `reports.sales`; people without it use the specific routes.

## 21. Deferred work

Stored historical snapshots, Redis cache, fuzzy and cross-entity search, purchase-order and goods-receipt context, per-kind event mapping, M13 metric versions in provenance, wiring `/context/ai` into M15 features, schema-version handling for stored projections, retention rules if history is ever stored.

## 22. Final acceptance recommendation

**CONDITIONALLY ACCEPTED** for the delivered scope (live context for fourteen kinds, projections with lag, quarantine and rebuild, T0 AI view). Conditions: the deferred items in section 21 are scheduled,.
