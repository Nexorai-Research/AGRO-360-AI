# Intelligent Assistant - Master Discovery and Engineering Baseline (Prompt 00)

Status: **APPROVED by the owner 2026-11-18 (see `../decisions/README.md`); read-only discovery.** Commit inspected: `2343b9b` (branch `fix-avatar-import-meta`). Nothing was executed, installed, migrated or changed in the application.

**This set supersedes the earlier set in `docs/assistant/01..16` where they differ.** The earlier set recommended technologies (a model-provider abstraction with named vendors, a vector store, Redis limiter, server speech vendors). Prompt 00 forbids choosing technology in this phase, so those recommendations are withdrawn here and moved to the Unresolved Decisions Register as open questions. The earlier files are left in place (not deleted) and carry a notice.

Legend: **[V]** verified in the repository with a path; **[A]** assumption; **[U]** unknown, needs investigation or an owner answer. Capability names below are logical boundaries, not permission to build parallel implementations.

## Deliverable index (Prompt 00 section 8)

| #   | Deliverable                                 | File                                                                                |
| --- | ------------------------------------------- | ----------------------------------------------------------------------------------- |
| 01  | Repository Discovery Report                 | [01-discovery-and-architecture.md](01-discovery-and-architecture.md) s1             |
| 02  | Existing System Architecture Assessment     | same file, s2                                                                       |
| 03  | Existing Business Module Inventory          | [02-module-inventory-and-integration.md](02-module-inventory-and-integration.md) s1 |
| 04  | Assistant Product Requirements              | [03-requirements-and-capabilities.md](03-requirements-and-capabilities.md) s1       |
| 05  | Assistant Capability Decomposition          | same file, s2                                                                       |
| 06  | Module Integration Matrix                   | [02-module-inventory-and-integration.md](02-module-inventory-and-integration.md) s2 |
| 07  | Existing API and Service Inventory          | same file, s3                                                                       |
| 08  | Security and Governance Assessment          | [04-security-and-data-access.md](04-security-and-data-access.md) s1                 |
| 09  | Data Access and Tenant Isolation Assessment | same file, s2                                                                       |
| 10  | Engineering Gap Analysis                    | [05-gap-dependency-risk.md](05-gap-dependency-risk.md) s1                           |
| 11  | Dependency Map                              | same file, s2                                                                       |
| 12  | Architecture Risk Register                  | same file, s3                                                                       |
| 13  | Implementation Dependency Graph             | [06-plan-budget-acceptance.md](06-plan-budget-acceptance.md) s1                     |
| 14  | Proposed Change Budget                      | same file, s2                                                                       |
| 15  | Phase-wise Acceptance Criteria              | same file, s3                                                                       |
| 16  | Unresolved Decisions Register               | same file, s4                                                                       |

## Final review (Prompt 00 section 9)

**Facts versus assumptions.** Facts carry [V] and a path. Everything about future behaviour is [A] or a proposal. Counts of routes come from counting decorators in controller source, not from a running server.

**Undocumented dependencies found.**

1. The chat route depends on the M15 governance helpers (`assertAiAllowed`, `logInvocation`) and on the plan entitlement key `limit.ai_quota_units` from M01 (`docs/modules/M15-status.md` UC-270).
2. The assistant's browser tools depend on the shell's route list and permission list (`ctx.routes`, `ctx.perms` in `apps/web/src/assistant-tools.js`), which are built in `shell.js`.
3. The tool list in `apps/api/src/assistant-core.ts` must match `apps/web/src/assistant-tools.js` by name; this is a comment-level contract, not an enforced one [V comment, enforcement U].
4. The context engine depends on the outbox event stream and the scheduler for projection refresh (`PROMPT_12` report s7).
5. Evals depend on the same prompt, tool list and CLI code as the server (`assistant-cli.ts`, `assistant-paths.js` extracted for this reason).
6. `docs/engineering/web-ar-assistant.md` mentions "existing optional voice service routes"; no such route exists in `apps/api/src` [V absence].

**Potential architectural conflicts.** (a) Two tool/approval mechanisms (chat tools versus the M15 action registry). (b) M15 `allowedImports` is empty, so assistant orchestration that needs several modules must live in the API layer, as the context engine does. (c) The module DAG says core never calls M13/M15/M16, so any assistant-to-business write must go through the API layer's use of public ports. (d) The brief's named stack differs from the repository (CR-013..015).

**Functionality that must be preserved.** The existing `/assistant/chat` and `/assistant/chat/stream` contracts; the 14 browser tools and their confirm cards; the read allow-list; the rule-based offline mode; the AI kill switch, per-tool switch and plan quota; the decision log (`ai.tool_invocation`); the approval token and action registry; the eval harness and its baseline; the avatar, voice capture and barge-in behaviour; all RLS and DAG tests.

**Open questions.** See the Unresolved Decisions Register (`06` s4).

**No source modified.** At the start `git status` was clean. After this work `git status --short` lists only untracked `docs/assistant/` (new files). No tracked file was edited, nothing installed or run beyond read-only listing and search commands, and the one formatter run touched only the new files under `docs/assistant/`.

## Execution boundary

Discovery and baseline only. No technology, model or provider selected. Waiting for explicit approval before anything further.
