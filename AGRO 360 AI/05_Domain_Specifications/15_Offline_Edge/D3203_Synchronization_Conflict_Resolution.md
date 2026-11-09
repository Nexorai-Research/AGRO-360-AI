# D3203 — Synchronization & Conflict Resolution

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored protocol design. Not approved; unproven until built and tested. |
| Owner / reviewers | Architect (owner); Finance owner, Inventory lead, Security owner, QA lead |
| Sources | D3201, D3202, D2705, D2706; Blueprint V1.0 §9.5; UC-391–396 |
| Depends on | D3201–D3202; domain invariants |
| Required before | Sync implementation (R8) |

## 1. Goals
Move offline commands to the server exactly once, in a consistent order per device, keep reference data fresh on devices, and turn every conflict into an explicit, human-resolvable item — never a silent overwrite.

## 2. Push (device → server)
Command envelope: command_id, tenant_id, device_id, actor_id, sequence (monotonic per device), schema_version, aggregate_id, occurred_at, recorded_at, idempotency_key, policy_version, payload. Server pipeline: authenticate device → check device status → dedupe on (tenant, device, idempotency_key) → verify sequence continuity (gap ⇒ hold subsequent, request resend) → validate against **current** server state and policy → execute domain command in its normal transaction → return result. Response per command: ACCEPTED (with server ids), ACCEPTED_ADJUSTED (difference noted), REJECTED(code), CONFLICT(id), DUPLICATE(original result).
Per-device ordering is preserved; commands from different devices may interleave; dependent commands (return referencing an offline invoice) carry causal references and are held until their dependency is accepted.

## 3. Pull (server → device)
Cursor-based change feed per scope (branch/warehouse): reference data (products, prices, customers subset, rules, licences), stock snapshots, config, revocations. Tombstones for deletions; entity version numbers; full resync when cursor too old or schema incompatible. Idempotent apply on device.

## 4. Conflict taxonomy and resolution
| Conflict | Example | Resolution |
|---|---|---|
| Master data edit (non-commutative field) | Product price changed on server while device edited | Optimistic concurrency (`expected_version`); loser becomes CONFLICT with both versions; edits to master data offline are not allowed by default |
| Insufficient stock on replay | Two devices sold last unit | Both sales stay valid documents; server posts what it can; shortfall becomes NEGATIVE_STOCK exception (D2705) for review |
| Price/tax mismatch | Price changed after caching | Accept if within tolerance; else ACCEPTED_ADJUSTED or review item; invoice not rewritten |
| Credit limit exceeded | Credit sales from two devices | Held for approval; customer exposure updated; hold applied |
| Licence/regulatory fail | Licence expired meanwhile | Review item; sale flagged for compliance owner |
| Duplicate customer | Quick-add on two devices | Merge suggestion queue |
| Period locked | Sale dated in closed period | Posted in next open period with flag per policy, or review item |
| Revoked device | Commands from revoked device | REJECTED; quarantined for admin review |
Rules: money and stock are **never** resolved by last-write-wins. Operator resolution UI shows the commands, the server state, and offers allowed actions (accept, adjust, compensate, reject-with-credit-note); all resolutions are audited and idempotent.

## 5. Delivery guarantees and retries
At-least-once from device with idempotency; exponential backoff with jitter; poison command handling (stop that device's queue after N failures and alert, rather than skip); resend requests on sequence gaps; server stores a per-device checkpoint (last accepted sequence).

## 6. Observability
Sync health dashboard (UC-396): last sync, unsynced count/value, conflicts open by type, age, rejected counts, per-device status; alerts when unsynced exceed limits; metrics for latency and throughput.

## 7. Data integrity checks
Hash chain of the device journal verified by server; reconciliation after sync: server vs device document counts and totals per day; mismatch raises an exception (D2713).

## 8. Security
Mutual device authentication; replay protection by idempotency + sequence; payload size limits; rate limits per device; commands validated as if from an untrusted client.

## 9. Tests
Duplicate and reordered pushes; gap handling; dependent commands; each conflict type with expected outcome; poison command; revoked device; partial network failure mid-batch; large backlog replay; clock skew; concurrent devices selling last unit (no oversell of server balance beyond recorded exceptions); idempotent operator resolutions.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3203-OD-01 | Tolerances for price/tax mismatch acceptance | Finance |
| D3203-OD-02 | Period-locked dated sales handling | Finance |
| D3203-OD-03 | Who resolves which conflict types (roles/SLA) | Operations |
| D3203-OD-04 | Whether offline master-data edits are allowed at all | Product |

## 11. Acceptance criteria
- AC-D3203-01: Exactly-once effects proven under duplicate, reordered and interrupted pushes.
- AC-D3203-02: No unresolved silent overwrite path exists for money or stock.
- AC-D3203-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
