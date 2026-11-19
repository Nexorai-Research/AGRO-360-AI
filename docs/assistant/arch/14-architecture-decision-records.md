# 14 Architecture Decision Records

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

Format follows `docs/adr`. Decisions are marked **UNRESOLVED** where repository evidence is insufficient; none selects a technology. If accepted they move to `docs/adr/` with the next number (last existing: 0021).

| ID        | Title                                                                                              | Status                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| ADR-AR-01 | One assistant path and one gateway; extend, do not replace                                         | APPROVED (owner, 2026-11-18) (supported by repository evidence)                                                                            |
| ADR-AR-02 | Orchestration lives in the API layer; M15 stays a consumer of plain data                           | APPROVED (owner, 2026-11-18) (follows ADR 0016 and 0018)                                                                                   |
| ADR-AR-03 | Reasoning capability behind a port; provider and model not selected                                | APPROVED (owner, 2026-11-18) boundary; data sharing allowed in minimised form after notice (2026-11-18); **provider selection UNRESOLVED** |
| ADR-AR-04 | Model output is never authorization; platform code decides on every tool call                      | APPROVED (owner, 2026-11-18)                                                                                                               |
| ADR-AR-05 | Unify chat tools and the M15 action registry into one catalogue                                    | APPROVED (owner, 2026-11-18)                                                                                                               |
| ADR-AR-06 | Execution only through owning modules; drafts for consequential operations; verify after execution | APPROVED (owner, 2026-11-18) (consistent with README rules)                                                                                |
| ADR-AR-07 | Where write tools execute: browser with the person's token or server-supervised                    | DECIDED by owner 2026-11-18: option A                                                                                                      |
| ADR-AR-08 | Business facts come from the existing context service and owner ports; no second aggregator        | APPROVED (owner, 2026-11-18)                                                                                                               |
| ADR-AR-09 | Conversation, memory and retention: boundary now, storage mechanism later                          | **UNRESOLVED mechanism**; boundary APPROVED (owner, 2026-11-18)                                                                            |
| ADR-AR-10 | Knowledge retrieval boundary; mechanism not decided                                                | **UNRESOLVED mechanism**; boundary APPROVED (owner, 2026-11-18)                                                                            |
| ADR-AR-11 | Proactive intelligence reuses outbox, scheduler and notification records                           | APPROVED (owner, 2026-11-18)                                                                                                               |
| ADR-AR-12 | Voice and visuals as adapters; speech processing location undecided                                | **UNRESOLVED location**; adapter boundary APPROVED (owner, 2026-11-18)                                                                     |
| ADR-AR-13 | Shared limits, caches and scheduling across instances                                              | **UNRESOLVED**                                                                                                                             |
| ADR-AR-14 | Every new assistant store and cache is tenant and user isolated with tests before release          | APPROVED (owner, 2026-11-18)                                                                                                               |
| ADR-AR-15 | Scope is agro-retail only; platform administration is never assistant-reachable                    | DECIDED by owner (PD-02, 2026-11-18) for verticals; APPROVED (owner, 2026-11-18) for platform administration                               |

## ADR-AR-01 One assistant path and one gateway; extend, do not replace

| Field                   | Content                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED (supported by repository evidence)                                                                                                   |
| Context                 | An assistant exists with guards, logging, tools and evals [V]; `web-ar-assistant.md` warns a second path bypasses screening and usage records |
| Requirements            | FR-TXT-01, FR-GOV-01, FR-GOV-02; principle of a unified layer                                                                                 |
| Alternatives            | A: extend the current gateway. B: add a new assistant service beside it. C: replace it                                                        |
| Evaluation criteria     | Preserves guards and logs; no duplicated capability; migration risk                                                                           |
| Selected decision       | A                                                                                                                                             |
| Consequences            | Gateway stays the single entry; internals refactored behind it                                                                                |
| Risks                   | Gateway grows large (XR-03)                                                                                                                   |
| Rejected alternatives   | B duplicates governance; C discards verified behaviour                                                                                        |
| Validation requirements | Characterization tests of current behaviour before change; fitness test: one place makes the reasoning call                                   |

## ADR-AR-02 Orchestration lives in the API layer; M15 stays a consumer of plain data

