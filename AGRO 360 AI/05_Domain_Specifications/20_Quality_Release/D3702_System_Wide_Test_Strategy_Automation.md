# D3702 — System-Wide Test Strategy & Automation

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for QA/architect review. No tests have been executed; thresholds are proposals. |
| Owner / reviewers | QA lead (owner); Solution architect, Security owner, DevOps lead, Frontend lead |
| Sources | D2712 (transaction slice), Doc 14, Technology Specification V2, D3604, D3701 |
| Depends on | All module specifications |
| Required before | R0 pipeline; each release gate |

## 1. Strategy
Test where the risk is. HIGH-risk rows (money, stock, regulated, tenant isolation — 243 of 445 in the coverage matrix) get the deepest, automated, repeatable evidence. Prefer many fast tests at the bottom, fewer slow ones at the top, real PostgreSQL for invariants, generated tests from contracts, and production-like staging for scale and resilience.

## 2. Test levels and ownership
| Level | Purpose | Where | Owner |
|---|---|---|---|
| Static | Lint, typecheck, architecture rules (no cross-module imports), secret/dependency scans | CI per commit | Developers |
| Unit | Domain rules, calculators, state tables, policy decisions | module `tests/` | Developers |
| Integration | DB constraints, RLS, triggers, migrations, ledgers, idempotency, outbox | real PostgreSQL containers | Developers + QA |
| Contract | OpenAPI/event schemas, provider adapters (fake providers), MCP tool schemas, TS↔Python | CI | Developers |
| API / E2E | Business journeys via HTTP and UI | staging / CI | QA |
| Non-functional | Performance, resilience, security, accessibility, localisation | scheduled + pre-release | QA + SRE + Security |
| AI evaluation | Accuracy, leakage, provenance, tool safety | dedicated harness | AI lead |
| Acceptance (UAT) | Business sign-off on journeys | staging | Product owner + users |

## 3. Cross-cutting suites (run for every module)
1. **Tenant isolation:** two seeded tenants; every endpoint, worker, cache key, file path, event and AI retrieval tested for cross-tenant denial; forged tenant claims.
2. **Authorisation matrix:** generated from the permission model: each role × endpoint allow/deny; self-approval; scope narrowing by branch.
3. **Idempotency/replay:** every mutating endpoint replayed with the same key and with a changed body.
4. **Audit:** every consequential action produces the expected audit event.
5. **Migration:** up migration on populated data; compatibility with previous app version (expand/contract); rollback or forward-fix rehearsal.
6. **Contract compatibility:** consumers (web, mobile, edge, partner) run against provider changes.
7. **Observability:** key events emit metrics/log fields; no PII in logs.

## 4. Journey catalogue (E2E)
Onboard a franchise → configure branch, tax, series → create catalogue and opening stock → procure to stock → POS sales (cash, split, credit) → returns → receipts and allocation → bank reconciliation → day-end and period close → reports → portal order (later) → recall → payroll (later) → offline sale and sync (later). Each journey has a happy path, a failure path and a permission path; data builders create all state through public APIs.

## 5. Non-functional testing
- **Performance:** budgets from D3602 (POS commit, lookups, reports); load, stress, soak; hot-row contention tests; connection pool saturation; report queries on replica.
- **Resilience:** crash points inside transactions; DB failover; Redis loss; provider timeouts; duplicate/out-of-order events; DLQ replay; restore drills.
- **Security:** authorisation and injection suites, dependency/container scans, DAST on staging, periodic penetration test (D3605).
- **Accessibility:** automated axe checks per component/page; manual keyboard and screen-reader passes on key journeys (D3505).
- **Localisation:** pseudo-locale, Hindi/Marathi rendering, number/currency/date formats, long-text layouts, print templates.
- **Compatibility:** supported browsers/Android versions and low-end hardware profile; thermal printer samples.
- **Offline (later):** command allowlist, journal durability, replay, conflict queue, revocation, no duplicate money/stock.
- **Data:** import/export fidelity, migration dry runs, anonymisation correctness.

## 6. AI testing
Golden datasets with reproducible snapshots; baseline comparison (seasonal-naive/statistical); time-based validation and leakage checks; insufficient-data behaviour; tenant-filtered retrieval; prompt-injection corpus; tool authorisation and approval-binding tests; drift and rollback drills; human-review sampling. AI outputs never gate release of non-AI features.

## 7. Test data management
Synthetic data builders; seeded reference datasets (agro catalogue, GST-like rate sets marked as test data, villages, crops); no production data in non-production; deterministic time and ID providers; data reset per test or isolated schema/tenant per suite; PII-free fixtures.

## 8. Automation and CI/CD gates
| Gate | Content | Blocks |
|---|---|---|
| Pull request | Static, unit, integration, contract, architecture, cross-tenant smoke | merge |
| Nightly | Full tenant/authz/idempotency suites, E2E, concurrency/property, fault injection | alert + triage |
| Pre-release | Performance, resilience, security scans, migration rehearsal, accessibility, UAT sign-off | release |
Flaky tests are quarantined within 24 h with an owner and fixed or deleted; no retries hiding real failures; test duration budgets per level.

## 9. Metrics and exit criteria
Track: pass rate, flakiness, defect escape rate, mean time to detect, coverage of invariant code, requirement coverage (D3701), performance trend, open defects by severity. Release exit: no Critical/High open; all HIGH-risk rows in scope verified with evidence; budgets met or waived with owner approval; evidence archived with commit SHA.

## 10. Environments and tooling (proposal)
Vitest, Supertest, Testcontainers, Playwright (+axe), k6, fast-check, Schemathesis-style contract fuzzing, pytest for Python AI, Storybook visual tests, SAST/DAST/SCA tools chosen by Security. Final selection recorded as ADR.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3702-OD-01 | Coverage thresholds by risk class | QA + Architect |
| D3702-OD-02 | Tool selection (load, DAST, visual) | DevOps + Security |
| D3702-OD-03 | UAT participants and cadence | Product owner |
| D3702-OD-04 | Device/browser support matrix | Product + Frontend |

## 12. Acceptance criteria
- AC-D3702-01: Cross-cutting suites in §3 exist and run in CI before the first feature slice merges.
- AC-D3702-02: Gates in §8 are enforced technically, not by convention.
- AC-D3702-03: Evidence format of D2712 §8 is produced automatically.
- AC-D3702-04: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
