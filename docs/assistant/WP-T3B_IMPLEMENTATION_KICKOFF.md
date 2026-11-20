# WP-T3b: Implementation Kickoff Readiness

Date of inspection: 2026-11-19. Scope: AGRO 360 AI. Mode: read-only. This document is the only file created by this work; no source, migration, dependency, configuration or baseline file was changed, and no approval has been given or implied on behalf of any role.

Tags: **VERIFIED** (checked against the repository in this inspection), **RECORDED** (stated in a repository document but not independently re-checked), **UNKNOWN**, **RECOMMENDATION** (my proposal, not a decision).

## 1. Final verdict

**BLOCKED — OWNER DECISIONS PENDING.**

The baseline is verified (section 2). Implementation cannot start because: none of D-T3b-01 to D-T3b-11 has an explicit owner decision; the migration has no separate approval; unknowns U1 to U4 are unresolved; and the design document contains three statements that are now stale and a migration number that is already taken (section 4). Nothing else blocks.

## 2. Baseline status (Step 1)

| #   | Check                                    | Result                                                                                                                                                                                                                                                                                                                                                 | Status                                                                                                      |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| B1  | Current branch                           | `107-wp-t3b-implementation-kickoff-readiness`, tracks `origin/107-...`; HEAD is `4252b5b` (merge of #106)                                                                                                                                                                                                                                              | VERIFIED                                                                                                    |
| B2  | Working tree at start                    | Modified: `docs/assistant/interaction/17-wp-i17-milestone-execution-checklist.md` (7 lines, the G22 row: post-merge evidence added). Untracked: `docs/assistant/WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md`. Both pre-existed this work; neither is committed                                                                                                  | VERIFIED                                                                                                    |
| B3  | PR #104 merged into main                 | Yes. Merge commit `f84f3e037d4a67d352ea209605d369e4c3cd60cb` ("Merge pull request #104 from Nexorai-Research/feat/assistant-chat-writes-guard", 2026-11-19 20:55 +0530) is an ancestor of local `main`, of `HEAD` and of `origin/main` (now `94a0617`, after #108 and #109). Migrations on `origin/main` still end at 0087, so #104 added none                  | VERIFIED (git ancestry)                                                                                     |
| B4  | Post-merge CI result | Re-read with `gh` on 2026-11-20: run 44554624099 (head `f84f3e0`) all 8 jobs success; later main runs #106 (44569740612), #108 (44579116531), #109 (44582835683) success. Pass counts were not re-read | **VERIFIED 2026-11-20** |
| B5  | `ASSISTANT_ALLOW_CHAT_WRITES` stays OFF  | `config.ts:52` on `main`: `allowWrites = env.ASSISTANT_ALLOW_CHAT_WRITES === 'true'` (default false; `1` stays false). `.env.example:38` has it only as a comment. No hit in `.github/` workflows or deploy files. Whether a deployed environment sets it is not visible from the repository                                                              | VERIFIED in code; deployed value UNKNOWN                                                                    |
| B6  | Guard code on main                       | `GET /assistant/capabilities` (`assistant.controller.ts:31`, permission `identity.session.view`) returns `{ chatWrites }`; the orchestrator removes class C tools when writes are off                                                                                                                                                                  | VERIFIED                                                                                                    |
| B7  | G22 status                               | Checklist records "MET on the gate's blocking limb" (blocking by default, verified after merge). It is explicitly not approval of writes and not final acceptance. G19 NOT PASSED, G21 OPEN, final acceptance NOT ACCEPTED                                                                                                                              | RECORDED (code facts B3, B5, B6 support the blocking limb; "met" itself is a checklist statement)           |
| B8  | Deployment of the guard | `deploy` run 44583536707 on `94a0617` (contains `f84f3e0`) succeeded 2026-11-19 18:02 UTC on the EC2 test server; an earlier deploy (44579898657) failed at caddy reload and rolled back. `infra/aws/compose.yml` does not pass `ASSISTANT_ALLOW_CHAT_WRITES`, so the default (off) applies. The live server was not inspected | **VERIFIED (workflow and config); live server not inspected** |

Conclusion: baseline verified. CI and deployment were re-read with `gh` on 2026-11-20 (B4, B8); only the live server state remains uninspected.

## 3. What the approved design contains (Step 2)

All 17 sections read in full (418 lines).