| Field                   | Content                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED (follows ADR 0016 and 0018)                                                                                  |
| Context                 | M15 imports no module; DAG forbids core calling M15 [V]                                                               |
| Requirements            | Cross-module composition for context and tools                                                                        |
| Alternatives            | A: API-layer orchestrator composing public ports. B: add DAG edges from M15 to modules. C: orchestrate in the browser |
| Evaluation criteria     | Respect DAG, testability, security                                                                                    |
| Selected decision       | A                                                                                                                     |
| Consequences            | New orchestrator component in the API layer; pure logic stays in M15                                                  |
| Risks                   | API layer complexity                                                                                                  |
| Rejected alternatives   | B breaks the DAG and needs a DAG change approval; C moves authority to the browser                                    |
| Validation requirements | `boundaries.test.ts` and `dag-change-control.test.ts` unchanged and green                                             |

## ADR-AR-03 Reasoning capability behind a port; provider and model not selected

| Field                   | Content                                                                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED boundary; **provider selection UNRESOLVED**                                                                               |
| Context                 | External reasoning is configured in `config.ts` with two modes [V]; selection and terms are outside Prompt 02                      |
| Requirements            | NF-01, NF-06, NF-14, FR-GOV-07                                                                                                     |
| Alternatives            | A: a capability-based port with a stand-in for tests. B: call a specific vendor directly from components. C: no external reasoning |
| Evaluation criteria     | Replaceability, testability without network, data-exposure control                                                                 |
| Selected decision       | A (boundary only)                                                                                                                  |
| Consequences            | All components depend on the port, not on a vendor; a stand-in makes CI network-free                                               |
| Risks                   | Port too thin or too leaky                                                                                                         |
| Rejected alternatives   | B couples design to a vendor; C cannot meet requirements                                                                           |
| Validation requirements | Conformance tests against a scripted stand-in; open decision recorded (PRS PD-09)                                                  |

## ADR-AR-04 Model output is never authorization; platform code decides on every tool call

| Field                   | Content                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED                                                                                                                                |
| Context                 | Prompt injection and confused-deputy risk; today only tool names are checked on the server [V]                                          |
| Requirements            | SR-02, SR-04, SR-07; FR-ACT-02, FR-ACT-05, FR-ACT-11                                                                                    |
| Alternatives            | A: server-side catalogue, permission, scope, tier and approval on each call. B: rely on model instructions. C: browser-side checks only |
| Evaluation criteria     | Security, auditability                                                                                                                  |
| Selected decision       | A                                                                                                                                       |
| Consequences            | Server validates arguments, not just names; approvals bind payload                                                                      |
| Risks                   | Latency of extra checks                                                                                                                 |
| Rejected alternatives   | B and C are not enforceable                                                                                                             |
| Validation requirements | Tamper, replay, expiry, missing-permission and injection tests                                                                          |

## ADR-AR-05 Unify chat tools and the M15 action registry into one catalogue

| Field                   | Content                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Status                  | PROPOSED                                                                                                           |
| Context                 | Two lists with different controls [V `assistant-core.ts` TOOLS versus `ToolRegistry`/`ACTIONS`]                    |
| Requirements            | FR-ACT-01, FR-APP-*                                                                                                |
| Alternatives            | A: one catalogue with executor attribute. B: keep two lists. C: move all tools to the registry and drop chat tools |
| Evaluation criteria     | Consistency, risk, effort                                                                                          |
| Selected decision       | A                                                                                                                  |
| Consequences            | Catalogue metadata single source; browser map and eval coverage checked against it                                 |
| Risks                   | Migration of existing tools                                                                                        |
| Rejected alternatives   | B keeps divergence; C loses UI tools that are browser-only                                                         |
| Validation requirements | Parity test: catalogue equals browser executors equals eval coverage                                               |

## ADR-AR-06 Execution only through owning modules; drafts for consequential operations; verify after execution

