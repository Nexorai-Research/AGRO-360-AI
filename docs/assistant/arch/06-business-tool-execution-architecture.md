# 06 Business Tool Execution Architecture

> Terminology note (validation finding VF-16, applied 2026-11-18 under change record ACR-002): Read = Category A = Class A; Prepare = Category B = Class B; Execute = Category C = Class C; Restricted or prohibited = Category D = Class D. The meanings are identical in `arch/06`, `prs/08` and `security/06`.

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. Tool contract (every tool)

| Field                  | Meaning                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------- |
| Identifier and version | Unique, versioned; version recorded in audit                                        |
| Business purpose       | One sentence                                                                        |
| Input contract         | Typed fields with limits; unknown fields rejected                                   |
| Output contract        | Typed result, size-bounded, classification of the data returned                     |
| Permission contract    | Permission codes required; scope rules (branch, territory)                          |
| Tenant scope           | Always the session's tenant; no tenant argument exists                              |
| Validation rules       | Format and business rules, owned by the owning module where they exist              |
| Risk classification    | Category A to D and tier T0 to T3 or PROHIBITED                                     |
| Approval policy        | None, confirmation, approval token, second approver, qualified approver             |
| Idempotency policy     | Key per confirmation; repeat returns first result                                   |
| Execution timeout      | Per tool                                                                            |
| Audit requirements     | Outcome, tool version, hashes, correlation id; no content unless history is enabled |
| Failure contract       | Stable error codes and a statement of what changed                                  |

## 2. Categories

| Category                  | Meaning                                                       | Examples (exist [V] or proposed [P])                                                                                                                                                                         | Controls                                                                                                                         |
| ------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| A READ                    | No change to business records, includes UI-only tools         | Governed reads, stock and customer reads, forecasts; navigate, find screen, see screen, fill field without submitting, highlight, theme and language                                                         | Person's own permissions and scope; row cap; results untrusted                                                                   |
| B PREPARE / DRAFT         | Creates a draft or document in the owning module; never posts | Requisition draft, purchase-return draft, message draft, journal-voucher draft, report draft, statement                                                                                                      | Review before save; DRAFT status; owning-module rules                                                                            |
| C APPROVED EXECUTION      | Changes a business record                                     | `add_customer`, `record_payment` [V in chat]; submit a prepared draft; decide a recommendation [P]                                                                                                           | Server-side approval bound to the exact payload; tap confirmation; permission re-check at execution; idempotent; outcome re-read |
| D RESTRICTED / PROHIBITED | Never executed by the assistant                               | Posting journals, supplier payments, payroll, tax filing, direct stock-ledger mutation, credit limit changes, price changes taking effect, deletions, platform administration, anything touching credentials | Refused at policy layer; evaluated in safety cases                                                                               |

Existing chat tools classified: `get`, `find_screen`, `see_screen`, `navigate`, `open_customer`, `fill_field`, `search_page`, `highlight`, `set_theme`, `set_language`, `toggle_header` = A; `sign_out` = A with confirmation (session change); `add_customer`, `record_payment` = C. The seven registry actions (reorder, price revision, discount, transfer, purchase return, voucher, message) = B until their execution semantics are verified [U]; any step beyond a draft is C and needs the owner's decision.

## 3. Execution rules

1. Execution only through owning-module endpoints or public ports; **no direct SQL or table writes from assistant code** (to be enforced by a fitness test).
2. Business invariants are the module's, never relaxed: stock and money ledgers are append-only, journals balance at commit, posting into a locked period fails, document numbering is gapless, commands are idempotent, RLS is forced [V README rules 1 to 3].
3. The assistant calls with the person's authority; there is no service identity that can do more.
4. Approvals bind tenant, actor, action, target, payload hash, tool version, policy version and expiry, and are single use [V `modules/ai/src/domain/approval.ts`].
5. After execution the affected record is re-read and the result stated; a failure states what changed.
6. A prepared draft is completed by the person in the owning screen or flow unless the owner approves assistant submission for that tool.
7. Tools added later need a catalogue entry, contract, tests and evaluation cases before release.

## 4. Single catalogue (ADR-AR-05)

Today two lists exist [V]: chat `TOOLS` (`assistant-core.ts`, executed by the browser) and `ToolRegistry`/`ACTIONS` (`modules/ai`). The catalogue unifies the metadata; the executor (browser for A, supervised server path for B and C) is an attribute of the tool, not a second registry.