- **VF-01** (owner approved the recommended option on 2026-11-19, `decisions/README.md`): an API-layer execute step is the single enforcement point (design section 4). Order of checks: capability, identity, state, hash binding, authorization now, step-up, idempotency, then write, read-back verification, state change and audit in one transaction. Owner endpoints `POST /customers` and `POST /receipts` are not changed; the browser's assistant path moves to `POST /assistant/proposals/:id/execute`. Still open per the register: "detailed design and ST-15, ST-16 tests".
- **VF-02**: the approval record is decided after VF-01; the data design and the migration need separate approval (section 14). Open per the register.
- **Related approved items** (`decisions/README.md`): VF-04 (`add_customer` stays Class C with server approval), VF-10 (grant `ai.assistant.use` by default, then require it; seed change not implemented), VF-06 (new code only with a status mapping).
- **Endpoints proposed**: `POST /assistant/proposals`, `GET /assistant/proposals/:id`, `POST .../approve`, `POST .../execute`, `POST .../cancel`; `capabilities` gains `approvalRequired`.
- **State machine**: PENDING, APPROVED, EXECUTED, FAILED, REJECTED, SUPERSEDED, EXPIRED; one open proposal per person enforced by a partial unique index; row lock gives at-most-once.
- **Gates** W1 to W8; **negative cases** 12.2 (15 groups); **work packages** T3b-1 to T3b-8.
- **Stated limit**: the server cannot prove a human gesture. Benefit is binding, single use, revalidation, audit, tiers and optional step-up.

## 4. Corrections the design needs before implementation (found in this inspection)

