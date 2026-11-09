# D2712 — Transaction Test Strategy & Traceability Matrix

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for QA/architect review. Test counts and results are NOT recorded here; no test has been executed. |
| Owner / reviewers | QA lead (owner); Solution architect, Security owner, Finance owner |
| Sources | D2701–D2711; Doc 14; Blueprint V1.0 §12.4 |
| Depends on | D2701–D2711 |
| Required before | R3 release gate (test plan needed from R1) |

## 1. Test levels
| Level | Scope | Tooling (proposal) | Runs |
|---|---|---|---|
| Unit | Domain invariants, calculators (price, tax, cost), state tables | Vitest | every commit |
| Integration (real PostgreSQL) | RLS, constraints, triggers, migrations, ledger, idempotency, outbox | Vitest + Testcontainers | every commit |
| Contract | OpenAPI, event schemas, adapters with fake providers | Schemathesis/Pact-style | every commit |
| API/E2E | Golden paths and failure paths through HTTP | Supertest/Playwright | PR + nightly |
| Concurrency/property | Oversell, balance drift, duplicate posting | fast-check + parallel runners | nightly |
| Security | IDOR suite, authz matrix, mass assignment, webhook tampering | generated from OpenAPI | PR + nightly |
| Performance | Latency budgets, contention | k6 | pre-release |
| Resilience | Crash points, duplicate delivery, DLQ replay | fault-injection harness | nightly |

## 2. Environments and data
Ephemeral database per test run with migrations applied; seeded tenants (two tenants A and B for isolation), one franchise with two branches, warehouses, 50 SKUs with batches and expiry, price lists, customers with credit, suppliers, default chart of accounts. No production data. Deterministic clocks and ID generators for repeatable tests.

## 3. Requirement-to-test traceability (transaction slice)
| Req / AC | Source | Test type | Test ID prefix |
|---|---|---|---|
| Tenant isolation | INV-01, AB-01/02 | Integration + Security | TEN- |
| Append-only stock | INV-02, D2705 | Integration + Property | STK- |
| No oversell | D2705 §3 | Concurrency | CON- |
| Balanced immutable journals | INV-03, D2708 | Integration | FIN- |
| Invoice finalise atomicity | D2706 §10 | E2E + Fault injection | POS- |
| Idempotent commands | INV-06 | Integration | IDM- |
| PO transitions and approval | D2703 | Unit (table) + E2E | PO- |
| GRN quantities, batch, expiry | D2704 | Unit + Integration | GRN- |
| Costing examples | D2705 §7 | Unit | CST- |
| Payment lifecycle and unknown outcome | D2707 | Contract + E2E | PAY- |
| Period lock | INV-09 | Integration | PER- |
| Abuse cases | D2711 | Security | AB- |
| Reconciliation | D2713 | Integration | REC- |
Every acceptance criterion in D2703–D2709 and D2711 gets at least one test ID; the matrix is maintained in the repository and linked from each pull request.

## 4. Mandatory scenarios
- Golden path: PO → approve → GRN → bill match → pay; POS sale cash, split, credit; return; cancellation; receipt and allocation; period close.
- Failure injection after each step in finalise and receive; duplicate and concurrent commands; webhook duplicates, out-of-order and tampered; provider timeout (UNKNOWN).
- Boundary: zero/negative quantities, UOM rounding, 6-decimal precision, expiry today/tomorrow, tolerance edges, credit limit exact, period boundary dates.
- Permissions: every endpoint with each role (allow/deny matrix).
- Data: migration up/down on a populated database; rebuild balances from movements equals live balances.

## 5. Property tests
(1) For random sequences of movements, Σ movements = on_hand and available never negative under guard. (2) For random invoices, Σ debit = Σ credit and total = Σ lines + tax ± rounding. (3) Idempotent replay of any command sequence yields identical state.

## 6. Entry and exit criteria
Entry: specification and contract reviewed; migration present; test data builders ready. Exit for a slice: all mandatory scenarios pass; no open Critical/High defect; coverage of invariant code ≥ agreed threshold (set by QA lead); performance budgets measured and recorded; security suite green; evidence archived (commit SHA, command, tool versions, results).

## 7. Defect management
Severity: Critical (money/stock/tenant breach), High (wrong posting, authz gap), Medium, Low. Critical/High block release. Every defect has reproduction, owner, fix commit and retest evidence.

## 8. Evidence format
For each run: environment, commit SHA, command, tool versions, summary, failing test list, artifacts. Documents are not evidence of passing tests.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2712-OD-01 | Coverage thresholds | QA lead |
| D2712-OD-02 | Tooling choices confirmation | Architect |
| D2712-OD-03 | Performance targets approval | Product + Ops |

## 10. Acceptance criteria
- AC-D2712-01: Traceability matrix covers every AC of D2703–D2711.
- AC-D2712-02: CI runs levels in §1 as scheduled.
- AC-D2712-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