| Field                   | Content                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED (consistent with README rules)                                                                                                           |
| Context                 | Ledgers append-only, journals balanced, idempotent commands, forced RLS [V]                                                                       |
| Requirements            | FR-ACT-03, FR-ACT-05, FR-ACT-07, FR-ACT-10, FR-VER-01, FR-VER-02                                                                                  |
| Alternatives            | A: module endpoints and ports only, with a supervisor. B: assistant writes through its own data access. C: assistant executes everything directly |
| Evaluation criteria     | Integrity, auditability, least privilege                                                                                                          |
| Selected decision       | A                                                                                                                                                 |
| Consequences            | Execution supervisor component; fitness test forbids direct SQL in assistant code                                                                 |
| Risks                   | Some modules lack a draft path (see `07`)                                                                                                         |
| Rejected alternatives   | B and C bypass invariants                                                                                                                         |
| Validation requirements | Replay, partial-failure and re-read tests on a disposable database                                                                                |

## ADR-AR-07 Where write tools execute: browser with the person's token or server-supervised

| Field                   | Content                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | DECIDED by owner 2026-11-18: option A (see `../decisions/README.md`)                                                                                        |
| Context                 | Today the browser executes with the person's token [V]; server-side approval requires the server to know the proposal                                       |
| Requirements            | FR-ACT-05, FR-ACT-06, FR-VOI-10                                                                                                                             |
| Alternatives            | A: browser executes after server issues approval. B: server executes on behalf of the person with a delegated credential. C: keep browser-only confirmation |
| Evaluation criteria     | Authority preserved, tamper resistance, audit, complexity                                                                                                   |
| Selected decision       | A: the browser executes with the person's own token after a server-issued single-use approval bound to the exact payload; no delegated server credential    |
| Consequences            | Decision needed after ADR-AR-05 and security review                                                                                                         |
| Risks                   | A leaves execution in an untrusted client; B needs a delegation mechanism not present [U]                                                                   |
| Rejected alternatives   | C does not meet FR-ACT-05                                                                                                                                   |
| Validation requirements | Security review and a threat test for each option before selection                                                                                          |

## ADR-AR-08 Business facts come from the existing context service and owner ports; no second aggregator

| Field                   | Content                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED                                                                                                                                                |
| Context                 | Context engine exists, conditionally accepted, unwired [V]                                                                                              |
| Requirements            | FR-CTX-05, FR-BIZ-*, FR-CNV-06                                                                                                                          |
| Alternatives            | A: connect the assistant to CMP-14 and add missing read ports in owners. B: build an assistant-specific aggregator. C: continue with generic reads only |
| Evaluation criteria     | Single source of truth, freshness, privacy                                                                                                              |
| Selected decision       | A                                                                                                                                                       |
| Consequences            | Assistant answers carry provenance; gaps become owner-module requests                                                                                   |
| Risks                   | Context engine limits (no history, per-request cost)                                                                                                    |
| Rejected alternatives   | B duplicates; C lacks provenance                                                                                                                        |
| Validation requirements | Grounding evaluations equal owner reports                                                                                                               |

## ADR-AR-09 Conversation, memory and retention: boundary now, storage mechanism later

| Field                   | Content                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Status                  | **UNRESOLVED mechanism**; boundary PROPOSED                                                                      |
| Context                 | No store exists; retention not decided (PD-07)                                                                   |
| Requirements            | FR-CNV-11, FR-MEM-*, NF-15, SR-11                                                                                |
| Alternatives            | A: assistant-owned stores per user with expiry and deletion. B: no persistence. C: store inside business modules |
| Evaluation criteria     | Privacy, isolation, cost                                                                                         |
| Selected decision       | None for mechanism; rules in `09` and `11` stand                                                                 |
| Consequences            | Needs PD-07 and a schema design phase                                                                            |
| Risks                   | Sensitive new data; isolation                                                                                    |
| Rejected alternatives   | C mixes memory with business records                                                                             |
| Validation requirements | Isolation, expiry and deletion tests as release gates                                                            |

## ADR-AR-10 Knowledge retrieval boundary; mechanism not decided

| Field                   | Content                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| Status                  | **UNRESOLVED mechanism**; boundary PROPOSED                                                                  |
| Context                 | Approval workflow exists, retrieval does not [V]                                                             |
| Requirements            | FR-BIZ-23, FR-MMD-04                                                                                         |
| Alternatives            | A: approved-sources only with filters at the data layer. B: unfiltered shared index. C: no knowledge answers |
| Evaluation criteria     | Safety of advice, isolation, effort                                                                          |
| Selected decision       | None for mechanism                                                                                           |
| Consequences            | Needs source inventory and owners (PRS PD-14)                                                                |
| Risks                   | Regulated advice; stale content                                                                              |
| Rejected alternatives   | B leaks; C unmet requirement                                                                                 |
| Validation requirements | Unapproved, expired and cross-tenant probes                                                                  |

