# WP-T3b Prompt 08: Browser Integration Readiness Audit (read-only)

| Field | Value |
| --- | --- |
| Branch | `171-ai-intelligency-02`, 1 commit ahead of its remote |
| HEAD | `23ff8914d7e32d8ea3762fde72ccbb3ac6305f43` (`fix(assistant): require explicit confirmation for sign-out`) |
| Parent | `c77948deda2b6e025cc2623624219542b4231dfc` (merge of PR #170) |
| Sign-out fix `23ff891` | **VERIFIED** in the history of HEAD. No remote branch contains it (not pushed) |
| Working tree before this report | No tracked changes, nothing staged, no rebase or merge in progress. Untracked: `docs/assistant/SIRI_FEATURE_COMPLETION_CHECKLIST.md`, `docs/sales/`, `pyyaml-6.0.4-cp312-cp312-win_amd64.whl` |
| This audit created | This file only |

## 0. How to read the status labels

| Label | Meaning in this report |
| --- | --- |
| **IMPLEMENTED** | The source code that does it was read in this audit |
| **TESTED** | A test covering it was **run in this audit and passed** |
| **VERIFIED** | A fact about the repository or workstation checked directly (Git, search, file contents) |
| **DOCUMENTED_ONLY** | A document says it; no code or run backs it |
| **MISSING** | Searched for and not found |
| **NOT_VERIFIED** | Could not be established here. Includes tests that exist but were **not run** |

**No database test was run.** The API and integration tests need a disposable PostgreSQL cluster and run migrations on it; this audit did neither. Where this report cites such a test, it means only that the test exists.

---

## 1. Executive verdict

### **NOT READY**

- The server lifecycle (propose, approve, execute, cancel, read) is **IMPLEMENTED**.
- The browser **does not call any of it** (**VERIFIED**: no reference to `assistant/proposals` or `approvalRequired` anywhere in `apps/web/src`).
- Both browser write paths (model tool and typed command) still write directly with the person's token to `POST /customers` and `POST /receipts`.

**The most important consequence.** `ASSISTANT_ALLOW_CHAT_WRITES=true` today would **not** switch on server-side approval. It would re-open the direct browser writes, which have no server proposal, no chat receipt limit, no step-up, no server expiry and no proposal audit. `GET /assistant/capabilities` would still answer `approvalRequired: true` (`apps/api/src/assistant-orchestrator.ts:105-109`), and the browser reads only `chatWrites` (`apps/web/src/assistant.js:182-188`). **The flag must stay OFF.**

| Question | Answer |
| --- | --- |
| Can browser integration work start with the flag OFF? | Yes, for customer creation. Receipts need two decisions first (section 8) |
| Can chat writes be enabled? | **BLOCKED.** The repository's own register records release as not authorized (**DOCUMENTED_ONLY**, section 8) |

---

## 2. Existing browser-to-server integration

### 2.1 What the browser does today

| # | Behaviour | Location | Status |
| --- | --- | --- | --- |
| B1 | Asks `GET /assistant/capabilities` before any write; any failure means no | `apps/web/src/assistant.js:182-188` | IMPLEMENTED. Presence is TESTED by a source-text test (`tests/unit/assistant-fitness.test.ts:114`) |
| B2 | Model tool `add_customer` writes with `POST /customers` after the local card | `apps/web/src/assistant-tools.js:67-82` (write at `:80`) | IMPLEMENTED |
| B3 | Model tool `record_payment` writes with `POST /receipts` | `apps/web/src/assistant-tools.js:84-113` (write at `:112`) | IMPLEMENTED |
| B4 | Typed command `add_customer` writes with `POST /customers` | `apps/web/src/assistant.js:469-497` (write at `:485`) | IMPLEMENTED |
| B5 | Typed command `receive_payment` writes with `POST /receipts` | `apps/web/src/assistant.js:499-528` (write at `:514`) | IMPLEMENTED |
| B6 | The branch of a receipt is the **first active branch**, chosen by the browser | `assistant-tools.js:93`, `assistant.js:508` | IMPLEMENTED. Contrary to D-T3b-04 (gap G4) |
| B7 | One client Idempotency-Key per local card | `assistant-tools.js:76,101`; `api.js:30` | IMPLEMENTED |
| B8 | Only the card's Confirm control starts an action; words never confirm | `assistant.js:215-253`, `assistant-confirm.js` | IMPLEMENTED, TESTED (`assistant-confirm.test.ts`) |
| B9 | Cancel, supersede, close and abort end the **local** card; none calls the server | `assistant.js:207-232, 249, 790` | IMPLEMENTED (local only) |
| B10 | Sign-out proceeds only on boolean `true` | `assistant-tools.js:146-151`, `assistant.js:270-280` | IMPLEMENTED, TESTED (13 tests). Not a business write; does not use the proposal lifecycle |
| B11 | Local expiry `confirmations.expire()` | defined in `assistant-confirm.js`; no caller | MISSING (not wired) |
| B12 | Session lifecycle `assistant-session.js` | its own header says it is not wired (`:5`) | MISSING (not wired) |
| B13 | `FRESH_AUTH_REQUIRED` opens a global "sign in again" dialog; confirming it redirects to the login page | `api.js:42, 130-162` | IMPLEMENTED (generic; unaware of proposals) |
| B14 | Calls to the proposal endpoints | none | **MISSING** |

### 2.2 Server pieces already in place for the browser

| Item | Location | Status |
| --- | --- | --- |
| Model tool review removes class C tools while writes are off | `apps/api/src/assistant-catalogue.ts:84-113` | IMPLEMENTED, TESTED (`assistant-catalogue.test.ts`) |
| Capability endpoint | `apps/api/src/assistant.controller.ts:30-33` | IMPLEMENTED. HTTP test exists, NOT_VERIFIED |
| Proposal controller registered in the app | `apps/api/src/app.ts:79, 257` | IMPLEMENTED |
| Integrity check "executed proposal without its event" registered | `apps/api/src/main.ts:38`, `modules/ai/src/application/assistant-integrity.ts` | IMPLEMENTED. The blocker register (T1) says it has no consumer; **that line is out of date** |

---

## 3. Server lifecycle: actual contracts

Source: `apps/api/src/ai-assistant-writes.controller.ts`, `modules/ai/src/application/assistant-proposals.ts`, `modules/ai/src/domain/assistant-proposal.ts`. All endpoints are under `/api/v1`, need a bearer token and `ai.assistant.use`.

Errors have one shape: `{ type, title: <CODE>, status, detail, correlationId }` (`apps/api/src/http.ts:502`).

### 3.1 `POST /assistant/proposals` (controller `:149-187`), status 201

Header: `Idempotency-Key` (16 to 128 characters of `[A-Za-z0-9._:-]`).

```json
{ "action": "customer.create", "origin": "model|typed",
  "arguments": { "name": "", "mobile": "", "village": "", "gstin": "" } }

{ "action": "receipt.create", "origin": "model|typed",
  "arguments": { "customerId": "", "branchId": "", "modeCode": "", "amount": "2500.50", "reference": "" } }
```

Response:

```json
{ "proposalId": "", "display": [["Label", "Value"]], "payloadHash": "<64 hex>",
  "expiresAt": "<ISO>", "tier": "T3|null",
  "stepUp": { "required": true, "satisfied": false } }
```

Rules (all IMPLEMENTED):

- Closed schema; unknown fields are refused with `AI_ARGS_INVALID`.
- `receiptDate` is set by the server (India date).
- `branchId` is mandatory for a receipt. `mobile` must be 10 digits starting 6 to 9. `amount` has at most two decimals.
- A receipt above `ASSISTANT_CHAT_RECEIPT_LIMIT` is refused. **No limit configured refuses every receipt** (domain `:113-118`).
- Display rows are built by the server from its own records (controller `:66-90`).
- A new proposal supersedes the person's open one. One open proposal per person is also a database index.
- Lifetime: 10 minutes (domain `:20`).

### 3.2 `GET /assistant/proposals/:id` (controller `:189-192`)

Response: `{ id, action, state, display, payloadHash, tier, branchId, createdAt, expiresAt, approvedAt, executedAt, domainRef, failureCode, redacted }`. Only the proposing person can read it; anyone else gets `NOT_FOUND`. A time-expired open proposal reads as `EXPIRED`.

### 3.3 `POST /assistant/proposals/:id/approval` (controller `:194-212`), status 200

Header: `Idempotency-Key`. Body: `{ "confirmation": { "payloadHash": "" } }`. Response: `{ approvalId, expiresAt }` (`approvalId` equals the proposal id).

- Checks: same person and tenant, state, expiry, hash seen equals hash stored, stored payload integrity, permissions and branch scope **now**.
- `receipt.create` needs a strict step-up: `auth_time` present, numeric, not in the future, at most 900 s old (`http.ts:540-556`). Otherwise `FRESH_AUTH_REQUIRED` 403 and the state stays `PENDING`.
- A wrong hash is recorded as `approve_refused` and answered `PAYLOAD_CHANGED` 409.
- Note: the design document writes `/approve`; the code and ACR-011 use `/approval`. **Use `/approval`.**

### 3.4 `POST /assistant/proposals/:id/execute` (controller `:214-228`), status 200

Header: `Idempotency-Key`. Body: `{}` or `{ proposalId, approvalId }` (both must equal the path id). Response: `{ result: { ref }, verification: { verified: true, record } }`.

- Only an `APPROVED`, unexpired proposal of the same person. Permissions and branch scope are re-checked.
- Runs the owning module's function in the same transaction, then reads the record back and compares key fields.
- A domain refusal or a failed read-back records `FAILED` and writes nothing. Any other error rolls back; the proposal stays `APPROVED` and may be retried.
- A repeat on an `EXECUTED` proposal writes nothing and returns the record again.
- **Not re-checked at execute:** the step-up age, the chat receipt limit, and the stored `tool_version` / `policy_version` (application `:425-447`, domain `:255-261`). The window is bounded by the 10-minute lifetime.

### 3.5 `POST /assistant/proposals/:id/cancel` (controller `:230-238`), status 200

Response: `{ state }`. Idempotent for an already cancelled proposal. No Idempotency-Key needed and it works while writes are off. Cancelling an executed, failed, superseded or expired proposal answers `INVALID_TRANSITION` 409.

### 3.6 Error codes the browser must handle

| Code | Status | Meaning for the person |
| --- | --- | --- |
| `AI_WRITES_DISABLED` | 403 | Chat writes are off |
| `AI_TOOL_DENIED` | 403 | Missing permission, no limit set, or above the limit |
| `FORBIDDEN` | 403 | Branch outside the person's scope |
| `FRESH_AUTH_REQUIRED` | 403 | Sign in again |
| `AI_ARGS_INVALID` | 400 | Bad or unknown argument |
| `NOT_FOUND` | 404 | Not yours or does not exist |
| `PAYLOAD_CHANGED` | 409 | What was approved is not what was proposed |
| `INVALID_TRANSITION` | 409 | Wrong state (including expired) |
| owner codes, e.g. `DUPLICATE_MOBILE`, `PAYMENT_MODE_DISABLED` | varies | The proposal is now `FAILED` |
| `IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_IN_PROGRESS` | 422 / 409 | Client key misuse or a call still running |

**Contract drift (VERIFIED by code).** ACR-011 says `INVALID_TRANSITION` carries the state in the body. The service attaches `{ state }` to the error, but `publicDetails` (`http.ts`, above `ProblemFilter`) does not pass `state` through for this code. The browser **cannot tell "expired" from "superseded" or "executed" from the error**; it has to call `GET /assistant/proposals/:id`.

### 3.7 Authorization, replay, isolation, verification

| Control | Where | Status |
| --- | --- | --- |
| Tenant and actor only from the verified token | `scope`/`caller` in the controller; `bindActor` in the application | IMPLEMENTED |
| Per-person row security, tenant RLS, no DELETE grant | `database/migrations/0100_m15_assistant_proposal.sql` | IMPLEMENTED (SQL read). NOT_VERIFIED by run |
| Immutable snapshot, forward-only states, lifecycle event guards | 0100 and 0101 triggers | IMPLEMENTED (SQL read). NOT_VERIFIED by run |
| Idempotency scoped per person | controller `:140-142` | IMPLEMENTED |
| At most one business effect per proposal | row lock and state change in the write transaction | IMPLEMENTED. NOT_VERIFIED by run |
| Read-back verification | `writePorts`, controller `:93-124` | IMPLEMENTED |
| Switch checked at propose, approve and execute | `assertWritesEnabled` | IMPLEMENTED |
| Migrations 0100 and 0101 applied on any database | not inspected | NOT_VERIFIED |

---

## 4. Browser-to-server sequence (TARGET, proposed; not implemented)

```mermaid
sequenceDiagram
    autonumber
    actor P as Person
    participant B as Browser (assistant)
    participant A as API (proposal controller)
    participant D as Database and owning module

    Note over B: model tool call or typed command
    B->>A: GET /assistant/capabilities
    A-->>B: chatWrites, approvalRequired
    alt not both true, or the call failed
        B-->>P: Writes are off. Use the screen
    else allowed
        B->>A: POST /assistant/proposals (Idempotency-Key k1)
        A->>D: validate, authorise, supersede open one, store PENDING
        A-->>B: proposalId, display, payloadHash, expiresAt, stepUp
        opt stepUp.required and not satisfied
            B-->>P: Sign in again, then repeat the request
        end
        B-->>P: Card with the SERVER display rows
        alt Cancel, close, abort, expiry, sign-out
            B->>A: POST /assistant/proposals/{id}/cancel
            B-->>P: Nothing was changed
        else Confirm control activated
            B->>A: POST /{id}/approval {payloadHash} (Idempotency-Key k2)
            A->>D: PENDING to APPROVED
            A-->>B: approvalId, expiresAt
            B->>A: POST /{id}/execute (Idempotency-Key k3, same on retry)
            A->>D: lock, re-check, write, read back, EXECUTED
            A-->>B: result, verification
            alt reply lost
                B->>A: GET /assistant/proposals/{id}, or repeat execute with k3
            end
            B-->>P: Done, only if verification.verified is true
        end
    end
```

All `/{id}/...` paths are under `/assistant/proposals`. The design (section 3.2) drives approve and execute from one Confirm activation, as two calls.

---

## 5. Missing integration steps

| # | Step | Status | Notes |
| --- | --- | --- | --- |
| G1 | A browser client for the five endpoints, with one stable key per call per proposal | MISSING | `api()` creates a new random key unless one is passed (`api.js:30`), so retries must pass it |
| G2 | Replace the four direct writes (B2 to B5) | MISSING | No fallback to a direct write on any error |
| G3 | Require `chatWrites === true` **and** `approvalRequired === true` | MISSING | Fail closed otherwise |
| G4 | Receipt branch selection; remove "first active branch" | MISSING | The server requires `branchId`. The model tool `record_payment` has no branch parameter (`assistant-core.ts:60-73`). D-T3b-04 says the branch is named when the person has more than one |
| G5 | Card shows the server's `display` rows, as text only | MISSING | Today the card is built from browser values |
| G6 | Keep `proposalId` and `payloadHash` bound to that one card; never take a hash from model text | MISSING | |
| G7 | Cancel on the server for cancel, close, abort, expiry and sign-out | MISSING | `confirmations` knows the reasons; nothing tells the server |
| G8 | Expire the card at `expiresAt` | MISSING | Treat the server as the authority; clock skew means the browser time is only a hint |
| G9 | Step-up experience | MISSING | `login({fresh:true})` is a full redirect: conversation and card are lost, and no proposal id is stored. Simplest safe behaviour: sign in, then ask again |
| G10 | Handle all codes in 3.6, and read the state after a 409 | MISSING | |
| G11 | Recovery from an unknown outcome (timeout, network loss) | MISSING | Never report success or failure without reading the state. `activateCard` today marks any thrown error `FAILED` (`assistant.js:215-228`) |
| G12 | Report success only from `verification.verified === true` | MISSING | |
| G13 | Decide what of `verification.record` goes back to the model | MISSING | The customer record includes name and mobile; the model is an external service |
| G14 | Check `ai.assistant.use` in the browser before offering a write | MISSING | Today only the tool permission is checked (`assistant-tools.js:68, 85`) |
| G15 | Handle supersede from a second tab or a second tool call | MISSING | One open proposal per person |
| G16 | Update tests that pin the direct-write code | MISSING | `assistant-fitness.test.ts:104-112` counts the two idempotency keys and the branch lookup in the tools |

---

## 6. Security gaps and abuse scenarios

| ID | Scenario | Today | After a correct integration | Severity |
| --- | --- | --- | --- | --- |
| S1 | Someone sets the flag ON now | Direct writes with only a browser card; the API still claims `approvalRequired: true` | Closed by G2 and G3 | **Critical if enabled** (not live: flag OFF) |
| S2 | A large or unlimited payment through chat | Direct `POST /receipts` ignores the chat limit | Limit enforced at propose | High if enabled |
| S3 | A payment recorded against the wrong branch | "First active branch" | G4 | High if enabled |
| S4 | **Business-write abort gap.** The turn is aborted while `confirmAsk` is still asking the server for permission; the abort listener is added to an already aborted signal and never fires, so a live card stays | `assistant.js:256-268`. `confirmSession` has the guard (`:270-280`); `confirmAsk` does not. Code reading only, NOT_VERIFIED by test | A propose call adds a longer wait, so the guard is needed before and after it | Medium (only with writes ON) |
| S5 | A script or injected code with the person's token calls propose, approve and execute with no human | Possible | **Still possible.** Server approval binds the content and the person, not a human gesture. The same token can also call `POST /receipts` directly. This lifecycle protects against model and assistant-UI mistakes, not a compromised browser | Residual, must not be overstated |
| S6 | The card shows other values than are executed | Browser-built rows | The hash binds the **payload**, not the display. The server builds the rows, so the browser must render exactly those | Medium |
| S7 | Replay or double click creates two records | One key per card | Row lock and state machine; browser keeps one key per step | Low |
| S8 | Lost reply, person repeats the request, second proposal creates a second payment | Possible with a new card and new key | Read the state first (G11). A genuinely new proposal for the same payment is a new payment | Medium |
| S9 | Cancel clicked after approval was sent | n/a | A call already sent cannot be recalled. Show the true final state | Medium |
| S10 | Words "yes", "haan", "ok" approve a proposal | Not possible (`classifyReply` never confirms) | Must stay so: only the card control may call `/approval` | Preserve |
| S11 | Abandoned tab leaves an open proposal | n/a | Server expiry at 10 minutes protects it; the sweep that records the expiry has **no caller** | Low |
| S12 | SQL under the application database role can name any person or tenant | Register item T4, rated High there | Unchanged by browser work | DOCUMENTED_ONLY here; NOT_VERIFIED |
| S13 | Step-up never satisfied or silently absent in a real realm | Code refuses a missing `auth_time` (fails closed) | Whether real production tokens carry `auth_time` is NOT_VERIFIED | Blocks receipts |
| S14 | Retention of personal data in proposals | Rows accumulate once writes are on | `redactClosedAssistantProposal` has no caller; retention period not approved | Governance |

---

## 7. Test coverage matrix

### 7.1 Run in this audit

`node --import ./scripts/dev/register.mjs --test tests/unit/assistant-*.test.ts tests/unit/ai-assistant-proposal.test.ts`: **148 tests, 148 pass, 0 fail, 0 skipped.** No database, no network beyond loopback stand-ins, no model.

### 7.2 Matrix

| Behaviour | Existing evidence | Status | Missing test |
| --- | --- | --- | --- |
| Proposal domain: payload, hash, states, limits | `tests/unit/ai-assistant-proposal.test.ts` | **TESTED** | none identified |
| Strict step-up rule | `apps/api/test/assistant-stepup.test.ts` | NOT_VERIFIED (not run) | real-realm token |
| Words never confirm | `assistant-confirm.test.ts` | **TESTED** | same for a server-backed card |
| Sign-out confirmation | `assistant-sign-out.test.ts` (13) | **TESTED** | not applicable to proposals |
| Writes off blocks model write tools | `assistant-catalogue.test.ts` (TESTED), `assistant-writes-guard-api.test.ts` (not run) | Partly TESTED | |
| Propose, approve, execute once; replay | `assistant-writes-approval-api.test.ts:103` | NOT_VERIFIED | |
| Closed schema, server rows, server date | `:129` | NOT_VERIFIED | |
| Owner refusal records FAILED | `:164`, `:326` | NOT_VERIFIED | |
| Limit, step-up, one receipt | `:187`, `:314` | NOT_VERIFIED | limit lowered between propose and execute |
| Wrong hash, other person, other tenant | `:222` | NOT_VERIFIED | |
| Permissions | `:247` | NOT_VERIFIED | |
| Cancel, supersede, switch off | `:269`, `:288`, `:299` | NOT_VERIFIED | |
| Idempotency per person | `:342`, `:364` | NOT_VERIFIED | |
| Database: RLS, triggers, expiry, concurrency | `tests/integration/m15-assistant-proposal*.test.ts` and related files | NOT_VERIFIED | |
| Parallel execute of one proposal over HTTP | not found in the API test file | NOT_VERIFIED (may be covered at module level) | add or locate |
| `state` in the 409 body | tests assert only `title` | MISSING | |
| Browser calls the lifecycle | none | MISSING | all of G1 to G15 |
| Browser never writes directly | none (fitness tests currently expect direct writes) | MISSING | a rule that assistant files never POST `/customers` or `/receipts` |
| Write-card abort gap (S4) | none | MISSING | |
| Browser end-to-end | `e2e/specs` has no assistant spec | MISSING | disposable full stack needed |

---

## 8. Dependencies and prerequisites

| # | Item | Needed for | Status | Evidence |
| --- | --- | --- | --- | --- |
| P1 | `ai.assistant.use` for Cashier and Field Officer (ACR-017 held) | Those roles using chat writes | **Open owner decision.** After integration they get 403 | `WP-T3B_CONTRACT_CHANGE_REQUESTS.md`; test `:247` |
| P2 | How the branch is chosen in chat (picker in the card, a question, or a tool parameter) | Receipts | Open design choice | D-T3b-04 |
| P3 | `ASSISTANT_CHAT_RECEIPT_LIMIT` configured in the target environment | Receipts | Not set in the local env files (VERIFIED by line count). The decision record says 10000, currency assumed | decisions file |
| P4 | Real identity provider sends `auth_time`; `max_age` or `prompt=login` behaviour | Receipts | NOT_VERIFIED | code comment `http.ts:536-539` |
| P5 | An AI provider is configured. With none, the assistant config is `null`, so writes are off even for typed commands | Any chat write | IMPLEMENTED behaviour | `config.ts:92-111`; controller `:131` |
| P6 | A disposable PostgreSQL and full stack for API, integration and browser runs | Evidence | Not used in this audit | |
| P7 | Migrations 0100 and 0101 authorized and applied per environment | Any deployment | **DOCUMENTED_ONLY:** not authorized | `WP-T3B_FINAL_ACCEPTANCE_AND_BLOCKER_REGISTER.md` E1 |
| P8 | Independent human security review | Enabling | DOCUMENTED_ONLY: not done | register V4 |
| P9 | Retention and counsel decision (SI-04) | Enabling | DOCUMENTED_ONLY: open | register H3 |
| P10 | Release authority approval and a separate decision to turn the flag on | Enabling | DOCUMENTED_ONLY: not given | register E2, E3 |
| P11 | ACR-011 to ACR-016 applied to the frozen catalogues | Contract governance | DOCUMENTED_ONLY: not applied | contract change file |

The register is dated 2026-11-27. Its entries were not re-validated here except where stated (section 2.2).

---

## 9. Smallest safe implementation plan

The flag stays OFF through every step. Nothing below was started. Each step is one reviewable change.

| Step | Change | Files likely touched | Acceptance |
| --- | --- | --- | --- |
| **C1** | Close the abort gap: `confirmAsk` refuses an aborted turn before showing a card | `assistant.js`, one test | A test that aborts during the capability call leaves no live card |
| **C2** | Pure proposal client: propose, approve, execute, cancel, get; stable keys; error mapping; recovery by `GET`. Not wired | new `apps/web/src/assistant-proposals.js`, new unit test | Tests with a stubbed `api` cover every code in 3.6, lost replies and repeats |
| **C3** | `customer.create` through the lifecycle, for the model tool **and** the typed command. Server display rows, expiry timer, server cancel on every end, both capability fields, no direct fallback | `assistant.js`, `assistant-tools.js`, fitness test, new panel-level test like `assistant-sign-out.test.ts` | No `POST /customers` from assistant code; success only from `verified: true` |
| **C4** | Decide P2, then `receipt.create` through the lifecycle: branch choice, limit and step-up messages | same files; possibly the tool schema in `assistant-core.ts` | No `branches[0]`; no `POST /receipts` from assistant code; step-up failure writes nothing |
| **C5** | Guard test: assistant browser files may not write to business endpoints. Minimise what goes back to the model | tests, `assistant-tools.js` | Re-adding a direct write fails CI or the unit suite |
| **C6** | Small server contract fix: expose `state` for `INVALID_TRANSITION` from proposals, or amend ACR-011 | `http.ts` and API test, or the contract file | Needs contract owner's choice; check other users of that code first |
| **C7** | Run the existing API and integration tests, and add a browser spec, on a **disposable** stack | `e2e/specs` | Recorded results for the rows in 7.2 |

Order: C1 and C2 are independent and can start now. C3 depends on C2. C4 depends on C3 and P2, and cannot be fully accepted without P4. Enabling is **not** part of this plan; it needs P1 and P7 to P10.

---

## 10. Confirmation of what did not happen

- No business write was executed. No request was sent to any running API or database.
- `ASSISTANT_ALLOW_CHAT_WRITES` was not enabled or changed. It is commented out in `.env.example`; `.env` and `.env.assistant` have no such line; it is unset in the audit shell. The configuration of any running or deployed server is NOT_VERIFIED.
- No migration was run, on any database, including a disposable one.
- No deployment, no environment change, no dependency change.
- No application code, test or existing document was modified.
- Nothing was staged, committed, pushed, merged, rebased, reset, checked out or amended.
- The only file created is `docs/assistant/WP_T3B_PROMPT_08_BROWSER_INTEGRATION_READINESS_AUDIT.md` (untracked).

*This is a self-audit by an AI assistant. It is not an independent security review and approves nothing.*
