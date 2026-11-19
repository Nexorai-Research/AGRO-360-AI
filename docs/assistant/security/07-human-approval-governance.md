# 07 Human Approval Governance

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Verified basis [V `modules/ai/src/domain/approval.ts`, `risk.ts`, `actions.ts`]

Approval token bound to tenant, actor, action, target, canonical payload hash, tool version, policy version and expiry; single use; maximum lifetime constant exists; tiers T0 to T3 and PROHIBITED; T3 needs a qualified approver; `needsSecondApprover` and `mayApprove` rules for the registered actions; approval and decision rows are append-only.

## 2. Approval requirements

| Requirement                              | Specification                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Explicit                                 | A tap on the confirmation card; spoken or typed agreement is never approval (SEC-APR-06)                 |
| Context-specific                         | Shown with the real target name and values read from the system                                          |
| Bound to action and validated parameters | Payload hash over the validated, canonical parameters                                                    |
| Bound to user and tenant                 | Actor and tenant in the token claims; other actor or tenant invalid                                      |
| Time-limited                             | Short expiry (value is decision MD-03; shortest for Class C); ends with the session                      |
| Material change invalidates              | Any change to amount, target, mode, account, quantity or any hashed field creates a new proposal         |
| Repeated approval prevention             | Single use; consumption recorded at execution; repeat fails                                              |
| Cancellation                             | By the person before execution; no side effect                                                           |
| Revocation                               | By the approver before execution; also automatic on permission loss                                      |
| Execution authorization                  | MOD-009 verifies approval (INT-21) immediately before the owner call                                     |
| Result verification                      | Re-read of the record; outcome recorded (MOD-015)                                                        |
| Audit                                    | Request, presentation, decision, execution and result each recorded with approval reference (SEC-APR-07) |

## 3. Approval authority

| Tier       | Who approves                                                                                                 | Source                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| T0, T1     | No approval                                                                                                  | `TIERS` [V]                                                       |
| T2         | The person who requested, by confirmation, if they hold the permission                                       | `TIERS`, tool permissions                                         |
| T3         | Qualified approver; second approver where the action's rule says so; requester cannot be the second approver | `needsQualifiedApprover`, `needsSecondApprover`, `mayApprove` [V] |
| PROHIBITED | Nobody; refused                                                                                              | `TIERS` [V]                                                       |

Approver permissions known [V]: `ai.recommendation.decide` (Franchise Admin, Branch Manager), `inventory.adjust.approve`, `purchase.order.approve`, `purchase.grn.approve_exception` (Branch Manager). Approval of tools beyond the registered actions follows the owning module's authority and is a catalogue decision per tool.

## 4. Lifecycle

| State             | Meaning                                                                                          | Next                                     |
| ----------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| REQUESTED         | Proposal created by the server from a validated tool request                                     | Presented, Expired, Cancelled            |
| PRESENTED         | Card shown with values read from the system                                                      | Approved, Rejected, Expired, Cancelled   |
| APPROVED          | Person confirmed (tap); approval issued bound to payload; second approver pending where required | Executing, Expired, Revoked, Invalidated |
| EXECUTING         | Owner module call in progress, idempotency key used                                              | Executed, Failed                         |
| EXECUTED_VERIFIED | Record re-read and result reported; approval consumed                                            | terminal                                 |
| FAILED            | Module rejected or timed out; state stated (no change, partial or unknown)                       | terminal                                 |
| EXPIRED           | Time limit passed or session ended                                                               | terminal                                 |
| CANCELLED         | Person cancelled before execution                                                                | terminal                                 |
| REVOKED           | Approver or person withdrew, or permission lost                                                  | terminal                                 |
| INVALIDATED       | Material parameter change after approval                                                         | terminal; new REQUESTED needed           |

## 5. Tests

ST-15 (bypass, tamper, wrong actor or tenant, expired, revoked, second approver), ST-16 (replay), ST-24 (voice), ST-09 (stale authorization).
