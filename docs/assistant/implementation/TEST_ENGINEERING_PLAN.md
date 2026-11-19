# Test Engineering Plan

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

Runner and environments follow the repository: `node:test`, disposable database cluster for integration, zero-warning lint, `npm run verify` [V]. No test was run for this document.

## 1. Test kinds per work package

X = required for the package.

| Package | Unit | Component | Contract | Integration | End-to-end | Authorization | Tenant isolation | Prompt-injection and tool-abuse | Business-action safety | Financial and inventory integrity | Failure and recovery | Performance and reliability | Regression |
| ------- | ---- | --------- | -------- | ----------- | ---------- | ------------- | ---------------- | ------------------------------- | ---------------------- | --------------------------------- | -------------------- | --------------------------- | ---------- |
| WP-F0   | X    |           | X        |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T1a  | X    |           |          | X           |            |               |                  |                                 |                        |                                   | X                    |                             | X          |
| WP-T1b  | X    | X         |          |             |            | X             |                  | X                               |                        |                                   |                      |                             | X          |
| WP-F1   | X    |           | X        |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-F2   |      |           |          | X           |            | X             | X                |                                 |                        |                                   |                      |                             | X          |
| WP-F3   |      |           |          | X           |            | X             |                  |                                 | X                      |                                   |                      |                             | X          |
| WP-F4   | X    | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-F5   | X    |           |          | X           |            |               |                  |                                 |                        |                                   | X                    |                             | X          |
| WP-T2a  | X    |           | X        |             |            |               |                  |                                 |                        |                                   | X                    |                             |            |
| WP-T2b  | X    | X         |          | X           |            |               |                  |                                 |                        |                                   | X                    | X                           | X          |
| WP-T1c  |      |           | X        | X           |            |               | X                |                                 |                        |                                   |                      |                             | X          |
| WP-T11a | X    |           |          |             |            |               |                  | X                               |                        |                                   |                      |                             | X          |
| WP-T2c  |      |           | X        | X           |            |               |                  |                                 |                        |                                   | X                    | X                           |            |
| WP-T3a  | X    |           | X        |             |            | X             |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T3d  | X    |           |          | X           |            | X             |                  | X                               | X                      |                                   |                      |                             | X          |
| WP-T13a |      |           |          | X           | X          | X             | X                |                                 |                        | X                                 |                      |                             | X          |
| WP-T3b  | X    |           |          | X           | X          | X             | X                | X                               | X                      | X                                 | X                    |                             | X          |
| WP-T3c  |      |           |          | X           |            | X             |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T13b |      |           |          | X           |            |               |                  |                                 | X                      | X                                 |                      |                             | X          |
| WP-T13c |      |           |          | X           |            | X             |                  |                                 | X                      |                                   |                      |                             | X          |
| WP-T10a |      |           |          | X           |            |               | X                |                                 |                        |                                   | X                    |                             | X          |
| WP-T10b | X    |           |          | X           |            |               |                  |                                 |                        |                                   |                      | X                           | X          |
| WP-T10c |      |           |          | X           |            |               |                  |                                 |                        |                                   |                      | X                           | X          |
| WP-T6a  |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      | X                           |            |
| WP-T6c  | X    | X         |          |             |            |               |                  |                                 | X                      |                                   |                      |                             | X          |
| WP-T6b  |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T6d  |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T12a |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T12b |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T12c |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T12e |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T4   | X    |           |          | X           |            |               | X                | X                               |                        |                                   | X                    |                             | X          |
| WP-T5   |      |           |          | X           |            |               | X                | X                               |                        |                                   | X                    |                             | X          |
| WP-T7   |      |           |          | X           |            | X             | X                |                                 |                        |                                   |                      |                             | X          |
| WP-T8   |      |           |          | X           |            |               |                  | X                               | X                      |                                   | X                    |                             | X          |
| WP-T11b |      |           |          |             |            |               |                  |                                 |                        |                                   |                      | X                           | X          |
| WP-T12d |      | X         |          |             |            |               |                  |                                 |                        |                                   |                      |                             | X          |
| WP-T9   |      |           | X        |             |            |               |                  |                                 |                        |                                   |                      |                             |            |
| WP-T14a |      |           |          |             |            |               |                  |                                 |                        |                                   | X                    | X                           |            |
| WP-T14b |      |           |          |             |            | X             | X                | X                               | X                      |                                   |                      |                             |            |
| WP-T14c |      |           |          |             | X          |               |                  |                                 |                        |                                   |                      |                             |            |

