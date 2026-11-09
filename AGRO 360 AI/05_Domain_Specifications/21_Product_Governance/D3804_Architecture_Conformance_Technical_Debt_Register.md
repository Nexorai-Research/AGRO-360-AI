# D3804 — Architecture Conformance & Technical Debt Register

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored process plus an initial design-time risk register. No code exists yet, so no implementation deviation is recorded. |
| Owner / reviewers | Solution architect (owner); Engineering lead, QA lead, Security owner, Product owner |
| Sources | Blueprint V1.0 §12.4, §14, §15; Architecture V2.0; ADR register; D3701, D3702 |
| Depends on | All ADRs and implementation reviews |
| Required before | Each release |

## 1. Purpose
Keep implementation faithful to the approved architecture, and make every deviation or shortcut visible, owned, time-boxed and repaid.

## 2. Conformance mechanisms
| Mechanism | What it enforces | When |
|---|---|---|
| Architecture tests (dependency-cruiser) | No imports across module `public/` boundaries | Every commit |
| DB role tests | No module writes another module's schema | Every commit |
| RLS introspection | All tenant tables have RLS enabled and forced | Every commit |
| Immutability tests | UPDATE/DELETE denied on ledgers and posted journals | Every commit |
| Generated IDOR suite | Cross-tenant denial for every endpoint | PR + nightly |
| Property/concurrency tests | Σ movements = balance; no oversell | Nightly |
| Replay tests | One effect per idempotency key | PR |
| Contract tests | API/event compatibility | PR |
| ADR review | Material design changes reference an ADR | Design review |
| Architecture review board | Exceptions and risks | Each release |
These are the fitness functions of Blueprint §12.4 and fail the build when violated.

## 3. Deviation and waiver process
1. Any deviation from an ADR, invariant or rule is recorded here **before** merge (ID, description, rule violated, reason, risk, mitigation, owner, expiry/review date, remediation plan).
2. Approval: architect for design deviations; security owner for security/tenant deviations; finance owner for money/stock deviations; product owner for scope-affecting ones.
3. Waivers expire (maximum one release unless renewed); expired waivers block release.
4. Invariants INV-01–INV-10 (D2701) can only be waived with explicit written risk acceptance by the product owner and security/finance owners; they are not waived for convenience.
5. Closing a deviation requires evidence (merged fix, test).

## 4. Technical debt classes
| Class | Examples |
|---|---|
| Design | Shortcuts around module boundaries, temporary duplicate logic |
| Code | Missing tests, complex hotspots, dead code |
| Data | Missing constraints/indexes, unmigrated legacy structures |
| Infra | Manual steps, unpinned versions, missing alerts |
| Security | Deferred hardening, unrotated secrets |
| Documentation | Specs not updated, scaffolds not replaced |
Prioritisation by risk × effort; HIGH-risk debt (money, stock, tenant, regulated) is repaid first; reserve capacity each release (proposal 15–20%); debt interest recorded when it slows delivery or causes defects.

## 5. Register format
| ID | Type (Deviation/Debt/Risk) | Description | Rule / ADR | Severity | Owner | Opened | Expiry / review | Mitigation | Status |
Stored in the repository (`docs/architecture/conformance-register`) and exported per release.

## 6. Initial design-time risks to track (from the approved architecture)
| ID | Risk / expected tension | Rule / ADR | Severity | Planned mitigation | Review |
|---|---|---|---|---|---|
| CR-001 | Synchronous posting couples POS latency to posting rules | ADR-A4 | Medium | Compiled/cached rules; latency budget in CI; escape hatch to async-with-exceptions only if measured need | R3 |
| CR-002 | Keycloak single-realm scaling and tenant claim handling unproven | ADR-A2 | Medium | Load test; fallback to additional realms per tier | R0 |
| CR-003 | Pooled tenancy noisy-neighbour risk | ADR-A1 | Medium | Quotas, rate limits, silo upgrade path | R3 |
| CR-004 | Weighted-average costing not yet confirmed by finance | ADR-A8 | High | Finance sign-off before posting real data; strategy port | R2 |
| CR-005 | Gapless numbering/void policy unconfirmed | ADR-A9 | High | Tax advisor sign-off; configurable series | R3 |
| CR-006 | SQLite edge encryption/recovery unproven | TECH-013 | Medium | Prototype and tests before adoption | R8 |
| CR-007 | Polyglot (TypeScript + Python) operational complexity | TECH-001/003 | Medium | Few deployables; shared observability; contract tests | R7 |
| CR-008 | Documentation scaffolds still lack domain content (see Remaining Work Queue; 4 more are evidence records) | D3701 | High | Author in release order; no build from scaffolds | each |
| CR-009 | Requirements mapping unreviewed (0/425) | D3701 | High | Reviewer pass before design freeze | R0 |
| CR-010 | Hot-row contention (document series, popular SKU balance) | D2705/D2706 | Medium | Per-branch/counter series; short transactions; load tests | R3 |
| CR-011 | R5 oversized (116 rows) | D3801 | Medium | Re-slice | R4 |
| CR-012 | Open decisions in the Open Decisions Register unresolved | Decision register | High | Owner decision cadence | each |

## 7. Reporting and cadence
Per sprint: new/closed deviations and debt; per release: conformance report (fitness function results, open waivers with expiry, top-5 debts, trend); blockers flagged to the product owner. Metrics: open waivers, expired waivers (must be 0 at release), debt age, fitness function failure rate.

## 8. Roles
Architect owns the register and reviews; each deviation has a named owner; security/finance/product co-approve per class; engineering lead schedules repayment.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3804-OD-01 | Debt capacity allocation per release | Product + Engineering |
| D3804-OD-02 | Maximum waiver duration | Architect |
| D3804-OD-03 | Tooling for the register (repository files vs issue tracker) | Engineering lead |

## 10. Acceptance criteria
- AC-D3804-01: Fitness functions listed in §2 run in CI before the first slice merges.
- AC-D3804-02: No release proceeds with an expired waiver.
- AC-D3804-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Process and initial risk register authored |
