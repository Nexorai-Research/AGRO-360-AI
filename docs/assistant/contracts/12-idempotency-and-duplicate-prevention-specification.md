# 12 Idempotency and Duplicate Prevention Specification

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing mechanism [V]

| Element             | Fact                                                                                                                                                                                                         | Evidence                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| Key                 | Header `Idempotency-Key`, 16 to 128 characters `[A-Za-z0-9._:-]`; missing or malformed is refused                                                                                                            | `apps/api/src/idempotency.ts`       |
| Request hash        | SHA-256 over method, path and canonical body                                                                                                                                                                 | `requestHash`                       |
| Storage             | `shared.idempotency_record` row (tenant, scope, key, request hash, status, response) inside the business transaction; a concurrent duplicate waits for the first                                             | `idempotent` in `platform-ports.ts` |
| Outcomes            | First run executes; replay returns the stored response with `Idempotent-Replay: true`; same key with another request gives `IDEMPOTENCY_KEY_REUSED` (422); in progress gives `IDEMPOTENCY_IN_PROGRESS` (409) | `STATUS` map, `idempotent`          |
| Approval single use | `ai.approval` primary key (tenant, nonce)                                                                                                                                                                    | `0055`                              |
| Event duplicates    | `shared.processed_event` (tenant, consumer, event id)                                                                                                                                                        | `0001`                              |

## 2. Coverage indicator by controller

Counts of state-changing route decorators and of calls to the shared write wrapper in the same file (indicative, not proof per route; KC-12).

| Controller  | State-changing routes | Wrapper calls |
| ----------- | --------------------- | ------------- |
| sales       | 45                    | 46            |
| procurement | 65                    | 68            |
| inventory   | 55                    | 56            |
| crm         | 40                    | 40            |
| crm-admin   | 31                    | 30            |
| collections | 28                    | 29            |
| finance     | 23                    | 23            |
| finance-ops | 38                    | 38            |
| catalogue   | 56                    | 48            |
| org         | 31                    | 32            |
| hr          | 40                    | 40            |
| compliance  | 13                    | 13            |
| ai-actions  | 13                    | 11            |
| ai          | 12                    | 7             |
| identity    | 11                    | 12            |
| platform    | 19                    | 2             |
| portal      | 4                     | 0             |
| sync        | 8                     | 3             |

Across 43 controller files: 779 state-changing routes. The business controllers extend a base class whose `write` method requires the key; controllers with a lower count (for example `platform`, `portal`, `sync`, `catalogue`) need a route-level check before assistant use (KC-12).

## 3. Assistant rules

1. **Key per confirmation.** The key for an execute call is derived from the proposal id (stable, unique, within 16 to 128 characters), so a double tap, a retry or a resumed session replays the first result.
2. **A changed payload is a new proposal** and gets a new key and a new approval; reusing a key with other content is refused by the platform.
3. **Replay reporting**: a response with `Idempotent-Replay: true` is reported to the person as the earlier result, not as a new action.
4. **Approvals are single use** and consumed at execution; a second use fails.
5. **Events**: assistant consumers record `processed_event` and re-read owner state; duplicates and out-of-order events are harmless.
6. **Reads need no key.** Drafts (Class B) use keys because they create records.
7. **No automatic retry of writes**, including after a timeout; the outcome is read back first.

## 4. Duplicate prevention matrix

| Duplicate source                     | Prevention                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Double tap on Confirm                | Same proposal id gives the same key; first result returned                                                                                           |
| Client retry after network loss      | Same key; replay                                                                                                                                     |
| Resumed session                      | Pending proposal expired with the session; new proposal, new key                                                                                     |
| Model proposes the same action twice | Second proposal is a separate request needing its own approval; the owner module's natural dedupe (for example `DUPLICATE_MOBILE` [V]) still applies |
| Event redelivery                     | `processed_event`                                                                                                                                    |
| Approval reuse                       | Single use nonce                                                                                                                                     |
