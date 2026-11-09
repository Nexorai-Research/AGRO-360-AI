# D3305 — Agent Tool / MCP Security & Workflow

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored security and workflow design. Not approved. |
| Owner / reviewers | AI lead + Security owner (owners); Architect, QA lead |
| Sources | D3301, D3302, D2709; Blueprint V1.0 §11; UC-249, 269–270, 383–384, 390 |
| Depends on | Phase 2.6 authz; D3301; domain APIs |
| Required before | Agent release (R7) |

## 1. Rules (non-negotiable)
Agents never receive database access, raw SQL, shell, arbitrary URL fetch or unrestricted file access. They act only through a **registry of typed tools**, each a thin wrapper over an existing domain command/query, executed with the *end user's* scoped identity and permissions. Tools are idempotent, audited, tenant-scoped, rate-limited and approval-gated according to risk.

## 2. Tool definition
| Field | Content |
|---|---|
| name, version | `inventory.get_availability@1` |
| description (for the model) | Plain language, no hidden instructions |
| input/output schema | JSON Schema; strict validation; unknown fields rejected |
| kind | READ, DRAFT (creates a draft), COMMAND (state change) |
| risk tier | T0–T3 (D3301) |
| required permission | Domain permission code |
| approval | none / user confirmation / designated approver |
| idempotency | key derived from approval token + payload |
| limits | rate, row limits, cost/time budget |
| side effects | documented; dry-run supported for COMMAND tools |
| data returned | field allow-list; sensitive fields masked |

## 3. Initial tool catalogue (illustrative)
READ: product search, availability, sales summary (metric registry), customer ledger summary (permission-gated), invoice lookup. DRAFT: create PO draft, create requisition, create message draft, create stock-count task. COMMAND (T2/T3, approval required, later): submit PO for approval, send approved message. **Not provided:** post journal, adjust stock, change price, change credit limit, process payment, user/role changes.

## 4. Execution workflow
```
User request -> Gateway: authn/tenant/permission -> risk classification
-> plan (bounded steps, max tool calls) -> validate each tool call against schema and permission
-> READ tools run; DRAFT tools produce drafts -> simulation/dry-run for COMMAND
-> approval request shown (inputs, evidence, impact; payload hash) -> approver decision (user, expiry)
-> re-validate current state and policy -> execute typed command with idempotency key
-> audit (who asked, who approved, model/prompt/tool versions, inputs/outputs hash) -> result to user
```
Approval tokens are single-use, bound to payload hash, actor, tenant, tool version and expiry; any change voids them. Self-approval rules of the target command still apply (the AI cannot approve on behalf of the same user in violation of maker-checker).

## 5. Sandbox and isolation
Tool execution services run with narrow service credentials; no network egress except to internal APIs; resource and time limits; outputs size-capped; untrusted content (documents, web, retrieved text, tool output) is never treated as instructions; secrets never in prompts or tool results.

## 6. Prompt-injection and abuse defences
Instruction hierarchy (system > developer > user > data); content delimiting; tool allow-list per session role; confirmation of high-impact actions outside of model text; anomaly detection on tool-call patterns; rate limits; red-team corpus run in CI (D3702).

## 7. Observability and audit
Every tool call logged (tool, version, caller, tenant, latency, result code, approval id); tool-call traces linked to the user-facing request; dashboards for failures, denials and approval rates; immutable decision log (UC-390).

## 8. Evaluation
Per tool: schema fuzzing, permission matrix, cross-tenant tests, idempotent replay; per agent task: success rate on scenario suites, harmful-action attempts blocked, approval binding tests, regression on model/prompt change; human review of sampled transcripts.

## 9. Governance
New tool or tool version requires design review, security sign-off and tier assignment; tools can be disabled instantly (feature flag/kill switch); quota policy per tenant/plan (UC-270).

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3305-OD-01 | First tool set and which COMMAND tools (if any) at launch | Product + AI lead |
| D3305-OD-02 | MCP server hosting model | Architect |
| D3305-OD-03 | Approval UX and channel (in-app only vs WhatsApp) | Product + Security |
| D3305-OD-04 | Quotas per plan | Commercial |

## 11. Acceptance criteria
- AC-D3305-01: No agent path reaches data or commands outside registered tools (verified by network/DB role tests).
- AC-D3305-02: Approval binding, replay and cross-tenant tests pass.
- AC-D3305-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