## ADR-AR-11 Proactive intelligence reuses outbox, scheduler and notification records

| Field                   | Content                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED                                                                                                 |
| Context                 | Only an identity consumer exists in the worker; scheduled passes already do the work [V]                 |
| Requirements            | FR-PRO-*                                                                                                 |
| Alternatives            | A: reuse scheduler, engines and notifications. B: add a new event bus or consumer set. C: client polling |
| Evaluation criteria     | Minimal change, reliability, freshness                                                                   |
| Selected decision       | A, with a stated trigger for B (measured freshness need)                                                 |
| Consequences            | No new infrastructure                                                                                    |
| Risks                   | Freshness limited to pass interval                                                                       |
| Rejected alternatives   | B without proved need; C wastes load and ignores scope rules                                             |
| Validation requirements | Per-scenario tests of audience, dedupe, dismissal                                                        |

## ADR-AR-12 Voice and visuals as adapters; speech processing location undecided

| Field                   | Content                                                                            |
| ----------------------- | ---------------------------------------------------------------------------------- |
| Status                  | **UNRESOLVED location**; adapter boundary PROPOSED                                 |
| Context                 | Device speech and speech output today [V]; processing location has privacy impact  |
| Requirements            | FR-VOI-_, FR-VIS-_, SR-10                                                          |
| Alternatives            | A: adapters with device defaults. B: platform-hosted speech. C: voice out of scope |
| Evaluation criteria     | Privacy, quality, cost, device coverage                                            |
| Selected decision       | A (boundary)                                                                       |
| Consequences            | Core independent of visual and voice choices                                       |
| Risks                   | Device variance; disclosure                                                        |
| Rejected alternatives   | C unmet requirement                                                                |
| Validation requirements | Device matrix with measured latency; consent flow test                             |

## ADR-AR-13 Shared limits, caches and scheduling across instances

| Field                   | Content                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| Status                  | **UNRESOLVED**                                                                  |
| Context                 | Limiter and scheduler are per process; deployment topology unknown [U]          |
| Requirements            | FR-GOV-06, NF-04                                                                |
| Alternatives            | A: shared state for limits. B: single instance. C: per-instance limits accepted |
| Evaluation criteria     | Fairness, cost control, simplicity                                              |
| Selected decision       | None                                                                            |
| Consequences            | Topology decision first (PRS PD-13)                                             |
| Risks                   | Cost spikes or false limits                                                     |
| Rejected alternatives   | None yet                                                                        |
| Validation requirements | Multi-instance test once topology known                                         |

## ADR-AR-14 Every new assistant store and cache is tenant and user isolated with tests before release

| Field                   | Content                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| Status                  | PROPOSED                                                                                        |
| Context                 | RLS and isolation tests are the platform rule [V]                                               |
| Requirements            | SR-14, NF-10                                                                                    |
| Alternatives            | A: forced RLS pattern plus user filter plus isolation test. B: application-level filtering only |
| Evaluation criteria     | Defence in depth                                                                                |
| Selected decision       | A                                                                                               |
| Consequences            | Gate on every release touching new state                                                        |
| Risks                   | Per-user policy design needed                                                                   |
| Rejected alternatives   | B is a single point of failure                                                                  |
| Validation requirements | Isolation test per store; CI RLS check passes                                                   |

## ADR-AR-15 Scope is agro-retail only; platform administration is never assistant-reachable

| Field                   | Content                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| Status                  | DECIDED by owner (PD-02, 2026-11-18) for verticals; PROPOSED for platform administration |
| Context                 | No school, pharmacy or hotel modules exist [V ADR 0018]                                  |
| Requirements            | PE-10, FR-CTX-03                                                                         |
| Alternatives            | A: exclude. B: reserve interfaces for other verticals                                    |
| Evaluation criteria     | Avoid speculative design                                                                 |
| Selected decision       | A                                                                                        |
| Consequences            | No component, tool or data model references other verticals                              |
| Risks                   | Re-opening scope later                                                                   |
| Rejected alternatives   | B is speculative                                                                         |
| Validation requirements | Review of catalogue for platform-level tools                                             |
