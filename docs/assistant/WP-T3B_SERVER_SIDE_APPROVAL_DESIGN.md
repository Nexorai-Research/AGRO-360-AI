# WP-T3b: Server-Side Approval Enforcement for Assistant-Originated Business Writes

Status: **DESIGN FOR OWNER REVIEW. Nothing in this document is implemented.** No migration, table, endpoint, configuration or dependency exists for it. Scope: AGRO 360 AI only. Baseline AST-BL-001 version 1.1.0 is not modified; every contract change is listed in section 7 and section 16 as a separate request.

How to read the tags. **VERIFIED**: directly supported by repository evidence (file and line given). **PROPOSED**: recommended design, not implemented. **UNKNOWN**: the repository does not give enough evidence.

Evidence base. Line references were written against the tree of 2026-11-19 and re-checked on 2026-11-20 against `HEAD` `4252b5b` (identical to `origin/main` for the files cited). The assistant capability endpoint and the `ASSISTANT_ALLOW_CHAT_WRITES` switch (section 2.4) are **on `main`** since PR #104 (merge commit `f84f3e037d4a67d352ea209605d369e4c3cd60cb`, 2026-11-19), with post-merge CI green (run 44554624099).

Revision note 2026-11-20 (corrections only; no decision changed): the migration number 0078 is taken (`0078_m14_communications.sql`, `0079_m09_promise_installments.sql`; highest is `0087_m03_warehouse_kinds_more.sql`), so every mention below of 0078 means "the next free number, 0088 on 2026-11-20, to be re-checked on the day"; section 2.4 and the readiness prerequisites are updated; the roles lacking `ai.assistant.use` are four (Cashier, HR Manager, Field Officer, Auditor); the frozen API-D3 chat path is `/assistant/proposals/{id}/approval` (this design's `/approve` is a proposed difference); error-map line numbers in 7.3 are corrected. See `WP-T3B_OWNER_DECISION_REVIEW.md` and `WP-T3B_PROMPT_01_BASELINE_VERIFICATION.md`.

## 1. Executive summary

**Problem (VERIFIED).** Today the browser executes assistant-originated business writes (add customer, record payment) by calling the ordinary owner endpoints with the person's own token. The only human check is a confirmation control in the browser. The server cannot tell whether a person confirmed, whether the arguments are the ones shown, or whether a request is a replay of an earlier confirmation. The owner has decided that client-side confirmation plus API permission checks is not sufficient security for production business writes (decision of 2026-11-19), and that writes stay switched off until server-side approval exists.

**Proposal (PROPOSED), in one paragraph.** Introduce a server-side **proposal and approval lifecycle** for assistant writes, in the assistant's own schema `ai`. The browser (for a model-requested write and for a typed command alike) asks the server to create a **proposal**: the server validates the arguments, reads the values to show from the system of record, stores an immutable snapshot with a hash, and supersedes any earlier open proposal of the same person. The person's tap sends an **approve** call that binds to the exact hash; a separate **execute** call, in one database transaction, re-checks the person's authorization and scope, runs the owning module's own application function, records the outcome and the audit, and marks the proposal executed. The state machine is enforced in the database (row lock and conditional transitions), so at-most-once execution does not depend on the client or on an idempotency key alone. The existing owner endpoints are not changed.

**What this design can and cannot do (UNKNOWN made explicit).** A server cannot prove that a human performed a gesture. A modified client holding the person's token can still call propose, approve and execute itself. What the design adds: exact binding of what is approved to what runs; server-side values on the card (the model cannot misstate them); single use, expiry, supersession and replay refusal enforced by the database; revalidation at execution; a complete audit and outcome record; optional step-up authentication (`requireFreshAuth`, section 5.4) for financial actions; and policy tiers. Residual risk is stated in section 9.

**Database migration required (separate approval).** The existing approval table cannot be reused (section 8.1). A new migration (next free number: 0088 on 2026-11-20, provisional; 0078 is already used) is needed. **This document does not create it.**

**Decisions needing the owner (section 16).** Eleven, of which the most important are: the permission that authorises approving a chat write, the table design option, the proposal and approval lifetimes, the financial thresholds, the step-up rule, and the migration approval.

**Readiness verdict: READY FOR OWNER REVIEW** (section 17). It is not ready for implementation until the owner answers the decisions and approves the migration.

## 2. Current implementation findings

### 2.1 The approval primitives that already exist (VERIFIED)

| #   | Finding                                                                                                                                                                                                                                                    | Evidence                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | A signed approval token exists: claims are tenant, actor, action, target, payload hash, tool version, policy version, expiry and a random nonce; `canonicalJson` and `payloadHash` give a stable SHA-256 of the payload                                    | `modules/ai/src/domain/approval.ts:7-20` (hash), `:22-35` (claims), `:40` (issue)                                                                                                                  |
| F2  | The token lives at most 15 minutes                                                                                                                                                                                                                         | `modules/ai/src/domain/approval.ts:38` (`MAX_TTL_MS`)                                                                                                                                              |
| F3  | Verification checks signature, expiry, tenant, actor, action and target, tool and policy version, payload hash, and whether the nonce was spent; the caller must spend the nonce in the same transaction as the command                                    | `modules/ai/src/domain/approval.ts:59-76`                                                                                                                                                          |
| F4  | For recommendations, approval and execution are two API calls: `POST ai/recommendations/:id/approve` (permission `ai.recommendation.decide`, body must carry the hash the person reviewed) and `POST ai/recommendations/:id/execute`                       | `apps/api/src/ai.controller.ts:523-560`                                                                                                                                                            |
| F5  | `executeRecommendation` re-verifies the token against the STORED payload, inserts the spent nonce into `ai.approval`, then calls an injected port to create the draft in the owning module, in the same transaction; the module stays the system of record | `modules/ai/src/application/recommendations.ts:467-512` (insert `:503`, port call `:507`)                                                                                                          |
| F6  | `approveRecommendation` applies a policy: distinct actor, owner above a quantity, second approver, a time to live                                                                                                                                          | `modules/ai/src/application/recommendations.ts:375-460`; policy table `ai.approval_policy` with `ttl_minutes` default 10, range 1 to 15 (`database/migrations/0055_m15_ai_foundation.sql:152-161`) |
| F7  | The spent-approval table is insert-only (an immutability trigger denies update and delete) and its `recommendation_id` is NOT NULL with a foreign key to `ai.recommendation`                                                                               | `database/migrations/0055_m15_ai_foundation.sql:51-65, 90`                                                                                                                                         |
| F8  | `ai.recommendation.kind` is restricted by a CHECK constraint that later migrations replaced to add kinds                                                                                                                                                   | `database/migrations/0055_m15_ai_foundation.sql` (kind check), `0056_m15_a_drafts.sql:15`, `0060_m15_drafts_in_owning_modules.sql:116`                                                             |
| F9  | The latest migration is `0087_m03_warehouse_kinds_more.sql` (corrected 2026-11-20; this row said 0077 and 0078); the next free number is 0088, provisional until the day the migration is written                                                          | `database/migrations/` listing                                                                                                                                                                     |
| F10 | The approval secret is configured as `AI_APPROVAL_SECRET` (at least 32 characters) and passed as `aiSecret`                                                                                                                                                | `apps/api/src/config.ts:75`, `apps/api/src/app.ts:189, 308`                                                                                                                                        |

### 2.2 The write paths of the assistant (VERIFIED)

| #   | Finding                                                                                                                                                                                                                                                                                 | Evidence                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F11 | The model never executes anything: it returns tool requests; the server reviews them (unknown, malformed or role-denied tools are removed) and the browser runs the tools                                                                                                               | `apps/api/src/assistant-orchestrator.ts:56-61, 110-135`; `apps/api/src/assistant-catalogue.ts:84-115`                                                            |
| F12 | Two tools are business writes (class C): `add_customer` (permission `customer.create`, tier not decided) and `record_payment` (permission `receipt.create`, tier T3)                                                                                                                    | `apps/api/src/assistant-catalogue.ts:36-37`                                                                                                                      |
| F13 | The browser tools perform the write with the person's own token: `add_customer` calls `POST /customers`, `record_payment` calls `POST /receipts`, each with one client-generated Idempotency-Key per proposal                                                                           | `apps/web/src/assistant-tools.js:66-82` (`:79` call), `:83-117` (`:111` call)                                                                                    |
| F14 | The browser also has typed commands that need no model: `add_customer` and `receive_payment` skills call the same two endpoints                                                                                                                                                         | `apps/web/src/assistant.js:457-485` and `:487-515`                                                                                                               |
| F15 | The confirmation in the browser is the controller `assistant-confirm.js` (one proposal at a time, frozen snapshot, supersession, single activation) wired in `assistant.js` (`ask` `:233`, `activateCard` `:215`, `retire` `:207`, `confirmAsk` `:256`)                                 | `apps/web/src/assistant-confirm.js:85-145`; `apps/web/src/assistant.js`                                                                                          |
| F16 | The values on the card come partly from the model's arguments (amount, mode) and partly from the API (customer name, branch); the amount shown is the amount sent                                                                                                                       | `apps/web/src/assistant-tools.js:83-111`                                                                                                                         |
| F17 | `POST /customers` is implemented in the CRM controller (`postCustomer`), which also applies consent and credit-term rules before and after `createCustomer`; `POST /receipts` is implemented in the sales controller and calls `createReceipt` with the branch scope and the open shift | `apps/api/src/crm-admin.controller.ts:156-190`; `apps/api/src/sales.controller.ts:459-466`                                                                       |
| F18 | Both owner endpoints require a permission (`customer.create`, `receipt.create`) and an Idempotency-Key; writes run through `runIdempotent`                                                                                                                                              | `apps/api/src/crm-admin.controller.ts:156`; `apps/api/src/sales.controller.ts:459`; `apps/api/src/agri.controller.ts:83-95`; `apps/api/src/idempotency.ts:49-58` |

### 2.3 Idempotency, authorization and step-up (VERIFIED)

| #   | Finding                                                                                                                                                                                                                                                                                                                                                             | Evidence                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| F19 | The idempotency record is keyed by tenant, scope and key; a repeated key with a different request hash is refused (`IDEMPOTENCY_KEY_REUSED`, status 422); a repeated key while running is `IDEMPOTENCY_IN_PROGRESS` (409); a completed repeat returns the stored result                                                                                             | `packages/kernel/src/platform-ports.ts:9-25`; `apps/api/src/http.ts:137-138`                                                                     |
| F20 | The Idempotency-Key must match `^[A-Za-z0-9._:-]{16,128}$`                                                                                                                                                                                                                                                                                                          | `apps/api/src/idempotency.ts:8`                                                                                                                  |
| F21 | The server resolves the person's permissions from the franchise's role assignments for every request; `Subject` carries tenant, roles, branch scope and permissions                                                                                                                                                                                                 | `packages/authz/src/index.ts:616-630`                                                                                                            |
| F22 | Row-level security isolates franchises; the assistant decision log records one row per turn with no text                                                                                                                                                                                                                                                            | `database/migrations/0055_m15_ai_foundation.sql` (RLS, `ai.tool_invocation`); `apps/api/src/assistant-orchestrator.ts:63-78`                     |
| F23 | A step-up check exists: `requireFreshAuth(req, maxAgeSeconds = 900)` refuses with `FRESH_AUTH_REQUIRED` (403) when the interactive login is older than the limit; it is used by identity and security endpoints; it does nothing when the token carries no `auth_time`                                                                                              | `apps/api/src/http.ts:523-526`; `apps/api/src/identity.controller.ts:119`; `apps/api/src/security.controller.ts:164`; `apps/api/src/http.ts:141` |
| F24 | Frozen contracts already describe the lifecycle: API-D3 request approval `{proposalId, confirmation}` returns `{approvalId, expiresAt}`; API-D4 execute `{proposalId, approvalId}` with an Idempotency-Key returns `{result, verification}`; API-D7 verify outcome; API-E1 to E4 status, submit, reject, revoke. API-D3 names permission `ai.recommendation.decide` | `docs/assistant/contracts/05-api-contract-catalogue.md` (API-D3, D4, D7, E1 to E4)                                                               |
| F25 | Assistant event names carry the `Assistant` prefix (no collision with the M02 `ApprovalRequested` and `ApprovalDecided`)                                                                                                                                                                                                                                            | `docs/assistant/contracts/08-event-contract-catalogue.md` (EV-A04, EV-A05)                                                                       |
| F26 | Module rule: M15 is a consumer; the domain modules stay the system of record and are reached through injected ports (the draft ports pattern)                                                                                                                                                                                                                       | `modules/ai/src/application/recommendations.ts:459-461` (`DraftPort`, `DraftPorts`)                                                              |

### 2.4 What the guard (PR #104) added (VERIFIED, on `main` since `f84f3e0`)

| #   | Finding                                                                                                                                                     | Evidence                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| F27 | `ASSISTANT_ALLOW_CHAT_WRITES` (default off) sets `allowWrites`; the server removes class C tools from model answers when it is false (reason `BLOCKED`)     | `apps/api/src/config.ts:52, 92`; `apps/api/src/assistant-catalogue.ts:84-111`; `apps/api/src/assistant-orchestrator.ts:57`                  |
| F28 | `GET /assistant/capabilities` returns `{ chatWrites }`; the browser asks before it proposes any write, for model tools and typed commands, and fails closed | `apps/api/src/assistant.controller.ts:31`; `apps/api/src/assistant-orchestrator.ts:105`; `apps/web/src/assistant.js:182, 256-268, 467, 489` |

### 2.5 What does not exist (VERIFIED absence)

No server-side proposal or approval record for assistant writes; no endpoint that executes an assistant write; no server record linking a business write to an assistant approval; no per-tool outcome audit beyond one decision-log row per turn (`ai.tool_invocation` has outcomes OK, DENIED, INVALID, ERROR, TIMEOUT and no approval reference).

### 2.6 UNKNOWN

| #   | Unknown                                                                                                                                    | Why it matters                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| U1  | The length of the permission-cache window ("per-instance access cache of seconds", security register SI-11); the exact value was not found | Sets how stale an authorization check can be at execution                      |
| U2  | Whether the reversal of a wrong receipt or customer record has a supported process                                                         | Failure handling and the P4 investigation                                      |
| U3  | Whether `POST /customers` rules (consents, credit term from category defaults) must apply when a customer is created from the assistant    | Decides whether the execute step may call `createCustomer` alone (section 4.4) |
| U4  | Behaviour of `createReceipt` when no shift is open and how a branch is chosen for the assistant                                            | Execute step inputs (section 4.4)                                              |
| U5  | Whether any deployed environment has the assistant enabled with real data                                                                  | Exposure, not design (investigation P1 to P4, outside this document)           |

## 3. End-to-end write execution flow

### 3.1 Today (VERIFIED)

Model-originated: person asks, browser calls `POST /assistant/chat(/stream)`; the server asks the model and reviews its tool requests (`assistant-orchestrator.ts:110-135`); with writes off, class C tools are removed; with writes on, the tool request returns to the browser; the browser tool (`assistant-tools.js`) reads the customer and branch, shows a confirmation card, and on activation calls the owner endpoint (`POST /receipts` or `POST /customers`) with the person's token and the proposal's Idempotency-Key; the owner controller runs `runIdempotent` and the module function; the response returns to the tool, which reports to the model.

Typed-command-originated: the browser parser (`assistant-nlu.js`) detects the command; the skill (`assistant.js:457, 487`) asks the capability endpoint, shows the card, and on activation calls the same owner endpoint. No server component is involved in the confirmation.

### 3.2 Proposed (PROPOSED)

```
 browser (model tool or typed command)                     API (assistant controller)                  database / owning module
 1  POST /assistant/proposals  {action, args, origin}  -->  validate, authorise, preflight read   -->   insert PENDING proposal (snapshot, hash),
    Idempotency-Key                                         supersede the person's open proposal        supersede old, audit, event   (one tx)
 2  <-- {proposalId, display rows from the system, payloadHash, expiresAt, tier, stepUp}
 3  person taps the Confirm control (browser controller as today)
 4  POST /assistant/proposals/:id/approve {payloadHash} -->  lock row, check state/expiry/actor/hash,  -->  PENDING -> APPROVED (one tx)
                                                            re-authorise, step-up if the tier needs it
 5  POST /assistant/proposals/:id/execute               -->  ONE TX: lock row, re-check everything,    -->  owning module function (same tx),
    Idempotency-Key                                         call the port, verify the record           state -> EXECUTED, outcome audit, event
 6  <-- {result, verification}   (a lost reply is recovered by repeating step 5 or reading GET /assistant/proposals/:id)
```

Both origins call the same three endpoints. The origin is stored for audit only and never changes a decision (section 11).

## 4. VF-01: API-layer verification of approval before any business write executes

### 4.1 Principle (PROPOSED)

The assistant executes a business write only through `POST /assistant/proposals/:id/execute`. That step is the single enforcement point. It performs the write by calling the owning module's own application function in-process, under the person's request context (VF-01 option 1, approved by the owner on 2026-11-19, recorded in `docs/assistant/decisions/README.md`; it refines ADR-AR-07 option A of 2026-11-18, where the browser executes with the person's token after a server-issued approval, by moving the execution step into the API layer: no new credential and no change to the owner endpoints). The browser no longer calls `POST /customers` or `POST /receipts` for assistant writes.

### 4.2 What the execute step verifies, in order (PROPOSED)

1. Capability: the server allows chat writes (`ASSISTANT_ALLOW_CHAT_WRITES`) and the franchise switch and quota allow the assistant (`assertAiAllowed`, existing, F22).
2. Identity: the proposal belongs to the same tenant (RLS) and the same actor as the request.
3. State: the proposal is APPROVED, not expired, not superseded, cancelled, failed or executed.
4. Binding: the stored snapshot's hash recomputed now equals the approved hash (`payloadHash`, F1); the approval row (or token) names this action and target.
5. Authorization now: the person's current permissions (resolved server-side per request, F21) include the tool permission (`customer.create` or `receipt.create`) and the assistant permission decided in D-T3b-01; branch scope contains the proposal's branch.
6. Step-up if the tier requires it (section 5.4).
7. Idempotency: Idempotency-Key present and valid (F19, F20); same key and same request returns the stored result.
8. Then the write, the verification of the written record, the state change and the audit commit together (section 10.2).

### 4.3 Why an execute endpoint and not a guard on the owner endpoints (PROPOSED, reasoned)

A guard on `POST /customers` or `POST /receipts` that demands an approval header only "when the call comes from the assistant" cannot work: the server cannot know the origin of a call, and a caller that omits the marker is simply an ordinary caller using the screens. Making every write demand an approval would change the existing business modules and screens, which is out of scope and not allowed by the baseline ("changing existing business endpoints is not permitted for assistant work", `governance/10`). The execute endpoint places the enforcement where the assistant's writes actually pass, and the browser's assistant path is switched to it.

### 4.4 How the execute step reaches the owning modules (PROPOSED, with UNKNOWN)

M15 must not import business modules (F26). The API layer injects an `AssistantWritePorts` table, as `DraftPorts` already does (F5, F26):

| Action            | Port calls                                                           | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `receipt.create`  | the same `createReceipt(tx, body, scope, shift)` the controller uses | The controller also resolves the open shift for the branch (`sales.controller.ts:463`); the port must do the same (U4)                                                                                                                                                                                                                                                                                                                                      |
| `customer.create` | `createCustomer(tx, rest)`                                           | `postCustomer` also applies consents and a credit term from category defaults (`crm-admin.controller.ts:165-190`). Options: (a) the assistant's customer proposal accepts only name, mobile, village and GSTIN and applies the category default exactly as the controller; (b) first extract the controller's registration logic into a shared application function used by both. (b) touches an existing controller and is the owner's call (D-T3b-07, U3) |

Neither port changes the owner module's contract; they are the same functions the owner controllers call.

## 5. VF-02: approval persistence design

### 5.1 Why the existing table cannot be reused (VERIFIED, F7, F8)

`ai.approval.recommendation_id` is NOT NULL with a foreign key to `ai.recommendation`, whose `kind` is restricted by a CHECK constraint. Chat writes are not recommendations. Altering the append-only approval table or the recommendation kinds would touch approved structures.

### 5.2 Options (PROPOSED, for D-T3b-02)

| Option          | Description                                                             | Advantages                                                                     | Disadvantages                                                                                                                                                    |
| --------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A (recommended) | New tables for assistant proposals, in schema `ai`                      | No change to approved tables; separate retention; clear RLS; one state machine | One new migration; two stores of approval records                                                                                                                |
| B               | Make `ai.approval.recommendation_id` nullable and add `proposal_id`     | One approval table                                                             | Alters an immutable approved table and its trigger; weakens the foreign key guarantee                                                                            |
| C               | Add chat kinds to `ai.recommendation` and reuse the recommendation flow | Reuses code                                                                    | Chat writes are not recommendations; needs the kind CHECK changed again; mixes lifecycles; recommendations have tiers, evidence and confidence that do not apply |

### 5.3 Proposed content of a proposal (PROPOSED)

Identity and binding: `id` (uuid), `tenant_id`, `actor_id` (the token subject), `origin` (`model` or `typed`, audit only), `action` (`receipt.create` or `customer.create`), `target_ref` (customer id for a receipt, none for a new customer), `branch_id` (nullable), `payload` (canonical JSON of the arguments the owner function will receive), `payload_hash` (SHA-256 of the canonical JSON, F1), `display` (the rows shown to the person, read from the system of record), `context` (tool version, policy version, assistant prompt version, session reference if any), `tier`.

Lifecycle: `state`, `created_at`, `expires_at`, `approved_at`, `approved_nonce` (random), `executed_at`, `domain_ref` (id of the created customer or receipt), `failure_code`, `superseded_by`, `version`.

Immutable after insert: `payload`, `payload_hash`, `action`, `target_ref`, `branch_id`, `actor_id`, `context`, `display`. Only state columns change, and only forward (section 6).

### 5.4 Step-up authentication (PROPOSED, D-T3b-05)

For financial proposals, the approve step calls the existing `requireFreshAuth` (F23) with a maximum age the owner sets (the default of the existing function is 900 seconds). This means a person who signed in a long time ago must sign in again before approving a payment. It reduces, but does not remove, the risk of a hijacked session. It does nothing when the token has no `auth_time` (F23), a limitation to confirm with the identity provider (UNKNOWN).

### 5.5 Retention and privacy (PROPOSED, D-T3b-08)

A proposal stores business arguments (names, mobile numbers, amounts) but never the conversation text, the model's words or audio. Retention follows the audit rules; the default retention of assistant history decided earlier (30 days if enabled, `decisions/README.md` item 7) applies to history, not to audit; the retention of proposals is an open decision.

## 6. Approval state machine and transition rules (PROPOSED)

States: PENDING, APPROVED, EXECUTED, FAILED, REJECTED, SUPERSEDED, EXPIRED. Terminal: EXECUTED, FAILED, REJECTED, SUPERSEDED, EXPIRED. A terminal state never changes.

| From                | Event                               | To         | Guard (all checked under a row lock)                                                                                           | Side effects                                                                 |
| ------------------- | ----------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| none                | propose                             | PENDING    | valid arguments, permission, capability, no open proposal of this actor (or the old one is superseded in the same transaction) | insert, audit, event `AssistantProposalCreated`                              |
| PENDING             | approve                             | APPROVED   | same actor and tenant, not expired, hash equals, permissions now, step-up if required                                          | nonce set, audit, event `AssistantApprovalCompleted` (EV-A05)                |
| PENDING or APPROVED | cancel (person)                     | REJECTED   | same actor                                                                                                                     | audit                                                                        |
| PENDING or APPROVED | new proposal by the same actor      | SUPERSEDED | same transaction as the new insert                                                                                             | `superseded_by` set; the old id can never be approved or executed            |
| PENDING or APPROVED | expiry                              | EXPIRED    | time passed (checked on every read and by a periodic job)                                                                      | audit                                                                        |
| APPROVED            | execute                             | EXECUTED   | all of 4.2                                                                                                                     | write, verification, audit, event `AssistantToolExecutionCompleted` (EV-A06) |
| APPROVED            | execute fails with a domain refusal | FAILED     | the owning function refused (validation, closed period and so on)                                                              | `failure_code`, audit, event EV-A07; a new proposal is needed                |
| any terminal        | any                                 | unchanged  | n/a                                                                                                                            | the call is refused with the state in the error                              |

Rules: only the proposal's own actor can approve, cancel or execute it; a second approve of an APPROVED proposal returns the first result without a new approval; execute on EXECUTED with the same Idempotency-Key replays the stored result, with a different key returns the existing result and `Idempotent-Replay`, never a second write (the state machine, not the key, guarantees at-most-once, section 10).

Times: proposal lifetime and approval lifetime are the owner's (D-T3b-03). Existing facts: the signed approval token is capped at 15 minutes (F2) and the policy range is 1 to 15 minutes with default 10 (F6). The browser session idle limit is 30 minutes (D-I03). The server lifetime must not exceed the existing 15-minute cap unless the owner decides otherwise.

## 7. API contracts and error mappings

### 7.1 Endpoints (PROPOSED)

The paths follow API-D3, D4, D7 and E1 to E4 of the frozen contracts (F24); the request and response shapes below are the proposal, and any difference from the frozen catalogue is a contract change request.

| Endpoint                                                   | Purpose                                                                         | Permission                                             | Idempotency              | Response                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------ | ------------------------------------------------------------------- |
| `GET /assistant/capabilities` (exists in the working tree) | whether chat writes are allowed; after WP-T3b also whether approval is required | `identity.session.view`                                | read                     | `{ chatWrites, approvalRequired }`                                  |
| `POST /assistant/proposals`                                | create a proposal                                                               | `ai.assistant.use` (D-T3b-01) plus the tool permission | Idempotency-Key required | 201 `{ proposalId, display, payloadHash, expiresAt, tier, stepUp }` |
| `GET /assistant/proposals/:id`                             | read status (owner of the proposal only)                                        | same actor                                             | read                     | `{ state, display, expiresAt, domainRef?, failureCode? }`           |
| `POST /assistant/proposals/:id/approve`                    | approve the exact hash                                                          | same                                                   | Idempotency-Key required | 200 `{ approvalId, expiresAt }` (API-D3 shape)                      |
| `POST /assistant/proposals/:id/execute`                    | execute once                                                                    | same                                                   | Idempotency-Key required | 200 `{ result, verification }` (API-D4 shape)                       |
| `POST /assistant/proposals/:id/cancel`                     | cancel                                                                          | same                                                   | idempotent               | 200 `{ state }`                                                     |

### 7.2 Contract changes this design needs (identified, not made)

1. New request and response bodies for the paths above where they differ from API-D3, D4 (additive).
2. API-D3 names permission `ai.recommendation.decide`. VERIFIED by loading the seeded system roles (`modules/identity/src/domain/identity.ts`, `SYSTEM_ROLES`): only `franchise_admin` and `branch_manager` hold it; the `cashier` and `accountant` hold `receipt.create`, the `cashier` and `field_officer` hold `customer.create`, and none of those three holds `ai.recommendation.decide`. Also the `cashier`, `field_officer`, `hr_manager` and `auditor` (four roles) do not yet hold `ai.assistant.use` (the seed change of decision 3 is VF-10, not applied). Using the tool permission plus `ai.assistant.use` is a deviation from API-D3: D-T3b-01.
3. The capability response gains `approvalRequired` (additive, ACR for C16).
4. Error code mapping additions (7.3), required by the VF-06 rule ("a new code only with a status mapping").
5. Data contracts ADC-08 and ADC-10 (tool execution request, approval reference) become real tables: section 8.
6. Events: reuse EV-A03 to EV-A07; no new event name is proposed.

### 7.3 Error mapping (PROPOSED, existing codes reused where they exist)

| Situation                                                                              | Code                                                 | Status       | Exists                          |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------ | ------------------------------- |
| arguments invalid                                                                      | `AI_ARGS_INVALID`                                    | 400          | VERIFIED `http.ts:410`          |
| tool or permission missing                                                             | `AI_TOOL_DENIED` / `FORBIDDEN`                       | 403          | VERIFIED `http.ts:409, 139`     |
| approval wrong: hash differs, nonce used, wrong actor or tenant                        | `AI_APPROVAL_INVALID`                                | 409          | VERIFIED `http.ts:411`          |
| payload changed since the person saw it                                                | `PAYLOAD_CHANGED`                                    | 409          | VERIFIED `http.ts:414`          |
| step-up needed                                                                         | `FRESH_AUTH_REQUIRED`                                | 403          | VERIFIED `http.ts:141`          |
| idempotency key reused with a different request / still running                        | `IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_IN_PROGRESS` | 422 / 409    | VERIFIED `http.ts:137-138`      |
| proposal not in a state that allows the call (superseded, cancelled, executed, failed) | `INVALID_TRANSITION` with the state in the body      | 409          | VERIFIED `http.ts:153`          |
| proposal expired                                                                       | `AI_PROPOSAL_EXPIRED`                                | 409          | **new**, needs a status mapping |
| writes switched off on this server                                                     | `AI_WRITES_DISABLED`                                 | 403          | **new**, needs a status mapping |
| the owning function refused                                                            | the owner's own code, wrapped with `failure_code`    | as the owner | VERIFIED pattern                |

## 8. Database schema proposal (DESIGN ONLY, NOT TO BE RUN)

This is not a migration and must not be applied. It illustrates what the migration (next free number, 0088 on 2026-11-20, provisional) would contain after the owner approves it.

```sql
-- DESIGN ONLY (option A of section 5.2). Not executed. Table names are proposals.
CREATE TABLE ai.assistant_proposal (
  tenant_id     uuid NOT NULL REFERENCES platform.tenant(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id      uuid NOT NULL,
  origin        text NOT NULL CHECK (origin IN ('model','typed')),
  action        text NOT NULL CHECK (action IN ('receipt.create','customer.create')),
  target_ref    text,
  branch_id     uuid,
  payload       jsonb NOT NULL,
  payload_hash  text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  display       jsonb NOT NULL,
  tier          text NOT NULL,
  tool_version  integer NOT NULL,
  policy_version text NOT NULL,
  state         text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPROVED','EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED')),
  approval_nonce text,
  domain_ref    text,
  failure_code  text,
  superseded_by uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  approved_at   timestamptz,
  executed_at   timestamptz,
  version       integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- at most one open proposal per person: enforced by the database, not by the client
CREATE UNIQUE INDEX assistant_proposal_one_open ON ai.assistant_proposal (tenant_id, actor_id) WHERE state IN ('PENDING','APPROVED');
-- RLS as every ai table: SELECT shared.apply_tenant_rls('ai.assistant_proposal');
-- GRANT SELECT, INSERT, UPDATE ON ai.assistant_proposal TO agro_app;  (no DELETE)
-- a BEFORE UPDATE trigger allows only the state columns to change and only forward; payload, payload_hash, action, target_ref, branch_id, actor_id, display never change
-- optional append-only transition log: ai.assistant_proposal_event (tenant_id, proposal_id, from_state, to_state, at, correlation_id)
```

The unique partial index gives the "one open proposal" rule in the database. Spent approvals need no separate table because the state change under a row lock is the single-use mechanism (see 10.1). If the owner prefers to keep using the signed token (F1 to F3), the nonce is stored in `approval_nonce` and the same lock applies; the token then adds a stateless check but no extra server guarantee (D-T3b-02).

Affected existing schema: none altered (option A). Migration approval is a separate requirement (section 14).

## 9. Security and threat analysis

| #   | Threat                                                                                  | Control in this design                                                                                                                                                                            | Residual                                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T1  | A defective browser executes a model-requested write without a human gesture            | The write only runs through approve then execute; the approval is bound to the stored snapshot; the model never holds an approval                                                                 | A defective client can still call approve itself: the server cannot see a gesture (UNKNOWN made explicit). Mitigation: step-up for financial actions, audit with origin, policy tiers, the capability switch |
| T2  | Prompt injection makes the model request a payment                                      | Tool review removes class C when writes are off; with writes on, the proposal's display rows come from the system; arguments are validated server-side; the person approves what the server shows | A person may approve a harmful proposal that looks plausible: same as any confirmation                                                                                                                       |
| T3  | Arguments changed between what was shown and what runs                                  | The hash covers the canonical payload; execute recomputes it; any change makes it a new proposal                                                                                                  | none known                                                                                                                                                                                                   |
| T4  | Replay of an approval or an execute call                                                | State machine under a row lock; one state change per proposal; Idempotency-Key replay returns the stored result                                                                                   | none known                                                                                                                                                                                                   |
| T5  | Stale proposal confirmed after a newer one                                              | Database-enforced single open proposal; supersession marks the old one terminal in the same transaction                                                                                           | none known                                                                                                                                                                                                   |
| T6  | Permission revoked or branch scope changed between proposal and execution               | Revalidation at approve and at execute with the current server-resolved permissions                                                                                                               | the permission-cache window (UNKNOWN U1)                                                                                                                                                                     |
| T7  | Cross-tenant or cross-person use                                                        | RLS on the table; actor and tenant checks; proposal readable only by its actor                                                                                                                    | none known                                                                                                                                                                                                   |
| T8  | Lost response leads to a second write                                                   | The execute endpoint is idempotent and the state is queryable (`GET`); a retry cannot write twice                                                                                                 | none known                                                                                                                                                                                                   |
| T9  | Partial failure: the module write commits but the state is not recorded, or the reverse | Single transaction for the write, the state and the audit (10.2)                                                                                                                                  | none known                                                                                                                                                                                                   |
| T10 | A person approves their own large payment                                               | Tiers and thresholds (D-T3b-04) can require a different approver or refuse in chat above a limit                                                                                                  | thresholds are the owner's                                                                                                                                                                                   |
| T11 | Enabling writes by configuration alone                                                  | `ASSISTANT_ALLOW_CHAT_WRITES` stays off until WP-T3b passes its gates; the capability endpoint reports `approvalRequired`                                                                         | operational discipline                                                                                                                                                                                       |
| T12 | Direct calls to the owner endpoints                                                     | Unchanged: the person may always use the screens; not an assistant risk                                                                                                                           | out of scope                                                                                                                                                                                                 |
| T13 | Information leak through the display rows                                               | Rows come from the person's own scope (RLS, branch scope); no personal data beyond what the card needs; nothing in logs                                                                           | none known                                                                                                                                                                                                   |

## 10. Idempotency, concurrency and replay protection

### 10.1 At most once without trusting the key (PROPOSED)

The execute transaction first locks the proposal row (`SELECT ... FOR UPDATE`) and requires state APPROVED; it moves the state to EXECUTED in the same transaction as the business write. A concurrent second call blocks on the lock and then sees EXECUTED. This holds even if two different Idempotency-Keys are used. The Idempotency-Key additionally gives the client a safe retry that returns the original response (F19).

### 10.2 Transaction boundaries (PROPOSED)

| Step       | Boundary                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| propose    | one transaction: validate, preflight reads, supersede, insert, audit, event                                                                                                                                                                    |
| approve    | one transaction: lock, verify, update, audit, event                                                                                                                                                                                            |
| execute    | one transaction: lock, verify, owning-module write, read-back verification, update to EXECUTED, outcome audit, event. A domain refusal rolls back to a savepoint, then the same transaction records FAILED with the code and returns the error |
| expiry job | batch transaction, `SKIP LOCKED` for rows being used (the same pattern as the reservation job, `modules/inventory/src/application/reservations.ts`) so a row in use is picked up on the next run                                               |

### 10.3 Concurrency rules

Row lock per proposal; the unique partial index prevents two open proposals for one person; supersession and creation share one transaction; the owning module's own locks apply inside the write.

### 10.4 Verified execution outcome (PROPOSED)

After the owning function returns, the same transaction reads the created record back (the customer or the receipt and its allocation) and compares the key fields (id, tenant, customer, amount, mode, branch) with the proposal's payload; the result returned to the browser carries `verification: { verified: true, record }`. If the read-back differs, the transaction rolls back and the proposal becomes FAILED with `VERIFY_FAILED`. A client that never received the reply uses `GET /assistant/proposals/:id`, which returns EXECUTED and the `domainRef`. The browser must never report success unless the response says EXECUTED and verified. This removes the "unknown outcome" limitation recorded for WP-I12 (`17` section 6.3, R4 and R5).

### 10.5 Safe failure handling

Network error before the call leaves the proposal APPROVED until expiry (the person may retry the same execute). Domain refusal gives FAILED and a new proposal is needed. A crash inside the transaction rolls back everything, so the state stays APPROVED. No automatic retry creates a second record.

## 11. Authorization and tenant and branch isolation

1. Tenant and actor come only from the verified token (VERIFIED pattern, Prompt 09 tests). The proposal's `actor_id` is the token subject; every call checks it.
2. Permissions are checked at propose, approve and execute against the permissions resolved for that request (F21): the tool permission (`customer.create`, `receipt.create`) and the assistant permission (D-T3b-01). The browser's own checks stay as a convenience.
3. Branch scope: a receipt proposal stores `branch_id`; execute refuses when the branch is not in the person's scope (the owner function and `scope(req)` already enforce this for receipts, F17).
4. RLS on the new table (the `ai` tables all use `shared.apply_tenant_rls`, F7, F22).
5. The same enforcement for both origins: the endpoints cannot tell and do not care whether the arguments came from the model or from a typed command; `origin` is recorded and never used in a decision. A model tool request and a typed command produce the same propose call; the server-side tool review (`assistant-catalogue.ts`) and the capability switch continue to apply to the model path.
6. The tier (financial, ordinary) and step-up requirement are computed on the server from the stored payload, never from client fields.

## 12. Test strategy and negative test cases

### 12.1 Layers

Pure unit tests of the state machine and the hash binding; module tests against a disposable database (row locks, partial unique index, immutability trigger, RLS); API integration tests for the endpoints with the real harness (`apps/api/test/assistant-harness.ts`); a concurrency test with parallel calls; browser tests (the existing harness approach, with a real recorded run) for the client switch; contract tests against the frozen shapes; the existing suites stay unchanged. Integration runs only on the disposable cluster.

### 12.2 Negative cases (each must be refused and leave no business record)

1. Approve with a different hash; approve after the arguments were edited; execute after the snapshot was altered in the database (the trigger must refuse).
2. Approve or execute by a different person of the same tenant; by a person of another tenant.
3. Execute without approval; execute a PENDING proposal; execute twice; execute concurrently with two keys; execute with the same key and a different body.
4. Execute after expiry; after cancel; after supersession; approve a superseded proposal.
5. Permission removed between propose and execute; branch scope removed; assistant permission removed; franchise AI switch off; quota exhausted; writes switched off.
6. Step-up required and the login is too old.
7. Arguments invalid at propose (amount zero, negative, huge, unknown mode, bad mobile); a model argument as a string number (normalised by the existing review).
8. The owning function refuses (closed period, no open shift, inactive customer): FAILED with the owner's code, no partial record.
9. Verification mismatch (simulated): rollback and FAILED.
10. Lost response: the retry returns the stored result with `Idempotent-Replay`; `GET` shows EXECUTED.
11. Two open proposals for one person: the second supersedes the first; the first cannot be approved.
12. Capability endpoint says writes are off: propose refused with `AI_WRITES_DISABLED`.
13. A model tool request for a write when writes are off never produces a proposal.
14. Typed command and model request produce byte-identical proposals for the same arguments (same hash).
15. Audit completeness: one audit row per transition; no conversation text anywhere.

### 12.3 Positive cases

Receipt and customer happy paths, display rows equal the stored snapshot, idempotent replay, expiry job releases and marks expired, step-up passes after a fresh login.

## 13. Implementation work packages and dependencies

All inside the existing WP-T3b; none is started. The order below is a proposal.

| #     | Package                                                      | Content                                                                                                                      | Depends on   | Needs                           |
| ----- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------- |
| T3b-1 | Decisions and change requests                                | answers to section 16; ACR for the contract changes in 7.2                                                                   | none         | owner                           |
| T3b-2 | Migration (next free number; 0088 provisional) and its tests | tables, index, trigger, RLS, grants                                                                                          | T3b-1        | **separate migration approval** |
| T3b-3 | M15 domain: state machine and binding (pure)                 | states, guards, hash, display builder interfaces                                                                             | T3b-1        | none                            |
| T3b-4 | M15 application: persistence functions                       | propose, approve, cancel, supersede, expire, read                                                                            | T3b-2, T3b-3 | none                            |
| T3b-5 | API layer: ports and endpoints                               | `AssistantWritePorts` (receipt, customer), the endpoints, error mapping, audit, events                                       | T3b-4        | decision U3, U4                 |
| T3b-6 | Browser client switch                                        | tools and typed commands call propose, approve, execute; card shows server display rows; capability gains `approvalRequired` | T3b-5        | none                            |
| T3b-7 | Tests and evidence                                           | section 12, real-browser run, concurrency test                                                                               | T3b-5, T3b-6 | disposable database             |
| T3b-8 | Release                                                      | gate evidence, decision on turning the switch on for a test tenant first                                                     | T3b-7        | owner                           |

Prerequisites already met: WP-I17 (browser confirmation controller), the capability endpoint (merged, PR #104, `f84f3e0`), WP-T3a and WP-T3d (catalogue and server review).

## 14. Migration approval requirements

A database migration is required (option A, section 8): new tables, a partial unique index, a trigger and RLS in schema `ai`, numbered with the next free number (0088 on 2026-11-20, provisional; 0078 is taken). It is a **separate approval** requirement: the owner approves the data design (D-T3b-02, VF-02) and, separately, the migration itself. It must be reviewed with the migrations CI job (apply cleanly) and the RLS check. Rollback: a down migration drops the new objects only; no existing table changes. No migration is created or run by this document.

## 15. Acceptance criteria and release gates

| Gate | Criterion                                                                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1   | Every negative case in 12.2 is refused with the mapped code and no business record                                                                        |
| W2   | At most one execution per proposal under parallel calls (test with at least two keys)                                                                     |
| W3   | The executed record equals the approved snapshot (verification) and the audit has one row per transition                                                  |
| W4   | Typed and model-originated proposals use the same endpoints and produce the same hashes                                                                   |
| W5   | Authorization, scope and tenant are revalidated at execute (tests remove each permission)                                                                 |
| W6   | The browser never reports success without a verified EXECUTED response (browser run)                                                                      |
| W7   | Existing suites unchanged and passing; migrations apply cleanly; CI green on the exact commits                                                            |
| W8   | G22 closure: the evidence of W1 to W7 is recorded, then the owner decides whether `ASSISTANT_ALLOW_CHAT_WRITES` may be turned on, first for a test tenant |

Nothing here changes the status of G19 and G21 (real-device and exposure evidence), which stay separate.

## 16. Open decisions requiring explicit owner approval

| #        | Decision                                                                       | Options and note                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-T3b-01 | Which permission authorises proposing and approving a chat write               | (a) the tool's own permission plus `ai.assistant.use` (cashiers, accountants and field officers keep the ability they already have on the screens; deviates from API-D3's `ai.recommendation.decide`; needs the VF-10 seed grant of `ai.assistant.use`); (b) `ai.recommendation.decide` as in the frozen contract (only the franchise administrator and branch manager could use chat writes) |
| D-T3b-02 | Table design                                                                   | Option A, B or C of 5.2; and token or database state only                                                                                                                                                                                                                                                                                                                                     |
| D-T3b-03 | Lifetimes                                                                      | proposal lifetime and approval lifetime (existing cap 15 minutes, policy default 10; none is chosen here)                                                                                                                                                                                                                                                                                     |
| D-T3b-04 | Financial tiers and thresholds                                                 | whether a large payment needs a different approver or is refused in chat; the amount thresholds (no number is proposed)                                                                                                                                                                                                                                                                       |
| D-T3b-05 | Step-up                                                                        | which actions need `requireFreshAuth` and the maximum login age; confirmation with the identity provider that `auth_time` is present                                                                                                                                                                                                                                                          |
| D-T3b-06 | Approve and execute as two calls (as API-D3 and D4) or one atomic confirm call | two calls keeps the frozen contract; one call reduces states                                                                                                                                                                                                                                                                                                                                  |
| D-T3b-07 | Customer creation semantics                                                    | name, mobile, village, GSTIN only with the category default credit term, or extract the controller's registration logic into a shared function                                                                                                                                                                                                                                                |
| D-T3b-08 | Retention of proposals and of the transition log                               | follows audit retention; the number of days is the owner's                                                                                                                                                                                                                                                                                                                                    |
| D-T3b-09 | Who may read proposals                                                         | the proposing person only (proposed) or also an auditor role                                                                                                                                                                                                                                                                                                                                  |
| D-T3b-10 | Rollout                                                                        | when and where `ASSISTANT_ALLOW_CHAT_WRITES` may be turned on after the gates (test tenant first)                                                                                                                                                                                                                                                                                             |
| D-T3b-11 | Migration approval                                                             | the separate approval of section 14, and the new error codes of 7.3 with their statuses                                                                                                                                                                                                                                                                                                       |

## 17. Readiness verdict

**READY FOR OWNER REVIEW.**

Reasons. The design rests on verified repository mechanisms (approval hash and token, policy and tiers, in-process ports, the idempotency record, step-up authentication, row-level security) and on frozen contracts API-D3, D4, D7 and E1 to E4. It identifies every contract change, every schema need and every decision explicitly. It states the limit honestly: a server cannot prove that a human performed a gesture, so the benefit is binding, single use, revalidation, audit and policy, plus optional step-up, not proof of intent.

**NOT READY for implementation** until: the owner answers D-T3b-01 to D-T3b-11; the migration is approved separately; the unknowns U1 to U4 are resolved (permission cache window, reversal process, customer registration semantics, receipt shift and branch inputs); (the capability endpoint and guard, section 2.4, are now merged: this prerequisite is met).

WP-T3b is **not implemented** and nothing here is production-ready.