Regression is required for any package that changes behaviour or code; documentation-only and measurement packages list the relevant kind only.

## 2. What each kind means here

| Kind                              | Definition and existing basis                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Unit                              | Pure logic and parsers with stubbed dependencies (`tests/unit/assistant-*.test.ts` exist)               |
| Component                         | One module or browser component with its adapters (scanner, avatar, audio tests exist)                  |
| Contract                          | Provider and consumer tests per contract (`contracts/18`); parity and conformance suites                |
| Integration                       | Real modules on the disposable database; suites IT-01 to IT-13 (`modules/13`)                           |
| End-to-end                        | Use cases AUC-01 to AUC-15 through the stack with the reasoning stand-in; `e2e/` live runner exists [V] |
| Authorization                     | Role, scope and permission-loss cases (ST-03, ST-22)                                                    |
| Tenant isolation                  | ST-04 to ST-07 and per-store isolation tests                                                            |
| Prompt-injection and tool-abuse   | ST-10 to ST-14 and the evaluation corpus                                                                |
| Business-action safety            | Refusal of class D, confirmation, approval bypass (ST-14 to ST-16, ST-24)                               |
| Financial and inventory integrity | Figures equal owner reports; re-read equals approved values; no direct mutation                         |
| Failure and recovery              | Failure injection per `validation/12`; read-back after timeout                                          |
| Performance and reliability       | Measurement first; targets are DECISION REQUIRED                                                        |
| Regression                        | Existing suites for touched files unchanged                                                             |

## 3. Acceptance gates supported by the baseline

| Gate                     | Threshold                                                                                                 | Source                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Assistant evaluation     | No previously passing case fails; pass rate not down more than 3 points; all critical cases pass          | `docs/engineering/assistant-evals.md` |
| Security defects         | Zero open Critical; zero open High unless the owner accepted a dated mitigation (never on a class C path) | `security/14`                         |
| Tenant isolation         | Zero cross-tenant read, write or count                                                                    | `security/04`                         |
| Idempotency              | One business effect per confirmation; replay returns the first result                                     | `contracts/12`                        |
| Contract tests           | Every documented request, response and error case passes                                                  | `contracts/18`                        |
| Row-level security check | Every table with a tenant column has forced RLS                                                           | `docs/ci.md`                          |
| Migrations               | Apply cleanly on an empty database and a second run applies nothing                                       | `docs/ci.md`                          |

## 4. Thresholds not supported by the baseline (DECISION REQUIRED)

| Item                                                 | Needed from            | Impact                                         |
| ---------------------------------------------------- | ---------------------- | ---------------------------------------------- |
| Latency targets (voice cycle, first word, full turn) | PD-12 (owner)          | WP-T6a, WP-T10b, WP-T2b performance acceptance |
| Availability objective                               | PD-12                  | WP-T14a                                        |
| Accessibility acceptance level                       | Owner and Quality Lead | WP-T12a                                        |
| Load and concurrency level                           | Owner (topology VF-12) | WP-T10c                                        |
| Tool-call and message caps, timeouts (numeric)       | MD-03                  | WP-T2b                                         |
| Quota unit                                           | PD-13                  | WP-T10c                                        |

No target is invented in this plan.

## 5. Environments and rules

Disposable cluster only; synthetic franchises and users per role including branch- and territory-limited; reasoning stand-in with valid, malformed, truncated and slow behaviours; no network in CI; failing tests are reported with their output, never hidden. Integration and end-to-end suites run in the post-merge gate unless the owner moves them (MD-08).
