# 06 Implementation Dependency Graph, Change Budget, Acceptance Criteria, Unresolved Decisions

Technology-neutral. The approved 12-phase roadmap was **not found** in the repository **[U]**; the 12 work packages below are **proposed** from the capability decomposition and must be re-mapped to the approved roadmap. Nothing is started.

## 1. Implementation Dependency Graph (D13)

| WP  | Work package                                                                                                                | Capabilities | Depends on                |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------- |
| 1   | Decisions and contracts: resolve register blockers, freeze assistant contracts, characterization tests of current behaviour | all          | approval of this baseline |
| 2   | Orchestration consolidation: one entry, guard order, loop caps, usage and latency recorded                                  | C5, C12      | 1                         |
| 3   | Security corrections: chat permission, notices, rate limiting scope, rendering and offline-cache review                     | C12          | 1                         |
| 4   | Tool unification: one catalogue (tier, permissions, executor, confirmation), server-side approval for writes                | C6           | 1, 2                      |
| 5   | Context grounding: connect the context engine, citations, freshness wording                                                 | C3, C1       | 2                         |
| 6   | Text experience and evals: production-provider baseline, real-usage cases, i18n coverage                                    | C1, C11      | 2, 5                      |
| 7   | Voice: measurement, confirm-before-write rules, accessibility                                                               | C2           | 2, 4                      |
| 8   | Persistent conversation and memory (storage design after decisions)                                                         | C8, C5       | 1, 3, 4                   |
| 9   | Knowledge: content inventory, approval, retrieval, citations                                                                | C7           | 3, 5, content owners      |
| 10  | Multimodal: route attachments to existing analyses                                                                          | C9           | 4, 7                      |
| 11  | Proactive: surface digests and alerts under permission and scope                                                            | C10          | 5, 8                      |
| 12  | Hardening and rollout: SLOs, drills, load, security review, pilot, acceptance record                                        | C12          | all                       |

```mermaid
graph TD
  WP1 --> WP2 & WP3
  WP2 --> WP4 & WP5
  WP3 --> WP4 & WP8 & WP9
  WP4 --> WP7 & WP8 & WP10
  WP5 --> WP6 & WP9 & WP11
  WP7 --> WP10
  WP8 --> WP11
  WP6 & WP7 & WP8 & WP9 & WP10 & WP11 --> WP12
```

Critical path: 1, 2, 4, 8, 11, 12. After WP2 and WP3, WP4/WP5 can proceed in parallel.

## 2. Proposed Change Budget (D14)

Classes as used in `PROMPT_08..12` reports: C1 tests and additive internal code; C2 behaviour change inside approved scope; C3 schema, new dependency, new deployable or contract change (explicit approval **before**). Ceilings are proposals and stop-points, not estimates.

| WP  | New files | Existing files touched | Schema        | New dependency / deployable | Class |
| --- | --------- | ---------------------- | ------------- | --------------------------- | ----- |
| 1   | 6         | 0                      | 0             | none                        | C1    |
| 2   | 8         | 4                      | 0             | none                        | C2    |
| 3   | 4         | 5                      | 0             | none                        | C2    |
| 4   | 10        | 6                      | to be decided | none                        | C2/C3 |
| 5   | 6         | 4                      | 0             | none                        | C2    |
| 6   | 6         | 8                      | 0             | none                        | C2    |
| 7   | 6         | 5                      | 0             | to be decided               | C2    |
| 8   | 8         | 4                      | to be decided | to be decided               | C3    |
| 9   | 12        | 4                      | to be decided | to be decided               | C3    |
| 10  | 5         | 5                      | 0             | none                        | C2    |
| 11  | 6         | 4                      | to be decided | none                        | C2/C3 |
| 12  | 8         | 6                      | 0             | none                        | C1/C2 |

**May change after approval:** `apps/api/src/assistant*.ts`, `modules/ai/**`, `apps/web/src/assistant*.js`, `scripts/evals`, `evals/assistant`, `tests/**`, `docs/assistant/**`.
**Only with extra approval:** `app.ts` registration, `config.ts`, `package.json`, workflows, proxy config, `module-dag*.json`, permission seeds.
**Must not change:** other modules' domain logic, RLS helpers, outbox, auth verification, existing migrations, M14/M16 provider contracts.
**Gates (as in the reports):** G0 repository integrity, G1 scope and budget, G2 architecture and ownership, G3 data and tenant integrity, G4 security and authorization, G5 external side effects, G6 database safety, G7 validation and testing, G8 final diff. Formal definitions are in the spec pack and were not re-read **[U]**.
**Stop conditions:** a DAG edge appears necessary; a decision blocker is unresolved; a critical eval fails; a new dependency or deployable is needed; vendor terms unclear; pre-existing failing test found (record, do not hide).