| #   | Finding                                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                      | Effect                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| C1  | **Migration number 0078 is taken.** `0078_m14_communications.sql` and `0079_m09_promise_installments.sql` exist; migrations run to `0087_m03_warehouse_kinds_more.sql`. The next free number is **0088** today, to be re-checked on the day, because other branches add migrations                                                                          | `database/migrations/` listing; `origin/main` tree                                                            | Design sections 1, 8, 14 and 17 must say "next free number", not 0078                         |
| C2  | Design line 7 says the capability endpoint and the switch are "not on main". They are on `main` since `f84f3e0`                                                                                                                                                                                                                                              | B3, B6                                                                                                        | The prerequisite in section 17 ("capability endpoint merged") is now met                      |
| C3  | Design cites "merge commit `6a37b1c`" as the evidence base; `main` has moved                                                                                                                                                                                                                                                                                 | git log                                                                                                       | Line references need a re-check against the current tree before use                           |
| C4  | `AI_WRITES_DISABLED` and `AI_PROPOSAL_EXPIRED` do not exist in `apps/api/src/http.ts`; `AI_APPROVAL_INVALID` (409, `http.ts:411`) and `INVALID_TRANSITION` (409, `http.ts:153`) do. The design's cited line for `AI_APPROVAL_INVALID` (`:409`) has moved to `:411`                                                                                              | `Grep` on `http.ts`                                                                                           | Two new codes need status mappings (D-T3b-11); line references drift                          |
| C5  | The design file itself is untracked, and the checklist change is uncommitted                                                                                                                                                                                                                                                                                 | B2                                                                                                            | Both must be committed (on the user's instruction) before they count as the approved baseline |

Spot-checked and confirmed: `MAX_TTL_MS = 15 * 60_000` (`modules/ai/src/domain/approval.ts:38`); `requireFreshAuth` returns without checking when `authTime` is undefined (`http.ts:525-528`); `ai.assistant.use` and `ai.recommendation.decide` appear in `modules/identity/src/domain/identity.ts` (franchise_admin, branch_manager hold both; `cashier` is at line 373 and holds `receipt.create` and `customer.create` but not `ai.assistant.use`, as the design states; `inventory_keeper`, `purchase_officer` and `accountant` hold `ai.assistant.use`). Other line references in the design were not re-verified one by one.

## 5. Owner decision register (Step 3)

**No decision below is approved.** "Owner approval status" is `PENDING` for all eleven. Recommendations are mine and exist only to make the owner's choice easier; a recommendation is not an approval. The related approval of VF-01, VF-04 and VF-10 (2026-11-19) covers the direction, not these questions.

### D-T3b-01 Permission that authorises proposing and approving a chat write

- **Decision**: which permission(s) a person needs: (a) the tool's own permission plus `ai.assistant.use`, or (b) `ai.recommendation.decide` as in frozen API-D3.
- **Evidence**: `assistant-catalogue.ts:36-37` (`customer.create`, `receipt.create`); `identity.ts` role seeds (above); API-D3 in `contracts/05`.
- **Recommendation**: (a). It keeps cashiers and accountants able to do in chat what they already do on the screens; (b) would limit chat writes to two roles and a franchise administrator approving a cashier's receipt is not the intended flow.
- **Trade-offs**: (a) deviates from API-D3 (needs a contract change request) and needs the VF-10 seed grant of `ai.assistant.use` to `cashier`, `field_officer`, `hr_manager`. (b) needs no contract change but makes the feature unusable for the people who record payments.
- **Security**: (a) widens who can create proposals; mitigated because the tool permission, branch scope and tenant are revalidated at approve and execute. (b) is narrower.
- **Affects**: `identity.ts` seed (VF-10), `contracts/05` API-D3, the new assistant endpoints.
- **Migration/contract change**: contract change (ACR) for (a); the seed change may need a migration or seed update (UNKNOWN which; to be checked).
- **Status**: PENDING.

### D-T3b-02 Table design and token vs database state

- **Decision**: option A (new tables in `ai`), B (make `ai.approval.recommendation_id` nullable), or C (add chat kinds to `ai.recommendation`); and whether the signed token is used at all.
- **Evidence**: `0055_m15_ai_foundation.sql:51-65, 90` (insert-only approval table, NOT NULL foreign key); `0056`, `0060` (kind CHECK replaced twice); `approval.ts:7-76`.
- **Recommendation**: option A with database state only (row lock is the single-use mechanism). The token adds a stateless check but no server guarantee.
- **Trade-offs**: A needs a migration and creates a second approval store. B alters an approved immutable table. C mixes lifecycles and needs the CHECK changed a third time.
- **Security**: A leaves existing immutability guarantees untouched; B weakens the foreign key guarantee.
- **Affects**: new migration, `modules/ai` domain and application, no existing table (A).
- **Migration**: yes (see D-T3b-11).
- **Status**: PENDING.

### D-T3b-03 Lifetimes

- **Decision**: proposal lifetime and approval-to-execute lifetime.
- **Evidence**: token cap 15 minutes (`approval.ts:38`); policy range 1 to 15, default 10 (`0055...:152-161`); browser idle limit 30 minutes (design, D-I03).
- **Recommendation**: one lifetime of 10 minutes from proposal creation covering approve and execute (the existing default), never above the 15-minute cap.
- **Trade-offs**: shorter reduces exposure of a stale card but annoys slow counters; separate approval lifetime adds a field and a state for little gain.
- **Security**: a short life limits the window for a hijacked session or stale card.
- **Affects**: `expires_at` logic, the expiry job, tests for expiry.
- **Migration/contract**: none beyond the table; values are configuration or constants (a configuration change needs its own approval).
- **Status**: PENDING.

### D-T3b-04 Financial tiers and thresholds

- **Decision**: whether a large payment needs a different approver or is refused in chat, and the amounts.
- **Evidence**: `record_payment` is tier T3 (`assistant-catalogue.ts:37`); `approveRecommendation` already supports distinct actor, owner above a quantity, second approver (`recommendations.ts:375-460`); no amount threshold exists in the repository for receipts.
- **Recommendation**: first release refuses receipts above an owner-set limit in chat (they go through the screen); no second-approver flow in the first release. **No number is proposed**: it is a business value I cannot derive.
- **Trade-offs**: a different-approver flow is safer but needs a notification and inbox flow that does not exist for chat proposals; a hard cap is simple and conservative.
- **Security**: addresses T10 (person approves their own large payment).
- **Affects**: propose-time validation, `tier` computation, the card text.
- **Migration/contract**: none for a cap; a second-approver flow would add states and is a larger change.
- **Status**: PENDING (blocks the number, not the design).

### D-T3b-05 Step-up authentication

- **Decision**: which actions require `requireFreshAuth` and the maximum login age; confirmation that the identity provider issues `auth_time`.
- **Evidence**: `http.ts:525-528` (default 900 s; does nothing without `auth_time`); used in `identity.controller.ts:119` and `security.controller.ts:164`.
- **Recommendation**: require it for `receipt.create` at approve; not for `customer.create`; keep 900 s unless the owner picks a different age. **Before relying on it, verify a real token carries `auth_time`**; otherwise the control silently does nothing.
- **Trade-offs**: friction for cashiers versus protection against a stale or hijacked session.
- **Security**: reduces but does not remove session-hijack risk (T1).
- **Affects**: approve handler, the capability response (`stepUp`), an integration test with and without `auth_time`.
- **Migration/contract**: none.
- **Status**: PENDING; the `auth_time` question is UNKNOWN and needs an identity-provider check.

### D-T3b-06 Approve and execute as two calls or one

- **Decision**: two calls (frozen API-D3, D4) or one atomic confirm call.
- **Evidence**: `ai.controller.ts:523-560` (recommendation flow is two calls); API-D3/D4.
- **Recommendation**: two calls. It keeps the frozen contract and the same pattern as recommendations; the cost is one extra state (APPROVED).
- **Trade-offs**: one call is simpler for the browser and removes the "approved but not executed" state, but departs from the frozen contract.
- **Security**: two calls allow the step-up and the revalidation to happen at separate moments; the lock still guarantees single execution.
- **Affects**: endpoint set, state machine, browser client.
- **Migration/contract**: none for two calls; one call is a contract change.
- **Status**: PENDING.

### D-T3b-07 Customer creation semantics

- **Decision**: (a) the assistant's customer proposal accepts name, mobile, village and GSTIN only and applies the category default exactly as the controller, or (b) extract the controller's registration logic into a shared function.
- **Evidence**: `crm-admin.controller.ts:156-190` (`postCustomer` applies consents and credit term around `createCustomer`); baseline text "changing existing business endpoints is not permitted for assistant work" (`governance/10`, as cited by the design).
- **Recommendation**: (a) for the first release, after reading `postCustomer` end to end (U3 is unresolved). Revisit (b) later as a separate, owner-approved change.
- **Trade-offs**: (a) duplicates a little logic and can drift from the controller; (b) removes the drift but edits an existing controller.
- **Security**: drift under (a) could create a customer with different defaults from the screen; a parity test mitigates it.
- **Affects**: `AssistantWritePorts.customer.create`; (b) also `crm-admin.controller.ts`.
- **Migration/contract**: none for (a); (b) touches an existing module (needs approval).
- **Status**: PENDING; U3 open.

### D-T3b-08 Retention of proposals and the transition log

- **Decision**: how many days proposals and transitions are kept.
- **Evidence**: design 5.5; assistant history default 30 days applies to history, not audit (`decisions/README.md` item 7). The audit retention period was not located in this inspection.
- **Recommendation**: keep proposals for the same period as other audit records; the owner supplies the number. Never store conversation text.
- **Trade-offs**: longer retention helps investigation but keeps customer names, mobiles and amounts.
- **Security/privacy**: proposals hold personal data; retention and any purge process must be defined before launch.
- **Affects**: migration (purge or archive job), privacy documents.
- **Migration/contract**: affects the migration design if a purge job is included.
- **Status**: PENDING.

### D-T3b-09 Who may read proposals

- **Decision**: the proposing person only, or also an auditor role.
- **Evidence**: `auditor` role exists in the seed (`identity.ts:612`); the design proposes the proposing person only.
- **Recommendation**: proposing person only for the first release; an auditor read path as a later, separate request.
- **Trade-offs**: narrower is safer; auditors still see the business record and the audit log.
- **Security**: limits disclosure (T13).
- **Affects**: the `GET` endpoint and RLS policy.
- **Migration/contract**: none if actor-only.
- **Status**: PENDING.

### D-T3b-10 Rollout

- **Decision**: when and where `ASSISTANT_ALLOW_CHAT_WRITES` may be turned on.
- **Evidence**: B5, B7, B8; gate W8.
- **Recommendation**: it stays off everywhere until W1 to W7 evidence is recorded; then a named test tenant first, with the owner deciding in writing; production only after a further, separate decision. Deploy the server before the browser (an older server gives no capability answer, so a newer browser blocks writes: safe).
- **Trade-offs**: a staged rollout delays value but is reversible by one setting.
- **Security**: addresses T11.
- **Affects**: deployment configuration (needs its own approval), release gate W8.
- **Migration/contract**: none.
- **Status**: PENDING (decision is for the end of the work; it should still be recorded now so no one turns the switch on early).

### D-T3b-11 Migration approval and new error codes

- **Decision**: separate approval of the migration (data design is D-T3b-02) and of the status mapping of the new codes.
- **Evidence**: C1 (number), C4 (codes absent from `http.ts`); VF-02 and design 14.
- **Recommendation**: approve the migration as a separate step after D-T3b-02 to 05 and 08 are decided and the SQL is reviewed; use the next free number on the day of writing (0088 or higher). Map `AI_PROPOSAL_EXPIRED` to 409 and `AI_WRITES_DISABLED` to 403 (as the design proposes).
- **Trade-offs**: approving early speeds work but locks table shape before the retention and tier answers are in.
- **Security**: new tables must carry RLS, no DELETE grant, and the immutability trigger; the RLS check and the migrations CI job must pass.
- **Affects**: `database/migrations/`, `http.ts` status table, CI.
- **Migration/contract**: yes, both.
- **Status**: PENDING. The design's "0078" must not be used (C1).

### Summary

| Decision | Status  | Blocks                              |
| -------- | ------- | ----------------------------------- |
| 01       | PENDING | endpoints, seed (VF-10), contract   |
| 02       | PENDING | migration, domain                   |
| 03       | PENDING | expiry logic                        |
| 04       | PENDING | tier and propose validation         |
| 05       | PENDING | approve handler; needs IdP check    |
| 06       | PENDING | endpoint set, state machine         |
| 07       | PENDING | customer port                       |
| 08       | PENDING | migration (retention)               |
| 09       | PENDING | read endpoint, RLS                  |
| 10       | PENDING | release only                        |
| 11       | PENDING | migration and error mapping         |

## 6. Dependencies and unknowns

### 6.1 Repository dependencies (all exist)

- M15 approval primitives: `modules/ai/src/domain/approval.ts` (hash, token), `modules/ai/src/application/recommendations.ts` (`DraftPorts` pattern).
- API layer: `apps/api/src/assistant.controller.ts`, `assistant-orchestrator.ts`, `assistant-catalogue.ts`, `config.ts`, `http.ts` (error map, `requireFreshAuth`), `idempotency.ts` (`runIdempotent`).
- Owner functions the ports will call: `createReceipt` (sales), `createCustomer` (CRM), as used by `sales.controller.ts:459` and `crm-admin.controller.ts:156`.
- Browser: `apps/web/src/assistant-tools.js`, `assistant.js`, `assistant-confirm.js`, `assistant-nlu.js`.
- Test harness: `apps/api/test/assistant-harness.ts` and the existing assistant API tests; integration runs on the disposable database cluster.
- Frozen contracts to extend by change request: `contracts/05` (API-D3, D4, D7, E1 to E4), `contracts/03` (ADC-08, ADC-10), `contracts/08` (EV-A03 to A07).

### 6.2 Unknowns still open (none resolved by this inspection)

| #   | Unknown                                                             | Needed by                          |
| --- | ------------------------------------------------------------------- | ---------------------------------- |
| U1  | Permission-cache window (SI-11)                                     | authorization test design (W5)     |
| U2  | Reversal process for a wrong receipt or customer                    | failure handling; owner awareness  |
| U3  | Whether `postCustomer` consent and credit-term rules must apply     | D-T3b-07, customer port            |
| U4  | `createReceipt` behaviour with no open shift; branch choice         | receipt port                       |
| U5  | Whether any deployed environment has the assistant on with real data | exposure investigation (outside)   |
| U6  | Whether tokens carry `auth_time` (new, from D-T3b-05)               | step-up                            |
| U7  | Live state of the test server (guard answering `chatWrites:false`); production unknown | G21 and rollout |
| U8  | ~~Post-merge CI after #106, #108, #109~~ closed 2026-11-20 (B4) | none |

## 7. Implementation work breakdown (Step 4)

Repository evidence changes the order you proposed. Enforcement (A) cannot be built or tested without the persistent store (B), and the two parts of the execute transaction (C) and the authorization checks (D) live in the same endpoint. The smallest safe sequence is therefore: decisions, then pure code with no database, then the approved migration, then the persistence layer, then the endpoints, then the browser, then verification. Nothing past WP-T3b-0 may start before its approvals.

| Package        | Content                                                                                                                                                                                                                 | Maps to design | Depends on                   | Needs approval                                  | Exit evidence                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ---------------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| **WP-T3b-0**   | (new) Decisions and corrections: owner answers D-T3b-01 to 11; fix design C1 to C5; resolve U3, U4, U6 by reading code and the identity provider; change requests for the contract changes in design 7.2; commit the design | T3b-1          | none                         | **owner**                                       | signed decision record; design revision; ACRs                |
| **WP-T3b-B1**  | Pure domain: state machine, transition guards, canonical payload and hash binding, display-builder interface, tier computation. No database                                                                             | T3b-3          | WP-T3b-0 (01, 03, 04, 06)    | none                                            | unit tests: legal and illegal transitions, hash binding      |
| **WP-T3b-B2**  | Migration (next free number, not 0078): table, partial unique index, immutability trigger, RLS, grants; migration tests                                                                                                 | T3b-2          | WP-T3b-0 (02, 08, 09, 11)    | **separate migration approval (D-T3b-11)**      | migrations CI applies cleanly; RLS check; trigger tests      |
| **WP-T3b-B3**  | Persistence functions: propose, approve, cancel, supersede, expire, read; expiry job with `SKIP LOCKED`                                                                                                                 | T3b-4          | B1, B2                       | none                                            | module tests on the disposable database (locks, one open)    |
| **WP-T3b-A+D** | API layer: `AssistantWritePorts` (receipt, customer), the five endpoints, `capabilities.approvalRequired`, permission and branch-scope checks at propose, approve and execute, step-up, error mapping, audit, events      | T3b-5          | B3; U3, U4, U6; D-T3b-05, 07 | contract ACRs; error-map change (D-T3b-11)      | API tests incl. W5 (each permission removed), tenant tests   |
| **WP-T3b-C**   | Transactional execution inside the execute endpoint: row lock, write, read-back verification, state change, outcome audit, savepoint for domain refusal, replay protection with and without Idempotency-Key              | T3b-5, 10      | A+D                          | none                                            | concurrency test with two keys (W2); verification test (W3)  |
| **WP-T3b-F**   | (new) Browser switch: tools and typed commands use propose, approve, execute; card shows server display rows; success only on verified EXECUTED                                                                         | T3b-6          | A+D, C                       | none                                            | real-browser run (W4, W6)                                    |
| **WP-T3b-E**   | Security and integration verification: all negative cases 12.2, positive cases 12.3, existing suites unchanged, evidence recorded                                                                                       | T3b-7          | all above                    | none                                            | W1 to W7 evidence; CI green on exact commits                 |
| **WP-T3b-G**   | (new) Release: record W8; owner decides test-tenant enablement (D-T3b-10)                                                                                                                                               | T3b-8          | E                            | **owner**                                       | written decision                                             |

Notes on the sequence:

- A and D are one package here because the checks of VF-01 4.2 run in one handler; splitting them would leave an endpoint with no authorization for a period.
- C is kept as its own review step because it carries the highest risk (at-most-once, rollback, verification); it is built inside the execute endpoint, not separately deployable.
- F (browser) is added because the work packages you listed do not cover the client switch, and W4 and W6 need it.
- The switch `ASSISTANT_ALLOW_CHAT_WRITES` is not changed by any package before WP-T3b-G.

## 8. Blockers

| #   | Blocker                                                              | Owner of resolution          |
| --- | -------------------------------------------------------------------- | ---------------------------- |
| K1  | D-T3b-01 to D-T3b-11 not decided                                     | Owner                        |
| K2  | Migration not separately approved; the number in the design is taken | Owner (approval), engineering (number) |
| K3  | U3, U4 unresolved (customer rules, receipt shift and branch)         | Engineering (code reading)   |
| K4  | U6: `auth_time` not confirmed in tokens                              | Identity provider owner      |
| K5  | Design document stale and untracked (C1 to C5)                       | Engineering, then commit by user instruction |
| K6  | ~~CI evidence not re-read~~ closed 2026-11-20 (B4) | none |

## 9. Explicit approvals required before implementation

1. Owner decision on each of D-T3b-01 to D-T3b-11, recorded in writing in the decision register.
2. Separate owner approval of the migration after its SQL is reviewed (D-T3b-11, VF-02).
3. Contract change requests accepted for the changes in design section 7.2 (permission deviation if D-T3b-01(a), new bodies, `approvalRequired`, error codes).
4. Approval to touch any existing controller, if D-T3b-07(b) is chosen.
5. Approval of any configuration or deployment change (lifetimes if made configurable, the switch for a test tenant).
6. Separate approval of the VF-10 seed change.
7. Owner decision on enabling writes after gates W1 to W7 (W8).

I did not give, assume or sign any of these. Items 1 to 7 are for the owner and the roles named in the governance documents.

## 10. Safe next step

Smallest next action, needing no approval: the owner reviews section 5 and answers the eleven decisions; engineering revises the design for C1 to C5 and resolves U3, U4 and U6 by reading code. When the owner answers, update the status column in section 5 and re-issue this verdict.
