# 17 Architecture Verification Plan

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. Architecture verification gate (Prompt 02 section 18)

| #   | Check                                                                 | Result                                                                                                              | Evidence                                                          |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | Every approved product requirement maps to an architectural component | PASS: 141 of 141 FR map to components; NF and SR mapped in `16`                                                     | `16-architectural-traceability-matrix.md`, computed at generation |
| 2   | Every component has a clear responsibility                            | PASS: 34 of 34 components have purpose and responsibility                                                           | `03`, `04`                                                        |
| 3   | Every integration has a defined boundary                              | PASS: 11 integration areas with allowed categories and gaps; external boundary CMP-12 and CMP-28                    | `07`, `08`                                                        |
| 4   | Business data ownership is preserved                                  | PASS: ownership table; assistant writes only through owner interfaces                                               | `09`, ADR-AR-06                                                   |
| 5   | Authorization is enforced at execution boundaries                     | PASS by design; **implementation not yet existing for chat writes**; design decided 2026-11-18 (ADR-AR-07 option A) | `06`, `08`, ADR-AR-04                                             |
| 6   | Tenant isolation is addressed                                         | PASS: rules and per-store test gate                                                                                 | `08`, `09`, `11`, ADR-AR-14                                       |
| 7   | Financial and inventory integrity is preserved                        | PASS: invariants listed, no direct writes, fitness test planned                                                     | `06` s3; README rules [V]                                         |
| 8   | Human approval is defined for consequential operations                | PASS: Category C approval and confirmation; Category D refused                                                      | `06`                                                              |
| 9   | Failure and recovery paths are documented                             | PASS: 14 scenarios                                                                                                  | `13`, `05`                                                        |
| 10  | Architecture decisions are traceable                                  | PASS: 15 ADRs, 6 unresolved and marked; every FR area links to ADRs in `16`                                         | `14`, `16`                                                        |
| 11  | Existing platform architecture is respected                           | PASS: DAG unchanged, extend-first, conflicts listed                                                                 | `01` s3.2                                                         |
| 12  | No unsupported technology assumptions                                 | PASS: no technology, model, provider or service named as selected; searched generated documents for product names   | Text scan at generation (see below)                               |

## 2. Fitness tests to add in the implementation phase [P]

| Test                       | Asserts                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| Single reasoning call site | Only the reasoning-port adapter makes the external call                                               |
| Tool parity                | Catalogue equals browser executors equals evaluation coverage                                         |
| No direct data writes      | Assistant code contains no direct table writes or SQL for business tables                             |
| No new DAG edge            | Existing DAG tests unchanged                                                                          |
| Isolation per store        | Tenant B and other users cannot read, count or delete tenant A or other-user rows for every new store |
| RLS check                  | Every new table with a tenant identifier has forced RLS (existing CI check)                           |
| Default-deny               | Every new route has a permission or an explicit public declaration (existing test)                    |
| Approval integrity         | Tamper, replay, expiry, wrong actor, wrong tenant and missing-permission cases fail                   |
| Untrusted-data rule        | Hostile content in records, documents, images, passages and screens never triggers a write            |
| Inert output               | Markup in data and replies is displayed literally                                                     |
| Failure messages           | Each scenario in `13` has a test and a fixed message                                                  |
| Evaluation gate            | No regression beyond the existing rule; critical cases pass                                           |

## 3. Verification per component

| Component                                                  | Verification                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------ |
| CMP-01 Assistant Launcher and Conversation Panel           | Interaction tests, accessibility checklist, hostile-markup test          |
| CMP-02 Voice Capture and Speech Output Adapter             | Pure-function tests exist; port contract tests with fakes; device matrix |
| CMP-03 Assistant Avatar and Interaction States             | Existing unit tests; reduce-motion test                                  |
| CMP-04 Optional Visual Experience (3D, camera overlay, AR) | Core flows pass with it disabled                                         |
| CMP-05 Action Confirmation Surface                         | Card values equal API values; tap-only test                              |
| CMP-06 History and Privacy Settings Surface                | Delete-all test, isolation test                                          |
| CMP-07 Session and Conversation Manager                    | Whole-turn trimming test exists; expiry tests                            |
| CMP-08 Input Normalizer and Context Collector              | Validation tests exist (message count, size, roles)                      |
| CMP-09 Response Delivery and Interruption Manager          | Stream assembler tests exist                                             |
| CMP-10 Assistant Gateway                                   | Existing controller behaviour pinned by tests before any change          |
| CMP-11 Assistant Orchestrator                              | Scripted-reasoning tests of order, caps, cancel                          |
| CMP-12 Reasoning Service Port                              | Conformance suite with a scripted stand-in; no network in CI             |
| CMP-13 Conversational Intelligence                         | Golden-set evaluation, critical cases                                    |
| CMP-14 Business Context Service                            | Existing context suites plus assistant grounding evals                   |
| CMP-15 Application Awareness Service                       | Existing scanner and evals                                               |
| CMP-16 Knowledge Service                                   | Curated Q and A, unapproved-source exclusion                             |
| CMP-17 Memory Service                                      | Isolation, expiry, injection tests                                       |
| CMP-18 Multimodal Service Bridge                           | Existing OCR suites plus injection cases                                 |
| CMP-19 Proactive Intelligence Service                      | Audience and snooze tests                                                |
| CMP-20 Outcome Intelligence                                | Metric definition tests                                                  |
| CMP-21 Tool Catalogue and Registry                         | Catalogue equals browser map equals eval coverage                        |
| CMP-22 Tool Authorization and Policy Engine                | Per-tool permission matrix tests                                         |
| CMP-23 Approval Manager                                    | Tamper, replay, expiry tests                                             |
| CMP-24 Execution Supervisor                                | Replay and partial-failure tests on a disposable database                |
| CMP-25 Audit and Decision Log                              | Audit completeness test                                                  |
| CMP-26 Business Module Integration Adapters                | Boundary tests exist                                                     |
| CMP-27 Notification and Message Port                       | Existing comms tests                                                     |
| CMP-28 External Integration Gateway                        | Existing M16 tests                                                       |
| CMP-29 Identity, Authorization and Tenant Context          | Existing permission coverage and isolation tests                         |
| CMP-30 Assistant Control Plane                             | Switch and quota tests                                                   |
| CMP-31 Privacy and Retention Manager                       | Delete-all and termination tests                                         |
| CMP-32 Observability and Cost Governance                   | Metric presence checks                                                   |
| CMP-33 Evaluation and Quality Harness                      | The harness itself is tested                                             |
| CMP-34 Offline Fallback Engine                             | Existing rule tests                                                      |

## 4. Limits

This phase verified internal consistency and evidence of existing capabilities by reading files. Nothing was executed; counts of tests, behaviour and performance are not claimed.