## 3. Phase-wise Acceptance Criteria (D15)

Every WP also needs: `npm run verify` on the final tree with exact counts, evidence report, no commit or push without the owner, and explicit owner acceptance.

| WP  | Acceptance                                                                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Decisions D-01..D-07 recorded; contract types and validation tests exist; characterization tests pin current chat behaviour (validation errors, stream framing, guard order, decision-log row); no behaviour change            |
| 2   | One place calls the reasoning service (test); guard order proven; loop and tool-call caps proven; usage and latency visible per turn; evals not regressed                                                                      |
| 3   | Chat permission decision implemented; data-exposure notice approved by owner; rate limit behaviour defined for multiple instances; rendering and offline-cache findings closed or accepted                                     |
| 4   | Catalogue is the single source (divergence test fails the build); every write tool has tier, permissions, schema, confirmation mode; tamper, replay, expiry and missing-permission tests pass; injection evals for writes pass |
| 5   | Answers cite context sources with freshness; DENIED/STALE alter wording; territory-limited role never gets denied kinds; grounding evals pass                                                                                  |
| 6   | Baseline for the production provider saved; pass rate not below baseline minus 3 points, critical pass; real anonymised cases added; strings present for all UI languages                                                      |
| 7   | Measured p50/p95 on the agreed device matrix reported against the owner's target (miss reported); amounts and names echoed; no write by voice alone unless decided otherwise; disclosure text approved                         |
| 8   | Consent, view, delete, expiry work; isolation tests across tenants and users; restricted data refused; retention policy implemented as decided                                                                                 |
| 9   | Only approved, unexpired content is retrievable; tenant and classification filters at the data layer proven; every answer cites or declines; curated question set results reported with the domain expert                      |
| 10  | Limits on size and type; results are structured and human-confirmed; provider-off gives a clear refusal; retention equals existing rules                                                                                       |
| 11  | Audience limited by permission and scope; background jobs use stored scope; snooze works; no outbound message without the draft-and-approve path                                                                               |
| 12  | SLOs and dashboards; kill-switch drill timed; load test at agreed concurrency; security review closed; runbook and rollback; pilot tenants chosen by owner; acceptance record signed by named owners                           |

## 4. Unresolved Decisions Register (D16)

Technology choices are deliberately listed as questions, not answers.

| ID   | Decision / question                                                                                                    | Blocks         | Owner |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | -------------- | ----- |
| D-01 | Confirm the repository's real stack and conventions are binding (not the stack named in the brief)                     | WP1            | [U]   |
| D-02 | Provide the approved 12-phase roadmap or accept the proposed work packages                                             | WP1            | [U]   |
| D-03 | Which reasoning service(s) and under what contract, residency and data terms; who approves                             | WP2, WP6       | [U]   |
| D-04 | Whether business and personal data classes may be sent outside the platform; notice and consent wording                | WP3            | [U]   |
| D-05 | Chat permission: keep broad or require the AI permission                                                               | WP3            | [U]   |
| D-06 | Tier and control for `record_payment` and `add_customer` in chat                                                       | WP4            | [U]   |
| D-07 | Which assistant actions are never allowed (posting, payments, tax filing, payroll, pricing)                            | WP4            | [U]   |
| D-08 | Retention, redaction and consent for conversation and memory; deletion on request and on termination                   | WP8            | [U]   |
| D-09 | May a spoken confirmation authorize a write                                                                            | WP7            | [U]   |
| D-10 | Voice processing location (device or server), vendor disclosure, latency targets                                       | WP7            | [U]   |
| D-11 | Knowledge sources, owners, sign-off process and retrieval approach                                                     | WP9            | [U]   |
| D-12 | Named owners for modules, prompt, tool catalogue, knowledge, incidents; module contacts                                | WP4, WP9, WP12 | [U]   |
| D-13 | Runtime topology and state sharing for rate limits and caches (single or multiple instances)                           | WP3, WP12      | [U]   |
| D-14 | Whether farmers (portal) are assistant users                                                                           | scope          | [U]   |
| D-15 | Whether images may be sent to a reasoning service directly or only through existing analyses                           | WP10           | [U]   |
| D-16 | Whether `services/ai` and `services/voice` placeholders are to be used or retired                                      | WP7, WP9       | [U]   |
| D-17 | Real messaging provider timeline (M14 is mock) for proactive outbound                                                  | WP11           | [U]   |
| D-18 | Stored historical context snapshots needed or not (PROMPT_12 deferred)                                                 | WP5, WP11      | [U]   |
| D-19 | Owner decisions M15-OD-01..05 carried over from ADR 0018                                                               | various        | [U]   |
| D-20 | Whether to correct stale statements in existing docs (for example the voice routes sentence) once read-only phase ends | docs           | [U]   |
