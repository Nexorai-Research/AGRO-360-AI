# Intelligent Assistant - Engineering Baseline

> **SUPERSEDED in part by [`baseline/README.md`](baseline/README.md) (Prompt 00).** This earlier set proposes specific technologies (model-provider abstraction, vector store, shared-state limiter, server speech services). Prompt 00 forbids choosing technology in this phase, so those proposals are withdrawn and live only as open questions in `baseline/06-plan-budget-acceptance.md` s4. Factual discovery content here remains valid.

Status: **PROPOSED baseline, discovery only. Nothing here is approved. No application code, schema, workflow or dependency was changed to produce it.**
Baseline commit: `2343b9b` (branch `fix-avatar-import-meta`, 2026-11-18). All "verified" statements come from reading the files named next to them; nothing was run.

## Legend

Every statement in these documents carries one of three marks:

- **[V]** Verified in this repository, with the path.
- **[P]** Proposed future capability. Does not exist.
- **[U]** Unknown or unverified. Needs an owner answer or a check before it is relied on.

## Three findings that change the brief

1. **The stack in the brief is not the stack of this repository [V].** There is no Bun, no Turborepo, no Vite and no React. It is one npm package (Node >= 24, TypeScript run by type stripping), a NestJS API, a framework-free browser app in plain JS, PostgreSQL with forced RLS, and `node:test`. Registered deviations CR-013 (single package, no Bun/Turborepo), CR-014 (`pg` + SQL, no Drizzle) and CR-015 (`node:test`, no Vitest) in `docs/architecture/conformance-register.md` already record this. The baseline therefore follows the real conventions (see `01`).
2. **An assistant already exists [V].** `POST /assistant/chat` and `/assistant/chat/stream` (`apps/api/src/assistant.controller.ts`), a 14-tool set (`apps/api/src/assistant-core.ts`), a browser panel with voice, screen control and a farmer avatar (`apps/web/src/assistant*.js`), an M15 governance layer (kill switch, quota, decision log) and an eval harness (`evals/assistant`, 67 cases). This is not a greenfield build. The phases below extend and harden it; they do not replace it, and a second parallel assistant path is explicitly forbidden (ADR-AS-001).
3. **The "approved 12-phase roadmap" is not in the repository [U].** A search for it found nothing. The 12 phases in `12-phase-dependency-graph.md` are therefore **proposed by this baseline** and must be reconciled with the approved roadmap before use.

## Deliverables

| #   | File                                                                      | Covers                                                                         |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 01  | [repository-discovery-report.md](01-repository-discovery-report.md)       | What the repository is, conventions, what was and was not found                |
| 02  | [existing-architecture-map.md](02-existing-architecture-map.md)           | Verified map of frontend, API, modules, DB, auth, AI, the current assistant    |
| 03  | [product-requirements.md](03-product-requirements.md)                     | Requirements, non-goals, gap against today                                     |
| 04  | [target-architecture.md](04-target-architecture.md)                       | Target system and component decomposition                                      |
| 05  | [module-integration-matrix.md](05-module-integration-matrix.md)           | Reusable modules/APIs, boundaries, what is missing                             |
| 06  | [api-and-data-contracts.md](06-api-and-data-contracts.md)                 | Text, voice, context, memory, tool, RAG, multimodal contracts; proposed tables |
| 07  | [ai-provider-architecture.md](07-ai-provider-architecture.md)             | Provider abstraction                                                           |
| 08  | [voice-architecture.md](08-voice-architecture.md)                         | Voice pipeline, barge-in, fallbacks                                            |
| 09  | [business-tool-execution.md](09-business-tool-execution.md)               | Tool registry, risk tiers, approval, execution                                 |
| 10  | [security-and-governance.md](10-security-and-governance.md)               | Tenant isolation, authorization, privacy, injection defence                    |
| 11  | [testing-strategy.md](11-testing-strategy.md)                             | Test layers, evals, gates                                                      |
| 12  | [phase-dependency-graph.md](12-phase-dependency-graph.md)                 | Proposed 12 phases and their dependencies                                      |
| 13  | [change-budget-and-safety-gates.md](13-change-budget-and-safety-gates.md) | Change classes, boundaries, gates G0-G8                                        |
| 14  | [risk-register.md](14-risk-register.md)                                   | Architectural risks and unresolved decisions                                   |
| 15  | [architecture-decision-records.md](15-architecture-decision-records.md)   | ADR-AS-001..008 (proposed)                                                     |
| 16  | [phase-acceptance-criteria.md](16-phase-acceptance-criteria.md)           | Acceptance criteria per phase                                                  |

## Recommended next step

Approve or amend `14-risk-register.md` section "Decisions needed" (12 questions), supply the real 12-phase roadmap, then authorise Phase 1 only. Phase 1 is contracts and a read-only refactor plan; it needs no schema change.
